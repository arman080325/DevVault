/**
 * DevVault — Resend Webhook Receiver (Official Resend SDK Verification)
 *
 * Uses `resend.webhooks.verify()` (Svix specification: whsec_ decoding,
 * 5-minute replay protection, constant-time comparison) against the raw request
 * body, claims `svix-id` durably via `public.app_settings` primary key
 * (`23505` conflict), and fails closed with 503 if durable storage is unavailable
 * so Svix retries safely without silent double-counting.
 */

import "server-only";
import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { type SupabaseClient } from "@supabase/supabase-js";
import { Resend } from "resend";
import { getEmailConfig } from "@/lib/email/config";
import { recordWebhookMetric } from "@/lib/email/resend-service";
import { hashCorrelationId } from "@/lib/observability/redaction";
import { emitTelemetry } from "@/lib/observability/telemetry";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { type Database } from "@/lib/supabase/types";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

export interface WebhookVerifyInput {
  payload: string;
  headers: {
    id: string;
    timestamp: string;
    signature: string;
  };
  webhookSecret: string;
}

export interface WebhookEventResult {
  type?: string;
  data?: {
    email_id?: string;
    to?: string[];
    tags?: Record<string, string> | Array<{ name?: string; value?: string }>;
  };
}

export type WebhookVerifier = (input: WebhookVerifyInput) => WebhookEventResult;

export interface WebhookHandlerDeps {
  webhookSecret?: string | null;
  verifier?: WebhookVerifier;
  getAdminSupabase?: () => SupabaseClient<Database>;
}

let cachedVerifierClient: Resend | null = null;

function defaultWebhookVerifier(input: WebhookVerifyInput): WebhookEventResult {
  if (!cachedVerifierClient) {
    cachedVerifierClient = new Resend(
      (process.env.RESEND_API_KEY || "").trim() || "re_webhook_verifier"
    );
  }
  return cachedVerifierClient.webhooks.verify(input) as unknown as WebhookEventResult;
}

export function resetWebhookDedupCacheForTests(): void {
  // Retained as a no-op export for test-suite compatibility.
}

type ClaimResult =
  | { status: "claimed" }
  | { status: "duplicate" }
  | { status: "unavailable"; code: string };

async function claimWebhookEventOnce(
  svixId: string,
  eventType: string,
  deps: WebhookHandlerDeps
): Promise<ClaimResult> {
  const dedupKey = `wh:${crypto
    .createHash("sha256")
    .update(svixId)
    .digest("hex")
    .slice(0, 32)}`;

  let adminSupabase: SupabaseClient<Database> | null = null;
  try {
    adminSupabase = (deps.getAdminSupabase ?? (() => createAdminSupabase()))();
  } catch {
    adminSupabase = null;
  }

  if (!adminSupabase) {
    return { status: "unavailable", code: "ADMIN_CLIENT_UNAVAILABLE" };
  }

  try {
    const db = adminSupabase as unknown as {
      from: (table: string) => {
        insert: (row: Record<string, unknown>) => Promise<{
          error: { code?: string; message?: string } | null;
        }>;
      };
    };
    const { error } = await db.from("app_settings").insert({
      key: dedupKey,
      value: { type: eventType, recordedAt: new Date().toISOString() },
      updated_at: new Date().toISOString(),
    });
    if (!error) {
      return { status: "claimed" };
    }
    if (error.code === "23505") {
      return { status: "duplicate" };
    }
    return { status: "unavailable", code: error.code || "DEDUP_STORAGE_ERROR" };
  } catch {
    return { status: "unavailable", code: "DEDUP_STORAGE_EXCEPTION" };
  }
}

function mapWebhookEventKind(
  eventType: string
): "accepted" | "delivered" | "bounced" | "complained" | "failed" | null {
  if (eventType === "email.sent") return "accepted";
  if (eventType === "email.delivered") return "delivered";
  if (eventType === "email.bounced") return "bounced";
  if (eventType === "email.complained") return "complained";
  if (eventType === "email.failed" || eventType === "email.delivery_delayed") {
    return "failed";
  }
  return null;
}

const ALLOWED_WORKFLOWS = new Set([
  "beta_invitation",
  "feedback_confirmation",
  "feedback_admin_alert",
  "feedback_status_update",
  "feedback_admin_reply",
  "resend_webhook",
]);

function resolveWebhookWorkflow(eventData: WebhookEventResult): string {
  const tags = eventData.data?.tags;
  let candidate: string | undefined;
  if (Array.isArray(tags)) {
    const match = tags.find((t) => t?.name === "workflow" && typeof t.value === "string");
    candidate = match?.value;
  } else if (tags && typeof tags === "object") {
    const val = (tags as Record<string, unknown>).workflow;
    if (typeof val === "string") candidate = val;
  }
  const normalized = (candidate || "").trim().toLowerCase();
  return ALLOWED_WORKFLOWS.has(normalized) ? normalized : "resend_webhook";
}

function computeKeyedRecipientHash(
  eventData: WebhookEventResult,
  fallbackWebhookSecret: string | null | undefined,
  explicitHashSecret?: string | null
): string | null {
  const key = (
    explicitHashSecret ||
    process.env.EMAIL_HASH_SECRET ||
    fallbackWebhookSecret ||
    process.env.RESEND_WEBHOOK_SECRET ||
    ""
  ).trim();
  if (!key) return null;
  const firstRecipient = Array.isArray(eventData.data?.to) ? eventData.data.to[0] : undefined;
  if (typeof firstRecipient !== "string") return null;
  const normalized = firstRecipient.trim().toLowerCase();
  if (!normalized || !normalized.includes("@")) return null;
  return `hmac_${crypto.createHmac("sha256", key).update(normalized).digest("hex").slice(0, 32)}`;
}

type TelemetryPersistResult =
  | { status: "persisted" }
  | { status: "duplicate" }
  | { status: "migration_pending" }
  | { status: "not_applicable" }
  | { status: "failed" };

async function persistEmailEventDurable(
  svixId: string,
  eventType: string,
  emailId: string,
  eventData: WebhookEventResult,
  fallbackWebhookSecret: string | null | undefined,
  deps: WebhookHandlerDeps & { emailHashSecret?: string | null }
): Promise<TelemetryPersistResult> {
  const mapped = mapWebhookEventKind(eventType);
  if (!mapped) return { status: "not_applicable" };
  let adminSupabase: SupabaseClient<Database> | null = null;
  try {
    adminSupabase = (deps.getAdminSupabase ?? (() => createAdminSupabase()))();
  } catch {
    return { status: "failed" };
  }
  if (!adminSupabase) return { status: "failed" };

  try {
    const db = adminSupabase as unknown as {
      from: (table: string) => {
        insert: (row: Record<string, unknown>) => Promise<{ error: { code?: string; message?: string } | null }>;
      };
    };
    const { error } = await db.from("email_events").insert({
      provider_event_id: svixId,
      message_id: emailId || svixId,
      workflow: resolveWebhookWorkflow(eventData),
      event: mapped,
      recipient_hash: computeKeyedRecipientHash(eventData, fallbackWebhookSecret, deps.emailHashSecret),
    });
    if (!error) return { status: "persisted" };
    if (error.code === "23505") return { status: "duplicate" };
    if (
      error.code === "42P01" ||
      error.code === "PGRST205" ||
      /does not exist|could not find the table/i.test(error.message || "")
    ) {
      return { status: "migration_pending" };
    }
    return { status: "failed" };
  } catch {
    return { status: "failed" };
  }
}

export async function handleResendWebhook(
  req: NextRequest,
  deps: WebhookHandlerDeps & { emailHashSecret?: string | null } = {}
): Promise<NextResponse> {
  const secret =
    deps.webhookSecret !== undefined
      ? deps.webhookSecret
      : getEmailConfig().webhookSecret;

  if (!secret) {
    return NextResponse.json(
      { error: "Service Unavailable", code: "WEBHOOK_NOT_CONFIGURED" },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }

  const svixId = req.headers.get("svix-id");
  const svixTimestamp = req.headers.get("svix-timestamp");
  const svixSignature = req.headers.get("svix-signature");

  if (!svixId || !svixTimestamp || !svixSignature) {
    return NextResponse.json(
      { error: "Unauthorized", code: "INVALID_WEBHOOK_SIGNATURE" },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    return NextResponse.json(
      { error: "Bad Request", code: "INVALID_BODY" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const verify = deps.verifier ?? defaultWebhookVerifier;
  let verifiedEvent: WebhookEventResult;
  try {
    verifiedEvent = verify({
      payload: rawBody,
      headers: {
        id: svixId,
        timestamp: svixTimestamp,
        signature: svixSignature,
      },
      webhookSecret: secret,
    });
  } catch {
    return NextResponse.json(
      { error: "Unauthorized", code: "INVALID_WEBHOOK_SIGNATURE" },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  if (!verifiedEvent || typeof verifiedEvent !== "object") {
    return NextResponse.json(
      { error: "Bad Request", code: "INVALID_JSON" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const eventType =
    typeof verifiedEvent.type === "string" ? verifiedEvent.type : "unknown";
  const emailId =
    typeof verifiedEvent.data?.email_id === "string"
      ? verifiedEvent.data.email_id
      : "";

  const telemetryRes = await persistEmailEventDurable(
    svixId,
    eventType,
    emailId,
    verifiedEvent,
    secret,
    deps
  );

  if (telemetryRes.status === "duplicate") {
    return NextResponse.json(
      { received: true, deduplicated: true, type: eventType },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  }

  if (telemetryRes.status === "failed") {
    return NextResponse.json(
      {
        error: "Service Unavailable",
        code: "WEBHOOK_TELEMETRY_UNAVAILABLE",
        message: "Email event telemetry persistence failed; please retry.",
      },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }

  const claim = await claimWebhookEventOnce(svixId, eventType, deps);
  if (claim.status === "unavailable") {
    return NextResponse.json(
      {
        error: "Service Unavailable",
        code: "WEBHOOK_DEDUP_UNAVAILABLE",
        message: "Webhook deduplication storage is unavailable; please retry.",
      },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }
  if (claim.status === "duplicate" && telemetryRes.status !== "persisted") {
    return NextResponse.json(
      { received: true, deduplicated: true, type: eventType },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  }

  recordWebhookMetric(eventType);
  emitTelemetry({
    event: "email.webhook.received",
    level:
      eventType === "email.bounced" || eventType === "email.complained"
        ? "warning"
        : "info",
    route: "/api/webhooks/resend",
    operation: eventType,
    metadata: {
      correlationHash: hashCorrelationId(emailId || eventType),
    },
  });

  return NextResponse.json(
    { received: true, type: eventType },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}