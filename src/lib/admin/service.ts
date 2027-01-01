/**
 * DevVault — Server-Only Admin API Route Handlers
 *
 * Every handler independently calls `requireAdmin()` and returns
 * `Cache-Control: no-store`. Never relies solely on layout protection.
 */

import "server-only";
import { NextRequest, NextResponse } from "next/server";
import {
  type AdminGuardDependencies,
  requireAdmin,
} from "@/lib/auth/admin-guard";
import { type AuditWriteResult, recordAuditLog } from "@/lib/admin/audit";
import { feedbackCategoryLabel } from "@/lib/beta/feedback-categories";
import {
  type EmailWorkflowDependencies,
  sendAdminFeedbackReplyEmail,
  sendBetaInvitationEmail,
  sendFeedbackStatusUpdateEmail,
} from "@/lib/email/workflows";
import {
  getAdminFeedbackDetail,
  getAdminInsights,
  getAdminOverview,
  ADMIN_LIST_LIMIT,
  listAdminAuditLog,
  listAdminFeedback,
  listAdminTesters,
  listAdminUsers,
} from "@/lib/admin/queries";
import {
  CreateFeedbackReplySchema,
  CreateTesterSchema,
  parseRangeDays,
  toSafeCsv,
  UpdateAdminRoleSchema,
  UpdateFeedbackSchema,
  UpdateTesterSchema,
  UuidSchema,
} from "@/lib/admin/validation";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
};

export interface AdminServiceDependencies extends AdminGuardDependencies {
  emailDeps?: EmailWorkflowDependencies;
}

function authErrorResponse(result: {
  statusCode: 401 | 403 | 503;
  code: string;
  message: string;
}) {
  return NextResponse.json(
    {
      error:
        result.statusCode === 401
          ? "Unauthorized"
          : result.statusCode === 403
            ? "Forbidden"
            : "Service Unavailable",
      code: result.code,
      message: result.message,
    },
    { status: result.statusCode, headers: NO_STORE_HEADERS }
  );
}

function auditFailureResponse(auditRes: AuditWriteResult): NextResponse | null {
  if (auditRes.ok || auditRes.migrationPending) return null;
  return NextResponse.json(
    {
      error: "Service Unavailable",
      code: "AUDIT_PERSISTENCE_FAILED",
      message: "Unable to record mandatory administrative audit entry.",
    },
    { status: 503, headers: NO_STORE_HEADERS }
  );
}

function internalErrorResponse(message: string) {
  return NextResponse.json(
    { error: "Service Unavailable", code: "ADMIN_OPERATION_FAILED", message },
    { status: 503, headers: NO_STORE_HEADERS }
  );
}

export async function handleAdminOverview(
  req: NextRequest,
  deps: AdminGuardDependencies = {}
) {
  const auth = await requireAdmin(req.headers.get("authorization"), deps);
  if (!auth.ok) return authErrorResponse(auth);

  try {
    const rangeDays = parseRangeDays(req.nextUrl.searchParams.get("range"));
    const data = await getAdminOverview(auth.adminSupabase, rangeDays);
    return NextResponse.json(data, { status: 200, headers: NO_STORE_HEADERS });
  } catch {
    return internalErrorResponse("Unable to load overview metrics.");
  }
}

export async function handleAdminInsights(
  req: NextRequest,
  deps: AdminGuardDependencies = {}
) {
  const auth = await requireAdmin(req.headers.get("authorization"), deps);
  if (!auth.ok) return authErrorResponse(auth);

  try {
    const rangeDays = parseRangeDays(req.nextUrl.searchParams.get("range"));
    const data = await getAdminInsights(auth.adminSupabase, rangeDays);
    return NextResponse.json(data, { status: 200, headers: NO_STORE_HEADERS });
  } catch {
    return internalErrorResponse("Unable to load library insights.");
  }
}

export async function handleAdminFeedbackList(
  req: NextRequest,
  deps: AdminGuardDependencies = {}
) {
  const auth = await requireAdmin(req.headers.get("authorization"), deps);
  if (!auth.ok) return authErrorResponse(auth);

  try {
    const sp = req.nextUrl.searchParams;
    const items = await listAdminFeedback(auth.adminSupabase, {
      status: sp.get("status") || undefined,
      severity: sp.get("severity") || undefined,
      category: sp.get("category") || undefined,
      q: sp.get("q") || undefined,
    });
    return NextResponse.json(
      { items: items.slice(0, ADMIN_LIST_LIMIT), total: items.length },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch {
    return internalErrorResponse("Unable to load feedback reports.");
  }
}

export async function handleAdminFeedbackDetail(
  req: NextRequest,
  id: string,
  deps: AdminGuardDependencies = {}
) {
  const auth = await requireAdmin(req.headers.get("authorization"), deps);
  if (!auth.ok) return authErrorResponse(auth);

  if (!UuidSchema.safeParse(id).success) {
    return NextResponse.json(
      { error: "Bad Request", code: "INVALID_ID", message: "Invalid feedback ID." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  try {
    const detail = await getAdminFeedbackDetail(auth.adminSupabase, id);
    if (!detail) {
      return NextResponse.json(
        { error: "Not Found", code: "NOT_FOUND", message: "Feedback report not found." },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }
    return NextResponse.json(detail, { status: 200, headers: NO_STORE_HEADERS });
  } catch {
    return internalErrorResponse("Unable to load feedback report.");
  }
}

export async function handleAdminFeedbackUpdate(
  req: NextRequest,
  id: string,
  deps: AdminServiceDependencies = {}
) {
  const auth = await requireAdmin(req.headers.get("authorization"), deps);
  if (!auth.ok) return authErrorResponse(auth);

  if (!UuidSchema.safeParse(id).success) {
    return NextResponse.json(
      { error: "Bad Request", code: "INVALID_ID", message: "Invalid feedback ID." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Bad Request", code: "INVALID_JSON", message: "Invalid JSON body." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const parsed = UpdateFeedbackSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Bad Request", code: "VALIDATION_ERROR", message: "Invalid feedback update fields." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  try {
    const { data: existing, error: fetchErr } = await auth.adminSupabase
      .from("beta_feedback")
      .select("id, status, severity, category, admin_notes, triaged_by, triaged_at, resolved_at, updated_at")
      .eq("id", id)
      .maybeSingle();

    if (fetchErr) return internalErrorResponse("Unable to verify feedback report.");
    if (!existing) {
      return NextResponse.json(
        { error: "Not Found", code: "NOT_FOUND", message: "Feedback report not found." },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    if (existing.updated_at !== parsed.data.updatedAt) {
      return NextResponse.json(
        {
          error: "Conflict",
          code: "STALE_RECORD",
          message: "Someone else changed this report. Reload before saving.",
        },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }

    const nowIso = new Date().toISOString();
    const patch: Database["public"]["Tables"]["beta_feedback"]["Update"] = {};
    if (parsed.data.severity !== undefined) patch.severity = parsed.data.severity;
    if (parsed.data.category !== undefined) patch.category = parsed.data.category;
    if (parsed.data.adminNotes !== undefined) patch.admin_notes = parsed.data.adminNotes;
    if (parsed.data.assigneeId !== undefined) {
      if (parsed.data.assigneeId !== null) {
        const { data: roleRow, error: roleErr } = await auth.adminSupabase
          .from("user_roles")
          .select("user_id, role")
          .eq("user_id", parsed.data.assigneeId)
          .maybeSingle();
        if (roleErr) return internalErrorResponse("Unable to verify assignee role.");
        if (!roleRow || roleRow.role !== "admin") {
          return NextResponse.json(
            {
              error: "Bad Request",
              code: "INVALID_ASSIGNEE",
              message: "Feedback can only be assigned to an administrator.",
            },
            { status: 400, headers: NO_STORE_HEADERS }
          );
        }
      }
      patch.assignee_id = parsed.data.assigneeId;
    }
    if (parsed.data.duplicateOf !== undefined) {
      if (parsed.data.duplicateOf === id) {
        return NextResponse.json(
          { error: "Bad Request", code: "INVALID_DUPLICATE", message: "A report cannot duplicate itself." },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      if (parsed.data.duplicateOf !== null) {
        let cursor: string | null = parsed.data.duplicateOf;
        for (let hop = 0; hop < 10 && cursor; hop++) {
          if (cursor === id) {
            return NextResponse.json(
              {
                error: "Bad Request",
                code: "CIRCULAR_DUPLICATE",
                message: "This duplicate link would create a circular reference.",
              },
              { status: 400, headers: NO_STORE_HEADERS }
            );
          }
          const targetRes: {
            data: { id: string; duplicate_of: string | null } | null;
            error: unknown;
          } = await auth.adminSupabase
            .from("beta_feedback")
            .select("id, duplicate_of")
            .eq("id", cursor)
            .maybeSingle();
          if (targetRes.error) return internalErrorResponse("Unable to verify duplicate target.");
          if (!targetRes.data) {
            return NextResponse.json(
              {
                error: "Bad Request",
                code: "INVALID_DUPLICATE",
                message: "Referenced duplicate report was not found.",
              },
              { status: 400, headers: NO_STORE_HEADERS }
            );
          }
          cursor = targetRes.data.duplicate_of ?? null;
        }
      }
      patch.duplicate_of = parsed.data.duplicateOf;
    }

    if (parsed.data.status !== undefined) {
      patch.status = parsed.data.status;
      if (existing.status === "new" && parsed.data.status !== "new" && !existing.triaged_at) {
        patch.triaged_by = auth.user.id;
        patch.triaged_at = nowIso;
      }
      if (parsed.data.status === "resolved" || parsed.data.status === "wont_fix") {
        patch.resolved_at = nowIso;
      } else {
        patch.resolved_at = null;
      }
    }

    if (Object.keys(patch).length === 0) {
      return NextResponse.json(
        { feedback: existing },
        { status: 200, headers: NO_STORE_HEADERS }
      );
    }

    const { data: updated, error: updateErr } = await auth.adminSupabase
      .from("beta_feedback")
      .update(patch)
      .eq("id", id)
      .eq("updated_at", parsed.data.updatedAt)
      .select("*")
      .maybeSingle();

    if (updateErr) return internalErrorResponse("Unable to update feedback report.");
    if (!updated) {
      return NextResponse.json(
        {
          error: "Conflict",
          code: "STALE_RECORD",
          message: "Someone else changed this report. Reload before saving.",
        },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }

    const auditRes = await recordAuditLog(auth.adminSupabase, {
      actor: auth.user,
      area: "feedback",
      action: `Updated feedback (${Object.keys(patch).join(", ")})`,
      targetId: id,
      metadata: {
        fromStatus: existing.status,
        toStatus: updated.status,
        severity: updated.severity,
        category: updated.category,
      },
    });
    const auditErr = auditFailureResponse(auditRes);
    if (auditErr) return auditErr;

    if (parsed.data.status !== undefined && existing.status !== updated.status) {
      try {
        await sendFeedbackStatusUpdateEmail(
          auth.adminSupabase,
          {
            feedbackId: updated.id,
            reportNumber: updated.report_number,
            userId: updated.user_id,
            title: updated.title,
            previousStatus: existing.status,
            newStatus: updated.status,
            updatedAt: updated.updated_at,
          },
          deps.emailDeps
        );
      } catch {
        // Non-blocking: never fail feedback triage on email provider errors.
      }
    }

    return NextResponse.json(
      { feedback: updated },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch {
    return internalErrorResponse("Unable to update feedback report.");
  }
}

export async function handleAdminFeedbackReply(
  req: NextRequest,
  id: string,
  deps: AdminServiceDependencies = {}
) {
  const auth = await requireAdmin(req.headers.get("authorization"), deps);
  if (!auth.ok) return authErrorResponse(auth);

  if (!UuidSchema.safeParse(id).success) {
    return NextResponse.json(
      { error: "Bad Request", code: "INVALID_ID", message: "Invalid feedback ID." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Bad Request", code: "INVALID_JSON", message: "Invalid JSON body." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const parsed = CreateFeedbackReplySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Bad Request", code: "VALIDATION_ERROR", message: "Reply must be 1–1000 characters with an optional valid UUID idempotencyKey." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const headerIdempotencyKey = req.headers.get("idempotency-key")?.trim() || null;
  if (headerIdempotencyKey && !UuidSchema.safeParse(headerIdempotencyKey).success) {
    return NextResponse.json(
      { error: "Bad Request", code: "VALIDATION_ERROR", message: "Idempotency-Key header must be a valid UUID." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const idempotencyKey = parsed.data.idempotencyKey ?? headerIdempotencyKey ?? null;

  try {
    const { data: fbRow, error: fbErr } = await auth.adminSupabase
      .from("beta_feedback")
      .select("id, user_id, title, report_number")
      .eq("id", id)
      .maybeSingle();

    if (fbErr) {
      return internalErrorResponse("Unable to verify feedback target.");
    }
    if (!fbRow) {
      return NextResponse.json(
        { error: "Not Found", code: "NOT_FOUND", message: "Feedback report not found." },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    const { data: reply, error } = await auth.adminSupabase
      .from("beta_feedback_replies")
      .insert({
        feedback_id: id,
        author_id: auth.user.id,
        body: parsed.data.body,
        idempotency_key: idempotencyKey,
      })
      .select("id, feedback_id, author_id, body, idempotency_key, created_at")
      .single();

    if (error) {
      if (error.code === "23505" && idempotencyKey) {
        const { data: existing, error: fetchErr } = await auth.adminSupabase
          .from("beta_feedback_replies")
          .select("id, feedback_id, author_id, body, idempotency_key, created_at")
          .eq("feedback_id", id)
          .eq("author_id", auth.user.id)
          .eq("idempotency_key", idempotencyKey)
          .maybeSingle();

        if (!fetchErr && existing) {
          if (existing.body !== parsed.data.body) {
            return NextResponse.json(
              {
                error: "Conflict",
                code: "IDEMPOTENCY_CONFLICT",
                message: "Idempotency key was already used with a different reply body.",
              },
              { status: 409, headers: NO_STORE_HEADERS }
            );
          }
          return NextResponse.json(
            { reply: existing, deduplicated: true },
            { status: 200, headers: NO_STORE_HEADERS }
          );
        }
      }
      return internalErrorResponse("Unable to save reply (verify Phase 4.2 and reply idempotency migrations are applied).");
    }

    const auditRes = await recordAuditLog(auth.adminSupabase, {
      actor: auth.user,
      area: "feedback",
      action: "Added admin reply to feedback",
      targetId: id,
      metadata: { replyId: reply.id },
    });
    const auditErr = auditFailureResponse(auditRes);
    if (auditErr) return auditErr;

    try {
      await sendAdminFeedbackReplyEmail(
        auth.adminSupabase,
        {
          replyId: reply.id,
          feedbackId: fbRow.id,
          reportNumber: fbRow.report_number,
          userId: fbRow.user_id,
          title: fbRow.title,
          replyBody: reply.body,
        },
        deps.emailDeps
      );
    } catch {
      // Non-blocking: never fail reply creation on email provider errors.
    }

    return NextResponse.json({ reply }, { status: 201, headers: NO_STORE_HEADERS });
  } catch {
    return internalErrorResponse("Unable to save reply.");
  }
}

export async function handleAdminTestersList(
  req: NextRequest,
  deps: AdminGuardDependencies = {}
) {
  const auth = await requireAdmin(req.headers.get("authorization"), deps);
  if (!auth.ok) return authErrorResponse(auth);

  try {
    const sp = req.nextUrl.searchParams;
    const items = await listAdminTesters(auth.adminSupabase, {
      status: sp.get("status") || undefined,
      q: sp.get("q") || undefined,
    });
    return NextResponse.json(
      { items, emailDeliveryConfigured: false },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch {
    return internalErrorResponse("Unable to load beta testers.");
  }
}

export async function handleAdminTesterCreate(
  req: NextRequest,
  deps: AdminServiceDependencies = {}
) {
  const auth = await requireAdmin(req.headers.get("authorization"), deps);
  if (!auth.ok) return authErrorResponse(auth);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Bad Request", code: "INVALID_JSON", message: "Invalid JSON body." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const parsed = CreateTesterSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Bad Request", code: "VALIDATION_ERROR", message: "Valid email is required." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  try {
    const insertRow: Record<string, unknown> = {
      email: parsed.data.email.toLowerCase(),
      status: "invited",
      notes: parsed.data.notes ?? null,
      invited_by: auth.user.id,
    };
    if (parsed.data.cohort) insertRow.cohort = parsed.data.cohort;

    const { data, error } = await auth.adminSupabase
      .from("beta_testers")
      .insert(insertRow as Database["public"]["Tables"]["beta_testers"]["Insert"])
      .select("*")
      .single();

    if (error) {
      if (error.code === "23505") {
        return NextResponse.json(
          { error: "Conflict", code: "ALREADY_INVITED", message: "That email is already in beta testers." },
          { status: 409, headers: NO_STORE_HEADERS }
        );
      }
      return internalErrorResponse("Unable to record beta invitation.");
    }

    const auditRes = await recordAuditLog(auth.adminSupabase, {
      actor: auth.user,
      area: "testers",
      action: "Recorded beta tester invitation",
      targetId: data.id,
      metadata: { cohort: parsed.data.cohort ?? null },
    });
    const auditErr = auditFailureResponse(auditRes);
    if (auditErr) return auditErr;

    let emailSent = false;
    try {
      const emailRes = await sendBetaInvitationEmail(
        {
          testerId: data.id,
          email: data.email,
          cohort: data.cohort,
        },
        deps.emailDeps
      );
      emailSent = Boolean(emailRes.sent);
    } catch {
      emailSent = false;
    }

    return NextResponse.json(
      {
        tester: data,
        emailSent,
        notice: emailSent
          ? "Invitation recorded and accepted by Resend for delivery."
          : "Invitation recorded in database. Email was not sent (provider unconfigured or delivery failed).",
      },
      { status: 201, headers: NO_STORE_HEADERS }
    );
  } catch {
    return internalErrorResponse("Unable to record beta invitation.");
  }
}

export async function handleAdminTesterUpdate(
  req: NextRequest,
  id: string,
  deps: AdminGuardDependencies = {}
) {
  const auth = await requireAdmin(req.headers.get("authorization"), deps);
  if (!auth.ok) return authErrorResponse(auth);

  if (!UuidSchema.safeParse(id).success) {
    return NextResponse.json(
      { error: "Bad Request", code: "INVALID_ID", message: "Invalid tester ID." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Bad Request", code: "INVALID_JSON", message: "Invalid JSON body." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const parsed = UpdateTesterSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Bad Request", code: "VALIDATION_ERROR", message: "Invalid tester update." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  try {
    const { data: existing, error: fetchErr } = await auth.adminSupabase
      .from("beta_testers")
      .select("id, user_id, status")
      .eq("id", id)
      .maybeSingle();

    if (fetchErr) return internalErrorResponse("Unable to load beta tester.");
    if (!existing) {
      return NextResponse.json(
        { error: "Not Found", code: "NOT_FOUND", message: "Beta tester not found." },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    const patch: Database["public"]["Tables"]["beta_testers"]["Update"] = {};
    if (parsed.data.action === "revoke") {
      patch.status = "revoked";
      patch.revoked_at = new Date().toISOString();
    } else if (parsed.data.action === "restore") {
      patch.status = existing.user_id ? "active" : "invited";
      patch.revoked_at = null;
    }
    if (parsed.data.cohort !== undefined) patch.cohort = parsed.data.cohort;
    if (parsed.data.notes !== undefined) patch.notes = parsed.data.notes;

    const { data: updated, error: updateErr } = await auth.adminSupabase
      .from("beta_testers")
      .update(patch)
      .eq("id", id)
      .select("*")
      .single();

    if (updateErr) return internalErrorResponse("Unable to update beta tester.");

    const auditRes = await recordAuditLog(auth.adminSupabase, {
      actor: auth.user,
      area: "testers",
      action:
        parsed.data.action === "revoke"
          ? "Revoked beta tester access"
          : parsed.data.action === "restore"
            ? "Restored beta tester access"
            : "Updated beta tester metadata",
      targetId: id,
      metadata: { fromStatus: existing.status, toStatus: updated.status },
    });
    const auditErr = auditFailureResponse(auditRes);
    if (auditErr) return auditErr;

    return NextResponse.json({ tester: updated }, { status: 200, headers: NO_STORE_HEADERS });
  } catch {
    return internalErrorResponse("Unable to update beta tester.");
  }
}

export async function handleAdminUsersList(
  req: NextRequest,
  deps: AdminGuardDependencies = {}
) {
  const auth = await requireAdmin(req.headers.get("authorization"), deps);
  if (!auth.ok) return authErrorResponse(auth);

  try {
    const sp = req.nextUrl.searchParams;
    const { items, truncated } = await listAdminUsers(auth.adminSupabase, {
      role: sp.get("role") || undefined,
      q: sp.get("q") || undefined,
    });
    return NextResponse.json({ items, truncated }, { status: 200, headers: NO_STORE_HEADERS });
  } catch {
    return internalErrorResponse("Unable to load users.");
  }
}

export async function handleAdminAccessUpdate(
  req: NextRequest,
  deps: AdminGuardDependencies = {}
) {
  const auth = await requireAdmin(req.headers.get("authorization"), deps);
  if (!auth.ok) return authErrorResponse(auth);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Bad Request", code: "INVALID_JSON", message: "Invalid JSON body." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const parsed = UpdateAdminRoleSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Bad Request", code: "VALIDATION_ERROR", message: "Invalid role request." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const { userId, action } = parsed.data;
  if (action === "revoke" && userId === auth.user.id) {
    return NextResponse.json(
      { error: "Conflict", code: "SELF_REVOKE_DENIED", message: "You cannot remove your own admin access." },
      { status: 409, headers: NO_STORE_HEADERS }
    );
  }

  try {
    if (action === "revoke") {
      let rpcHandled = false;
      const rpcClient = auth.adminSupabase as unknown as {
        rpc?: (
          fn: string,
          args: Record<string, unknown>
        ) => Promise<{ data: string | null; error: { code?: string; message?: string } | null }>;
      };

      if (typeof rpcClient.rpc === "function") {
        const { data: rpcStatus, error: rpcErr } = await rpcClient.rpc(
          "revoke_admin_role_safe",
          {
            p_target_user_id: userId,
            p_actor_id: auth.user.id,
          }
        );

        if (!rpcErr) {
          rpcHandled = true;
          if (rpcStatus === "SELF_REVOKE_DENIED") {
            return NextResponse.json(
              { error: "Conflict", code: "SELF_REVOKE_DENIED", message: "You cannot remove your own admin access." },
              { status: 409, headers: NO_STORE_HEADERS }
            );
          }
          if (rpcStatus === "LAST_ADMIN_PROTECTED") {
            return NextResponse.json(
              { error: "Conflict", code: "LAST_ADMIN_PROTECTED", message: "Cannot remove the last administrator." },
              { status: 409, headers: NO_STORE_HEADERS }
            );
          }
          if (rpcStatus === "NOT_FOUND") {
            return NextResponse.json(
              { error: "Not Found", code: "NOT_FOUND", message: "Administrator role not found." },
              { status: 404, headers: NO_STORE_HEADERS }
            );
          }
          if (rpcStatus !== "OK") {
            return internalErrorResponse("Unable to revoke admin role.");
          }
        } else if (rpcErr.code !== "PGRST202" && rpcErr.code !== "42883") {
          return internalErrorResponse("Unable to revoke admin role.");
        }
      }

      if (!rpcHandled) {
        const { count, error: countErr } = await auth.adminSupabase
          .from("user_roles")
          .select("user_id", { count: "exact", head: true })
          .eq("role", "admin");
        if (countErr) return internalErrorResponse("Unable to verify admin count.");
        if ((count ?? 0) <= 1) {
          return NextResponse.json(
            { error: "Conflict", code: "LAST_ADMIN_PROTECTED", message: "Cannot remove the last administrator." },
            { status: 409, headers: NO_STORE_HEADERS }
          );
        }

        const { error } = await auth.adminSupabase
          .from("user_roles")
          .delete()
          .eq("user_id", userId)
          .eq("role", "admin");
        if (error) return internalErrorResponse("Unable to revoke admin role.");
      }

      const auditRes = await recordAuditLog(auth.adminSupabase, {
        actor: auth.user,
        area: "access",
        action: "Revoked admin role",
        targetId: userId,
      });
      const auditErr = auditFailureResponse(auditRes);
      if (auditErr) return auditErr;

      return NextResponse.json({ ok: true, action: "revoke", userId }, { status: 200, headers: NO_STORE_HEADERS });
    }

    const { error } = await auth.adminSupabase
      .from("user_roles")
      .upsert(
        { user_id: userId, role: "admin", granted_by: auth.user.id },
        { onConflict: "user_id" }
      );
    if (error) return internalErrorResponse("Unable to grant admin role.");

    const auditRes = await recordAuditLog(auth.adminSupabase, {
      actor: auth.user,
      area: "access",
      action: "Granted admin role",
      targetId: userId,
    });
    const auditErr = auditFailureResponse(auditRes);
    if (auditErr) return auditErr;

    return NextResponse.json({ ok: true, action: "grant", userId }, { status: 200, headers: NO_STORE_HEADERS });
  } catch {
    return internalErrorResponse("Unable to update administrator access.");
  }
}

export async function handleAdminAuditList(
  req: NextRequest,
  deps: AdminGuardDependencies = {}
) {
  const auth = await requireAdmin(req.headers.get("authorization"), deps);
  if (!auth.ok) return authErrorResponse(auth);

  try {
    const sp = req.nextUrl.searchParams;
    const { entries, migrationPending } = await listAdminAuditLog(auth.adminSupabase, {
      area: sp.get("area") || undefined,
      q: sp.get("q") || undefined,
    });
    return NextResponse.json(
      { entries: entries.slice(0, ADMIN_LIST_LIMIT), total: entries.length, migrationPending },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch {
    return internalErrorResponse("Unable to load audit log.");
  }
}

export async function handleAdminSearch(
  req: NextRequest,
  deps: AdminGuardDependencies = {}
) {
  const auth = await requireAdmin(req.headers.get("authorization"), deps);
  if (!auth.ok) return authErrorResponse(auth);

  const q = (req.nextUrl.searchParams.get("q") || "").trim();
  if (!q) {
    return NextResponse.json(
      { feedback: [], testers: [], users: [] },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  }

  try {
    const [feedback, testers, users] = await Promise.all([
      listAdminFeedback(auth.adminSupabase, { q }),
      listAdminTesters(auth.adminSupabase, { q }),
      listAdminUsers(auth.adminSupabase, { q }).then((r) => r.items),
    ]);

    return NextResponse.json(
      {
        feedback: feedback.slice(0, 6).map((f) => ({
          id: f.id,
          title: f.title,
          status: f.status,
          severity: f.severity,
        })),
        testers: testers.slice(0, 6).map((t) => ({
          id: t.id,
          email: t.email,
          status: t.status,
        })),
        users: users.slice(0, 6).map((u) => ({
          id: u.id,
          name: u.full_name || u.email || u.id.slice(0, 8),
          email: u.email,
          isAdmin: u.is_admin,
        })),
      },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch {
    return internalErrorResponse("Unable to search admin records.");
  }
}

export async function handleAdminExport(
  req: NextRequest,
  deps: AdminGuardDependencies = {}
) {
  const auth = await requireAdmin(req.headers.get("authorization"), deps);
  if (!auth.ok) return authErrorResponse(auth);

  const entity = req.nextUrl.searchParams.get("entity");
  try {
    let csv = "";
    let filename = "export.csv";

    if (entity === "feedback") {
      const rows = await listAdminFeedback(auth.adminSupabase, {});
      csv = toSafeCsv(
        ["id", "title", "category", "severity", "status", "reporter_name", "attachments", "created_at", "resolved_at"],
        rows.map((r) => [
          r.id,
          r.title,
          feedbackCategoryLabel(r.category, r.custom_category),
          r.severity,
          r.status,
          r.reporter_name,
          r.attachment_count,
          r.created_at,
          r.resolved_at || "",
        ])
      );
      filename = "devvault-feedback.csv";
    } else if (entity === "testers") {
      const rows = await listAdminTesters(auth.adminSupabase, {});
      csv = toSafeCsv(
        ["id", "email", "status", "cohort", "resources", "feedback", "invited_at", "activated_at", "revoked_at"],
        rows.map((r) => [
          r.id,
          r.email,
          r.status,
          r.cohort || "",
          r.resource_count,
          r.feedback_count,
          r.invited_at,
          r.activated_at || "",
          r.revoked_at || "",
        ])
      );
      filename = "devvault-beta-testers.csv";
    } else if (entity === "audit") {
      const { entries } = await listAdminAuditLog(auth.adminSupabase, {});
      csv = toSafeCsv(
        ["id", "created_at", "actor_name", "area", "action", "target_id"],
        entries.map((e) => [
          e.id,
          e.created_at,
          e.actor_name,
          e.area,
          e.action,
          e.target_id || "",
        ])
      );
      filename = "devvault-audit-log.csv";
    } else {
      return NextResponse.json(
        { error: "Bad Request", code: "INVALID_EXPORT", message: "Export entity must be feedback, testers, or audit." },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const auditRes = await recordAuditLog(auth.adminSupabase, {
      actor: auth.user,
      area: "export",
      action: `Exported ${entity} CSV`,
      targetId: entity,
    });
    const auditErr = auditFailureResponse(auditRes);
    if (auditErr) return auditErr;

    return new NextResponse(csv, {
      status: 200,
      headers: {
        ...NO_STORE_HEADERS,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch {
    return internalErrorResponse("Unable to export CSV.");
  }
}

import { type Database } from "@/lib/supabase/types";
