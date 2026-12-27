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
  data?: { email_id?: string };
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

async function persistEmailEventBestEffort(
  svixId: string,
  eventType: string,
  emailId: string,
  deps: WebhookHandlerDeps
): Promise<void> {
  const mapped = mapWebhookEventKind(eventType);
  if (!mapped) return;
  let adminSupabase: SupabaseClient<Database> | null = null;
  try {
    adminSupabase = (deps.getAdminSupabase ?? (() => createAdminSupabase()))();
  } catch {
    return;
  }
  if (!adminSupabase) return;

  try {
    const db = adminSupabase as unknown as {
      from: (table: string) => {
        insert: (row: Record<string, unknown>) => Promise<{ error: unknown }>;
      };
    };
    await db.from("email_events").insert({
      provider_event_id: svixId,
      message_id: emailId || svixId,
      workflow: "resend_webhook",
      event: mapped,
      recipient_hash: null,
    });
  } catch {
    // Table may be unapplied (migration_pending) or mocked in tests; do not fail webhook ACK.
  }
}

export async function handleResendWebhook(
  req: NextRequest,
  deps: WebhookHandlerDeps = {}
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
  if (claim.status === "duplicate") {
    return NextResponse.json(
      { received: true, deduplicated: true, type: eventType },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  }

  recordWebhookMetric(eventType);
  await persistEmailEventBestEffort(svixId, eventType, emailId, deps);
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