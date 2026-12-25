/**
 * DevVault — Resend Webhook Receiver (Svix HMAC-SHA256 Verified)
 *
 * Verifies Svix webhook signatures (`svix-id`, `svix-timestamp`, `svix-signature`)
 * against `RESEND_WEBHOOK_SECRET` and records privacy-safe delivery/bounce/complaint
 * counters and telemetry without persisting PII or email bodies.
 */

import "server-only";
import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getEmailConfig } from "@/lib/email/config";
import { recordWebhookMetric } from "@/lib/email/resend-service";
import { hashCorrelationId } from "@/lib/observability/redaction";
import { emitTelemetry } from "@/lib/observability/telemetry";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };
const MAX_TIMESTAMP_DRIFT_SEC = 5 * 60;

export function verifyResendWebhookSignature(params: {
  secret: string;
  rawBody: string;
  svixId: string | null;
  svixTimestamp: string | null;
  svixSignature: string | null;
  nowSec?: number;
}): boolean {
  const { secret, rawBody, svixId, svixTimestamp, svixSignature } = params;
  if (!secret || !svixId || !svixTimestamp || !svixSignature) return false;

  const ts = Number(svixTimestamp);
  if (!Number.isFinite(ts)) return false;
  const now = params.nowSec ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - ts) > MAX_TIMESTAMP_DRIFT_SEC) return false;

  const rawSecret = secret.startsWith("whsec_") ? secret.slice(6) : secret;
  let keyBytes: Buffer;
  try {
    keyBytes = Buffer.from(rawSecret, "base64");
  } catch {
    return false;
  }
  if (keyBytes.length === 0) return false;

  const signedContent = `${svixId}.${svixTimestamp}.${rawBody}`;
  const expectedSig = crypto
    .createHmac("sha256", keyBytes)
    .update(signedContent)
    .digest();

  const signatures = svixSignature.split(" ");
  for (const part of signatures) {
    const [version, b64] = part.split(",");
    if (version !== "v1" || !b64) continue;
    try {
      const provided = Buffer.from(b64, "base64");
      if (
        provided.length === expectedSig.length &&
        crypto.timingSafeEqual(provided, expectedSig)
      ) {
        return true;
      }
    } catch {
      continue;
    }
  }
  return false;
}

export async function handleResendWebhook(
  req: NextRequest,
  deps: { webhookSecret?: string | null; nowSec?: number } = {}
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

  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    return NextResponse.json(
      { error: "Bad Request", code: "INVALID_BODY" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const valid = verifyResendWebhookSignature({
    secret,
    rawBody,
    svixId: req.headers.get("svix-id"),
    svixTimestamp: req.headers.get("svix-timestamp"),
    svixSignature: req.headers.get("svix-signature"),
    nowSec: deps.nowSec,
  });

  if (!valid) {
    return NextResponse.json(
      { error: "Unauthorized", code: "INVALID_WEBHOOK_SIGNATURE" },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  let eventType = "unknown";
  let emailId = "";
  try {
    const parsed = JSON.parse(rawBody) as {
      type?: unknown;
      data?: { email_id?: unknown };
    };
    if (typeof parsed.type === "string") eventType = parsed.type;
    if (typeof parsed.data?.email_id === "string") emailId = parsed.data.email_id;
  } catch {
    return NextResponse.json(
      { error: "Bad Request", code: "INVALID_JSON" },
      { status: 400, headers: NO_STORE_HEADERS }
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

