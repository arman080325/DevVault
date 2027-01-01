/**
 * DevVault — Beta Feedback & Screenshot Upload Service
 *
 * Handles server-side feedback creation and private Storage attachment uploads
 * using verified Supabase identity, beta/admin eligibility checks, rate
 * limiting, idempotency, magic-byte validation, and orphan cleanup.
 */

import crypto from "node:crypto";
import { type SupabaseClient } from "@supabase/supabase-js";
import { after, NextRequest, NextResponse } from "next/server";
import {
  type AdminGuardDependencies,
  authenticateRequestUser,
} from "@/lib/auth/admin-guard";
import { evaluateBetaStatus } from "@/lib/beta/beta-access";
import { feedbackCategoryLabel } from "@/lib/beta/feedback-categories";
import {
  CreateFeedbackSchema,
  extensionForMime,
  MAX_FEEDBACK_ATTACHMENT_SIZE,
  MAX_FEEDBACK_ATTACHMENTS,
  sanitizeDiagnosticText,
  sanitizeRouteContext,
  UUID_SCHEMA,
  validateAttachmentBinary,
} from "@/lib/beta/feedback-validation";
import {
  type RateLimiterBackend,
  SlidingWindowRateLimiter,
} from "@/lib/metadata/rate-limiter";
import { hashCorrelationId } from "@/lib/observability/redaction";
import { emitTelemetry } from "@/lib/observability/telemetry";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { type Database } from "@/lib/supabase/types";
import {
  type EmailWorkflowDependencies,
  sendFeedbackSubmissionEmails,
} from "@/lib/email/workflows";

export const FEEDBACK_STORAGE_BUCKET = "feedback-attachments";
export const MAX_MULTIPART_CONTENT_LENGTH =
  MAX_FEEDBACK_ATTACHMENT_SIZE + 256 * 1024; // 4,456,448 bytes (< 4.5 MB Vercel limit)

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
};

const defaultFeedbackRateLimiter = new SlidingWindowRateLimiter(10, 10 * 60 * 1000);
const defaultAttachmentRateLimiter = new SlidingWindowRateLimiter(
  20,
  10 * 60 * 1000
);

export interface FeedbackServiceDependencies extends AdminGuardDependencies {
  feedbackRateLimiter?: RateLimiterBackend;
  attachmentRateLimiter?: RateLimiterBackend;
  emailDeps?: EmailWorkflowDependencies;
  /** Runs work once the answer has gone out, so nobody waits for it. */
  runAfterResponse?: (task: () => Promise<void>) => void | Promise<void>;
}

async function runAfterResponse(task: () => Promise<void>): Promise<void> {
  try {
    after(task);
  } catch {
    // There is no request to outlive, such as in a script
    await task();
  }
}

type PublicFeedbackView = {
  id: string;
  category: string;
  severity: string;
  title: string;
  description: string;
  status: string;
  app_version: string | null;
  route_context: string | null;
  viewport: string | null;
  browser_info: string | null;
  is_online: boolean | null;
  sync_status: string | null;
  created_at: string;
  updated_at: string;
};

function toPublicFeedbackView(
  row: Database["public"]["Tables"]["beta_feedback"]["Row"]
): PublicFeedbackView {
  return {
    id: row.id,
    category: row.category,
    severity: row.severity,
    title: row.title,
    description: row.description,
    status: row.status,
    app_version: row.app_version,
    route_context: row.route_context,
    viewport: row.viewport,
    browser_info: row.browser_info,
    is_online: row.is_online,
    sync_status: row.sync_status,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function buildRateLimitHeaders(rateLimit: {
  totalLimit: number;
  remaining: number;
  resetMs: number;
  enforcementMode: string;
}): Record<string, string> {
  return {
    ...NO_STORE_HEADERS,
    "X-RateLimit-Limit": String(rateLimit.totalLimit),
    "X-RateLimit-Remaining": String(rateLimit.remaining),
    "X-RateLimit-Reset": String(
      Math.ceil((Date.now() + rateLimit.resetMs) / 1000)
    ),
    "X-RateLimit-Scope": rateLimit.enforcementMode,
  };
}

async function resolveEligibleContext(
  authorizationHeader: string | null,
  deps: AdminGuardDependencies
): Promise<
  | {
      ok: true;
      userId: string;
      userEmail: string | undefined;
      adminSupabase: SupabaseClient<Database>;
      isAdmin: boolean;
      isBetaTester: boolean;
    }
  | { ok: false; response: NextResponse }
> {
  const authResult = await authenticateRequestUser(authorizationHeader, deps);
  if (!authResult.ok) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error:
            authResult.statusCode === 503 ? "Service Unavailable" : "Unauthorized",
          code: authResult.code,
          message: authResult.message,
        },
        { status: authResult.statusCode, headers: NO_STORE_HEADERS }
      ),
    };
  }

  const getAdminClient = deps.getAdminSupabase ?? (() => createAdminSupabase());
  let adminSupabase: SupabaseClient<Database> | null = null;
  try {
    adminSupabase = getAdminClient();
  } catch {
    adminSupabase = null;
  }

  if (!adminSupabase) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "Service Unavailable",
          code: "FEEDBACK_UNAVAILABLE",
          message: "Feedback service is currently unavailable.",
        },
        { status: 503, headers: NO_STORE_HEADERS }
      ),
    };
  }

  try {
    const betaStatus = await evaluateBetaStatus(authResult.user, {
      adminSupabase,
    });

    if (!betaStatus.isBetaTester && !betaStatus.isAdmin) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            error: "Forbidden",
            code: "BETA_ACCESS_REQUIRED",
            message: "Active beta tester or administrator access is required.",
          },
          { status: 403, headers: NO_STORE_HEADERS }
        ),
      };
    }

    return {
      ok: true,
      userId: authResult.user.id,
      userEmail: authResult.user.email,
      adminSupabase,
      isAdmin: betaStatus.isAdmin,
      isBetaTester: betaStatus.isBetaTester,
    };
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "Service Unavailable",
          code: "FEEDBACK_UNAVAILABLE",
          message: "Unable to verify feedback eligibility.",
        },
        { status: 503, headers: NO_STORE_HEADERS }
      ),
    };
  }
}

export async function handleCreateFeedback(
  req: NextRequest,
  deps: FeedbackServiceDependencies = {}
): Promise<NextResponse> {
  const ctx = await resolveEligibleContext(req.headers.get("authorization"), deps);
  if (!ctx.ok) {
    return ctx.response;
  }

  const rateLimiter = deps.feedbackRateLimiter ?? defaultFeedbackRateLimiter;
  const rateLimit = await rateLimiter.check(`feedback:${ctx.userId}`);
  const headers = buildRateLimitHeaders(rateLimit);

  if (rateLimit.limited) {
    headers["Retry-After"] = String(
      Math.max(1, Math.ceil(rateLimit.resetMs / 1000))
    );
    emitTelemetry({
      event: "feedback.submission.rejected",
      level: "warning",
      route: "/api/feedback",
      operation: "rate_limit",
      errorCode: "RATE_LIMIT_EXCEEDED",
      metadata: {
        statusCode: 429,
        correlationHash: hashCorrelationId(ctx.userId),
      },
    });
    return NextResponse.json(
      {
        error: "Too Many Requests",
        code: "RATE_LIMIT_EXCEEDED",
        message: "Too many feedback reports submitted. Please try again later.",
      },
      { status: 429, headers }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json(
      {
        error: "Bad Request",
        code: "INVALID_JSON",
        message: "Request body must be valid JSON.",
      },
      { status: 400, headers }
    );
  }

  const parsed = CreateFeedbackSchema.safeParse(rawBody);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message || "Invalid payload.";
    return NextResponse.json(
      {
        error: "Bad Request",
        code: "VALIDATION_ERROR",
        message: firstIssue,
      },
      { status: 400, headers }
    );
  }

  const input = parsed.data;
  const { adminSupabase, userId } = ctx;

  // Resolve optional beta_tester_id strictly from database
  let betaTesterId: string | null = null;
  if (ctx.isBetaTester) {
    const { data: testerRow } = await adminSupabase
      .from("beta_testers")
      .select("id")
      .eq("user_id", userId)
      .maybeSingle();
    if (testerRow?.id) {
      betaTesterId = testerRow.id;
    }
  }

  const insertPayload: Database["public"]["Tables"]["beta_feedback"]["Insert"] = {
    user_id: userId,
    beta_tester_id: betaTesterId,
    category: input.category,
    severity: input.severity,
    title: input.title,
    description: input.description,
    status: "new",
    app_version: sanitizeDiagnosticText(input.diagnostics?.appVersion, 64),
    route_context: sanitizeRouteContext(input.diagnostics?.routeContext),
    viewport: input.diagnostics?.viewport ?? null,
    browser_info: sanitizeDiagnosticText(input.diagnostics?.browserInfo, 240),
    is_online: input.diagnostics?.isOnline ?? null,
    sync_status: input.diagnostics?.syncStatus ?? null,
    idempotency_key: input.idempotencyKey ?? null,
    ...(input.customCategory ? { custom_category: input.customCategory } : {}),
  };

  const { data: inserted, error: insertError } = await adminSupabase
    .from("beta_feedback")
    .insert(insertPayload)
    .select("*")
    .single();

  if (insertError) {
    // Handle idempotency duplicate cleanly (PostgreSQL unique_violation 23505)
    if (insertError.code === "23505" && input.idempotencyKey) {
      const { data: existing, error: fetchErr } = await adminSupabase
        .from("beta_feedback")
        .select("*")
        .eq("user_id", userId)
        .eq("idempotency_key", input.idempotencyKey)
        .maybeSingle();

      if (!fetchErr && existing) {
        return NextResponse.json(
          {
            feedback: toPublicFeedbackView(existing),
            deduplicated: true,
          },
          { status: 200, headers }
        );
      }
    }

    return NextResponse.json(
      {
        error: "Service Unavailable",
        code: "FEEDBACK_PERSISTENCE_FAILED",
        message: "Unable to submit feedback right now.",
      },
      { status: 503, headers }
    );
  }

  emitTelemetry({
    event: "feedback.submission.succeeded",
    level: "info",
    route: "/api/feedback",
    operation: "create_feedback",
    metadata: {
      correlationHash: hashCorrelationId(userId),
      category: input.category,
    },
  });

  await (deps.runAfterResponse ?? runAfterResponse)(async () => {
    try {
      await sendFeedbackSubmissionEmails(
        adminSupabase,
        {
          feedbackId: inserted.id,
          reportNumber: inserted.report_number,
          userId,
          userEmail: ctx.userEmail,
          title: inserted.title,
          category: feedbackCategoryLabel(inserted.category, inserted.custom_category),
          severity: inserted.severity,
          createdAt: inserted.created_at,
        },
        deps.emailDeps
      );
    } catch {
      // Email delivery must never roll back or fail a persisted feedback submission.
    }
  });

  return NextResponse.json(
    {
      feedback: toPublicFeedbackView(inserted),
      deduplicated: false,
    },
    { status: 201, headers }
  );
}

export async function handleUploadFeedbackAttachment(
  req: NextRequest,
  feedbackId: string,
  deps: FeedbackServiceDependencies = {}
): Promise<NextResponse> {
  if (!UUID_SCHEMA.safeParse(feedbackId).success) {
    return NextResponse.json(
      {
        error: "Bad Request",
        code: "INVALID_FEEDBACK_ID",
        message: "Invalid feedback identifier.",
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const ctx = await resolveEligibleContext(req.headers.get("authorization"), deps);
  if (!ctx.ok) {
    return ctx.response;
  }

  const rateLimiter = deps.attachmentRateLimiter ?? defaultAttachmentRateLimiter;
  const rateLimit = await rateLimiter.check(`feedback-attachment:${ctx.userId}`);
  const headers = buildRateLimitHeaders(rateLimit);

  if (rateLimit.limited) {
    headers["Retry-After"] = String(
      Math.max(1, Math.ceil(rateLimit.resetMs / 1000))
    );
    return NextResponse.json(
      {
        error: "Too Many Requests",
        code: "RATE_LIMIT_EXCEEDED",
        message: "Too many attachment uploads. Please wait and try again.",
      },
      { status: 429, headers }
    );
  }

  const contentType = (req.headers.get("content-type") || "").toLowerCase();
  if (!contentType.includes("multipart/form-data")) {
    return NextResponse.json(
      {
        error: "Bad Request",
        code: "INVALID_CONTENT_TYPE",
        message: "Request must use multipart/form-data.",
      },
      { status: 400, headers }
    );
  }

  const rawContentLength = Number(req.headers.get("content-length") || "0");
  if (Number.isFinite(rawContentLength) && rawContentLength > MAX_MULTIPART_CONTENT_LENGTH) {
    return NextResponse.json(
      {
        error: "Payload Too Large",
        code: "ATTACHMENT_TOO_LARGE",
        message: "Attachment exceeds the maximum allowed size of 4 MB.",
      },
      { status: 413, headers }
    );
  }

  const { adminSupabase, userId } = ctx;

  // Verify feedback exists and belongs strictly to the requester (even for admins)
  const { data: feedbackRow, error: feedbackErr } = await adminSupabase
    .from("beta_feedback")
    .select("id, user_id")
    .eq("id", feedbackId)
    .maybeSingle();

  if (feedbackErr) {
    return NextResponse.json(
      {
        error: "Service Unavailable",
        code: "FEEDBACK_LOOKUP_FAILED",
        message: "Unable to verify feedback report.",
      },
      { status: 503, headers }
    );
  }

  if (!feedbackRow) {
    return NextResponse.json(
      {
        error: "Not Found",
        code: "FEEDBACK_NOT_FOUND",
        message: "Feedback report not found.",
      },
      { status: 404, headers }
    );
  }

  if (feedbackRow.user_id !== userId) {
    return NextResponse.json(
      {
        error: "Forbidden",
        code: "FORBIDDEN",
        message: "You may only attach screenshots to your own feedback reports.",
      },
      { status: 403, headers }
    );
  }

  // Pre-check attachment count before parsing/uploading
  const { count: existingCount, error: countErr } = await adminSupabase
    .from("beta_feedback_attachments")
    .select("id", { count: "exact", head: true })
    .eq("feedback_id", feedbackId);

  if (countErr) {
    return NextResponse.json(
      {
        error: "Service Unavailable",
        code: "ATTACHMENT_CHECK_FAILED",
        message: "Unable to verify attachment count.",
      },
      { status: 503, headers }
    );
  }

  if ((existingCount ?? 0) >= MAX_FEEDBACK_ATTACHMENTS) {
    return NextResponse.json(
      {
        error: "Conflict",
        code: "ATTACHMENT_LIMIT_REACHED",
        message: "Maximum of 3 screenshot attachments allowed per feedback report.",
      },
      { status: 409, headers }
    );
  }

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json(
      {
        error: "Bad Request",
        code: "INVALID_FORM_DATA",
        message: "Unable to parse multipart upload payload.",
      },
      { status: 400, headers }
    );
  }

  const fileEntry = formData.get("file");
  if (
    !fileEntry ||
    typeof fileEntry === "string" ||
    typeof (fileEntry as Blob).arrayBuffer !== "function"
  ) {
    return NextResponse.json(
      {
        error: "Bad Request",
        code: "MISSING_FILE",
        message: "A screenshot file is required in the 'file' field.",
      },
      { status: 400, headers }
    );
  }

  const fileBlob = fileEntry as File;
  if (fileBlob.size > MAX_FEEDBACK_ATTACHMENT_SIZE) {
    return NextResponse.json(
      {
        error: "Payload Too Large",
        code: "ATTACHMENT_TOO_LARGE",
        message: "Attachment exceeds the maximum allowed size of 4 MB.",
      },
      { status: 413, headers }
    );
  }

  const bytes = new Uint8Array(await fileBlob.arrayBuffer());
  const binaryCheck = validateAttachmentBinary(
    bytes,
    fileBlob.type,
    fileBlob.name
  );
  if (!binaryCheck.ok) {
    return NextResponse.json(
      {
        error: binaryCheck.statusCode === 413 ? "Payload Too Large" : "Bad Request",
        code: binaryCheck.code,
        message: binaryCheck.message,
      },
      { status: binaryCheck.statusCode, headers }
    );
  }

  const objectId = crypto.randomUUID();
  const ext = extensionForMime(binaryCheck.mimeType);
  const storagePath = `${userId}/${feedbackId}/${objectId}.${ext}`;

  const { error: uploadError } = await adminSupabase.storage
    .from(FEEDBACK_STORAGE_BUCKET)
    .upload(storagePath, bytes, {
      contentType: binaryCheck.mimeType,
      upsert: false,
    });

  if (uploadError) {
    return NextResponse.json(
      {
        error: "Service Unavailable",
        code: "STORAGE_UPLOAD_FAILED",
        message: "Failed to upload screenshot attachment.",
      },
      { status: 503, headers }
    );
  }

  const { data: attachmentRow, error: dbError } = await adminSupabase
    .from("beta_feedback_attachments")
    .insert({
      feedback_id: feedbackId,
      user_id: userId,
      storage_path: storagePath,
      file_name: binaryCheck.fileName,
      mime_type: binaryCheck.mimeType,
      size_bytes: binaryCheck.sizeBytes,
    })
    .select("id, feedback_id, file_name, mime_type, size_bytes, created_at")
    .single();

  if (dbError) {
    // Clean up orphaned Storage object immediately on DB failure
    try {
      const { error: cleanupError } = await adminSupabase.storage
        .from(FEEDBACK_STORAGE_BUCKET)
        .remove([storagePath]);

      if (cleanupError) {
        emitTelemetry({
          event: "feedback.attachment.cleanup_failed",
          level: "warning",
          route: "/api/feedback/[id]/attachments",
          operation: "cleanup_orphaned_attachment",
          metadata: { correlationHash: hashCorrelationId(userId) },
        });
      }
    } catch {
      emitTelemetry({
        event: "feedback.attachment.cleanup_failed",
        level: "warning",
        route: "/api/feedback/[id]/attachments",
        operation: "cleanup_orphaned_attachment",
        metadata: { correlationHash: hashCorrelationId(userId) },
      });
    }

    if (dbError.code === "23514") {
      return NextResponse.json(
        {
          error: "Conflict",
          code: "ATTACHMENT_LIMIT_REACHED",
          message: "Maximum of 3 screenshot attachments allowed per feedback report.",
        },
        { status: 409, headers }
      );
    }

    return NextResponse.json(
      {
        error: "Service Unavailable",
        code: "ATTACHMENT_PERSISTENCE_FAILED",
        message: "Failed to record screenshot attachment.",
      },
      { status: 503, headers }
    );
  }

  emitTelemetry({
    event: "feedback.attachment.uploaded",
    level: "info",
    route: "/api/feedback/[id]/attachments",
    operation: "upload_attachment",
    metadata: { correlationHash: hashCorrelationId(userId) },
  });

  return NextResponse.json(
    {
      attachment: attachmentRow,
    },
    { status: 201, headers }
  );
}
