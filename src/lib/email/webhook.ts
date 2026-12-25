/**
 * DevVault — Resend Webhook Receiver (Official Resend SDK Verification)
 *
 * Uses `resend.webhooks.verify()` (Svix specification: whsec_ decoding,
 * 5-minute replay protection, constant-time comparison) against the raw request
 * body and records privacy-safe delivery/bounce/complaint telemetry.
 */

import "server-only";
import { NextRequest, NextResponse } from "next/server";
import { Resend } from "resend";
import { getEmailConfig } from "@/lib/email/config";
import { recordWebhookMetric } from "@/lib/email/resend-service";
import { hashCorrelationId } from "@/lib/observability/redaction";
import { emitTelemetry } from "@/lib/observability/telemetry";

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

export async function handleResendWebhook(
  req: NextRequest,
  deps: { webhookSecret?: string | null; verifier?: WebhookVerifier } = {}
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