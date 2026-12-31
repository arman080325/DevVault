/**
 * DevVault — Centralized Server-Only Resend Email Service
 *
 * - Single lazy Resend SDK client per API key (no duplicate initialization)
 * - Timeout + bounded retry (retryable 429/5xx/timeouts only; never permanent 4xx)
 * - Idempotency key forwarding + bounded in-memory deduplication
 * - Privacy-safe structured telemetry & operational health counters
 */

import "server-only";
import { Resend } from "resend";
import { getEmailConfig, isValidEmailAddress } from "@/lib/email/config";
import { hashCorrelationId } from "@/lib/observability/redaction";
import { emitTelemetry } from "@/lib/observability/telemetry";

export interface EmailSendRequest {
  to: string | string[];
  subject: string;
  html: string;
  text: string;
  idempotencyKey?: string;
  category:
    | "beta_invitation"
    | "feedback_confirmation"
    | "feedback_admin_alert"
    | "feedback_status_update"
    | "feedback_admin_reply";
  correlationId?: string;
}

export interface EmailSendResult {
  sent: boolean;
  accepted: boolean;
  deduplicated?: boolean;
  skipped?: boolean;
  id?: string;
  errorCode?: string;
  retryable?: boolean;
}

export interface ResendClientLike {
  emails: {
    send: (
      payload: {
        from: string;
        to: string[];
        subject: string;
        html: string;
        text: string;
        tags?: Array<{ name: string; value: string }>;
      },
      options?: { idempotencyKey?: string }
    ) => Promise<{
      data: { id: string } | null;
      error: { name?: string; message?: string; statusCode?: number | null } | null;
    }>;
  };
}

export interface EmailServiceDependencies {
  client?: ResendClientLike;
  timeoutMs?: number;
  maxAttempts?: number;
  sleepMs?: (ms: number) => Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_MAX_ATTEMPTS = 2;
const DEDUP_TTL_MS = 10 * 60 * 1000;
const MAX_DEDUP_ENTRIES = 1000;

let cachedApiKey: string | null = null;
let cachedClient: Resend | null = null;

const recentIdempotencyKeys = new Map<string, number>();

export interface EmailOperationalMetrics {
  acceptedCount: number;
  failedCount: number;
  deduplicatedCount: number;
  skippedCount: number;
  webhookDeliveredCount: number;
  webhookBouncedCount: number;
  webhookComplainedCount: number;
  lastErrorCode: string | null;
  lastAcceptedAt: string | null;
}

const metrics: EmailOperationalMetrics = {
  acceptedCount: 0,
  failedCount: 0,
  deduplicatedCount: 0,
  skippedCount: 0,
  webhookDeliveredCount: 0,
  webhookBouncedCount: 0,
  webhookComplainedCount: 0,
  lastErrorCode: null,
  lastAcceptedAt: null,
};

export function getEmailOperationalMetrics(): EmailOperationalMetrics {
  return { ...metrics };
}

export function recordWebhookMetric(
  eventType: "email.delivered" | "email.bounced" | "email.complained" | string
): void {
  if (eventType === "email.delivered") metrics.webhookDeliveredCount++;
  else if (eventType === "email.bounced") metrics.webhookBouncedCount++;
  else if (eventType === "email.complained") metrics.webhookComplainedCount++;
}

export function resetEmailServiceStateForTests(): void {
  recentIdempotencyKeys.clear();
  cachedApiKey = null;
  cachedClient = null;
  metrics.acceptedCount = 0;
  metrics.failedCount = 0;
  metrics.deduplicatedCount = 0;
  metrics.skippedCount = 0;
  metrics.webhookDeliveredCount = 0;
  metrics.webhookBouncedCount = 0;
  metrics.webhookComplainedCount = 0;
  metrics.lastErrorCode = null;
  metrics.lastAcceptedAt = null;
}

function getResendClient(apiKey: string): ResendClientLike {
  if (cachedClient && cachedApiKey === apiKey) {
    return cachedClient as unknown as ResendClientLike;
  }
  cachedClient = new Resend(apiKey);
  cachedApiKey = apiKey;
  return cachedClient as unknown as ResendClientLike;
}

function pruneDeduplicationCache(now: number): void {
  for (const [k, exp] of recentIdempotencyKeys.entries()) {
    if (exp <= now) recentIdempotencyKeys.delete(k);
  }
  while (recentIdempotencyKeys.size >= MAX_DEDUP_ENTRIES) {
    const oldest = recentIdempotencyKeys.keys().next().value;
    if (!oldest) break;
    recentIdempotencyKeys.delete(oldest);
  }
}

function normalizeRecipients(to: string | string[]): string[] {
  const list = Array.isArray(to) ? to : [to];
  const valid: string[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    const normalized = entry.trim().toLowerCase();
    if (isValidEmailAddress(normalized) && !seen.has(normalized)) {
      seen.add(normalized);
      valid.push(normalized);
    }
  }
  return valid.slice(0, 20);
}

function classifyProviderError(err: {
  name?: string;
  message?: string;
  statusCode?: number | null;
}): { code: string; retryable: boolean } {
  const status = typeof err.statusCode === "number" ? err.statusCode : 0;
  const name = (err.name || "").toLowerCase();
  if (status === 429 || status >= 500 || name.includes("rate_limit")) {
    return { code: status ? `RESEND_HTTP_${status}` : "RESEND_TRANSIENT", retryable: true };
  }
  if (name === "application_error" || name === "internal_server_error") {
    return { code: "RESEND_SERVER_ERROR", retryable: true };
  }
  return {
    code: status ? `RESEND_HTTP_${status}` : "RESEND_REJECTED",
    retryable: false,
  };
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("EMAIL_TIMEOUT")), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function sendTransactionalEmail(
  request: EmailSendRequest,
  deps: EmailServiceDependencies = {}
): Promise<EmailSendResult> {
  const config = getEmailConfig();
  const correlationHash = hashCorrelationId(
    request.correlationId || request.idempotencyKey || request.category
  );

  const recipients = normalizeRecipients(request.to);
  if (recipients.length === 0) {
    metrics.skippedCount++;
    emitTelemetry({
      event: "email.send.skipped",
      level: "warning",
      operation: request.category,
      errorCode: "INVALID_RECIPIENT",
      metadata: { correlationHash },
    });
    return {
      sent: false,
      accepted: false,
      skipped: true,
      errorCode: "INVALID_RECIPIENT",
      retryable: false,
    };
  }

  if (!deps.client && (!config.configured || !config.apiKey)) {
    metrics.skippedCount++;
    emitTelemetry({
      event: "email.send.skipped",
      level: "info",
      operation: request.category,
      errorCode: "EMAIL_NOT_CONFIGURED",
      metadata: { correlationHash },
    });
    return {
      sent: false,
      accepted: false,
      skipped: true,
      errorCode: "EMAIL_NOT_CONFIGURED",
      retryable: false,
    };
  }

  const now = Date.now();
  if (request.idempotencyKey) {
    pruneDeduplicationCache(now);
    const exp = recentIdempotencyKeys.get(request.idempotencyKey);
    if (exp && exp > now) {
      metrics.deduplicatedCount++;
      return {
        sent: true,
        accepted: true,
        deduplicated: true,
      };
    }
  }

  const client = deps.client ?? getResendClient(config.apiKey!);
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxAttempts = Math.max(1, Math.min(3, deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS));
  const sleep = deps.sleepMs ?? defaultSleep;

  let lastErrorCode = "EMAIL_SEND_FAILED";
  let lastRetryable = false;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await withTimeout(
        client.emails.send(
          {
            from: config.from,
            to: recipients,
            subject: request.subject.slice(0, 200),
            html: request.html,
            text: request.text,
            // Comes back in every webhook, so deliveries can be counted by kind of email.
            tags: [{ name: "workflow", value: request.category }],
          },
          request.idempotencyKey
            ? { idempotencyKey: request.idempotencyKey }
            : undefined
        ),
        timeoutMs
      );

      if (!response.error && response.data?.id) {
        if (request.idempotencyKey) {
          recentIdempotencyKeys.set(request.idempotencyKey, Date.now() + DEDUP_TTL_MS);
        }
        metrics.acceptedCount++;
        metrics.lastAcceptedAt = new Date().toISOString();
        emitTelemetry({
          event: "email.send.succeeded",
          level: "info",
          operation: request.category,
          metadata: {
            correlationHash,
            recipientCount: recipients.length,
          },
        });
        return {
          sent: true,
          accepted: true,
          id: response.data.id,
        };
      }

      const classified = classifyProviderError(response.error ?? {});
      lastErrorCode = classified.code;
      lastRetryable = classified.retryable;
      if (!classified.retryable) break;
    } catch (err) {
      const isTimeout = err instanceof Error && err.message === "EMAIL_TIMEOUT";
      lastErrorCode = isTimeout ? "EMAIL_TIMEOUT" : "EMAIL_NETWORK_ERROR";
      lastRetryable = true;
    }

    if (attempt < maxAttempts) {
      await sleep(150 * attempt);
    }
  }

  metrics.failedCount++;
  metrics.lastErrorCode = lastErrorCode;
  emitTelemetry({
    event: "email.send.failed",
    level: "warning",
    operation: request.category,
    errorCode: lastErrorCode,
    metadata: {
      correlationHash,
      retryable: lastRetryable,
    },
  });

  return {
    sent: false,
    accepted: false,
    errorCode: lastErrorCode,
    retryable: lastRetryable,
  };
}
