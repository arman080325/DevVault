/**
 * DevVault — Resend Webhook Receiver (Official Resend SDK Verification)
 *
 * Uses `resend.webhooks.verify()` (Svix specification: whsec_ decoding,
 * 5-minute replay protection, constant-time comparison) against the raw request
 * body, deduplicates `svix-id` durably via `public.app_settings` primary key
 * (`23505` conflict), and records privacy-safe telemetry.
 */

import "server-only";
import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { type SupabaseClient } from "@supabase/supabase-js";
import { Resend } from "resend";
import { isMissingRelationError } from "@/lib/admin/queries";
import { getEmailConfig } from "@/lib/email/config";
import { recordWebhookMetric } from "@/lib/email/resend-service";
import { hashCorrelationId } from "@/lib/observability/redaction";
import { emitTelemetry } from "@/lib/observability/telemetry";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { type Database } from "@/lib/supabase/types";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };
const MAX_LOCAL_DEDUP = 1000;
const localSeenWebhookIds = new Set<string>();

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
    // webhooks.verify() only uses input.webhookSecret; placeholder key avoids
    // requiring RESEND_API_KEY when only verifying incoming webhooks.
    cachedVerifierClient = new Resend(
      (process.env.RESEND_API_KEY || "").trim() || "re_webhook_verifier"
    );
  }
  return cachedVerifierClient.webhooks.verify(input) as unknown as WebhookEventResult;
}

export function resetWebhookDedupCacheForTests(): void {
  localSeenWebhookIds.clear();
}

function recordLocalDedup(dedupKey: string): boolean {
  if (localSeenWebhookIds.has(dedupKey)) return true;
  if (localSeenWebhookIds.size >= MAX_LOCAL_DEDUP) {
    const oldest = localSeenWebhookIds.values().next().value;
    if (oldest) localSeenWebhookIds.delete(oldest);
  }
  localSeenWebhookIds.add(dedupKey);
  return false;
}

async function claimWebhookEventOnce(
  svixId: string,
  eventType: string,
  deps: WebhookHandlerDeps
): Promise<{ duplicate: boolean }> {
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
    return { duplicate: recordLocalDedup(dedupKey) };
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
      return { duplicate: false };
    }
    if (error.code === "23505") {
      return { duplicate: true };
    }
    if (isMissingRelationError(error)) {
      return { duplicate: recordLocalDedup(dedupKey) };
    }
  } catch {
    // Fall back safely to process-local dedup
  }

  return { duplicate: recordLocalDedup(dedupKey) };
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

  const { duplicate } = await claimWebhookEventOnce(svixId, eventType, deps);
  if (duplicate) {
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