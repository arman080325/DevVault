/**
 * DevVault — Shared Structured Telemetry Layer
 *
 * Provides a consistent, privacy-safe event schema across client and server
 * boundaries with expected vs. unexpected error classification and pluggable
 * monitoring sinks (Sentry when configured, safe no-op when absent).
 */

import {
  redactSensitiveString,
  sanitizeTelemetryMetadata,
  sanitizeUrlForTelemetry,
  TelemetryPrimitive,
} from './redaction';

export type TelemetryLevel = 'debug' | 'info' | 'warning' | 'error' | 'fatal';

export type TelemetryEventName =
  | 'metadata.extraction.started'
  | 'metadata.extraction.succeeded'
  | 'metadata.provider.unavailable'
  | 'metadata.provider.timeout'
  | 'metadata.request.rejected'
  | 'metadata.auth.rejected'
  | 'metadata.rate_limit.exceeded'
  | 'metadata.deadline.exceeded'
  | 'metadata.server.unexpected_error'
  | 'persistence.remote.failed'
  | 'persistence.remote.rejected_non_retryable'
  | 'offline.queue.enqueued'
  | 'offline.sync.retry_scheduled'
  | 'offline.sync.dead_letter'
  | 'offline.sync.auth_paused'
  | 'offline.storage.memory_fallback'
  | 'offline.storage.idb_recovered'
  | 'offline.lease.failed'
  | 'account.delete.succeeded'
  | 'account.delete.failed'
  | 'auth.session.error'
  | 'auth.user.error'
  | 'pwa.sw.registration_failed'
  | 'client.error_boundary.triggered'
  | 'server.request.unhandled_error'
  | 'feedback.submission.succeeded'
  | 'feedback.submission.rejected'
  | 'feedback.attachment.uploaded'
  | 'feedback.attachment.rejected'
  | 'feedback.attachment.cleanup_failed'
  | 'email.send.succeeded'
  | 'email.send.failed'
  | 'email.send.skipped'
  | 'email.webhook.received';

export interface TelemetryRecord {
  event: TelemetryEventName;
  level: TelemetryLevel;
  timestamp: string;
  environment: string;
  requestId?: string;
  route?: string;
  operation?: string;
  errorCode?: string;
  durationMs?: number;
  metadata?: Record<string, TelemetryPrimitive>;
}

export interface TelemetryEmitInput {
  event: TelemetryEventName;
  level?: TelemetryLevel;
  requestId?: string;
  route?: string;
  operation?: string;
  errorCode?: string;
  durationMs?: number;
  metadata?: Record<string, unknown>;
}

export interface TelemetrySink {
  captureEvent?: (record: TelemetryRecord) => void;
  captureException?: (
    err: unknown,
    context: {
      level: TelemetryLevel;
      event: TelemetryEventName;
      requestId?: string;
      route?: string;
      operation?: string;
      errorCode?: string;
      metadata?: Record<string, TelemetryPrimitive>;
    }
  ) => void;
}

export interface ErrorClassification {
  isExpected: boolean;
  level: TelemetryLevel;
  errorCode: string;
  errorName: string;
}

const EXPECTED_METADATA_CODES = new Set([
  'INVALID_URL',
  'INVALID_JSON',
  'VALIDATION_ERROR',
  'SSRF_DETECTED',
  'CONTENT_TYPE_REJECTED',
  'SIZE_LIMIT_EXCEEDED',
  'REDIRECT_LIMIT_EXCEEDED',
  'CANCELLED',
  'RATE_LIMIT_EXCEEDED',
  'UNAUTHORIZED',
  'TIMEOUT',
]);

let activeMonitoringSink: TelemetrySink | null = null;
let testSink: TelemetrySink | null = null;

export function registerTelemetrySink(sink: TelemetrySink | null): void {
  activeMonitoringSink = sink;
}

export function setTelemetryTestSink(sink: TelemetrySink | null): void {
  testSink = sink;
}

export function resolveTelemetryEnvironment(): string {
  return (
    process.env.SENTRY_ENVIRONMENT ||
    process.env.NEXT_PUBLIC_APP_ENV ||
    process.env.VERCEL_ENV ||
    process.env.NODE_ENV ||
    'development'
  );
}

/**
 * Classifies an error as expected/user-facing (never reported as high-severity)
 * vs. unexpected operational/system failure.
 */
export function classifyOperationalError(err: unknown): ErrorClassification {
  if (err && typeof err === 'object') {
    const anyErr = err as {
      code?: unknown;
      statusCode?: unknown;
      name?: unknown;
      isOperational?: unknown;
    };
    const code = typeof anyErr.code === 'string' ? anyErr.code : '';
    const name = typeof anyErr.name === 'string' ? anyErr.name : 'Error';
    const statusCode = typeof anyErr.statusCode === 'number' ? anyErr.statusCode : undefined;

    if (code && EXPECTED_METADATA_CODES.has(code)) {
      return {
        isExpected: true,
        level: code === 'CANCELLED' ? 'info' : 'warning',
        errorCode: code,
        errorName: name,
      };
    }

    if (statusCode && statusCode >= 400 && statusCode < 500) {
      return {
        isExpected: true,
        level: 'warning',
        errorCode: code || `HTTP_${statusCode}`,
        errorName: name,
      };
    }

    if (code) {
      return {
        isExpected: false,
        level: 'error',
        errorCode: redactSensitiveString(code),
        errorName: name,
      };
    }

    return {
      isExpected: false,
      level: 'error',
      errorCode: 'UNEXPECTED_ERROR',
      errorName: name,
    };
  }

  return {
    isExpected: false,
    level: 'error',
    errorCode: 'UNEXPECTED_ERROR',
    errorName: 'UnknownError',
  };
}

export function buildTelemetryRecord(input: TelemetryEmitInput): TelemetryRecord {
  const record: TelemetryRecord = {
    event: input.event,
    level: input.level ?? 'info',
    timestamp: new Date().toISOString(),
    environment: resolveTelemetryEnvironment(),
  };

  if (input.requestId) {
    record.requestId = redactSensitiveString(input.requestId);
  }
  if (input.route) {
    record.route = sanitizeUrlForTelemetry(input.route);
  }
  if (input.operation) {
    record.operation = redactSensitiveString(input.operation);
  }
  if (input.errorCode) {
    record.errorCode = redactSensitiveString(input.errorCode);
  }
  if (typeof input.durationMs === 'number' && Number.isFinite(input.durationMs)) {
    record.durationMs = Math.max(0, Math.round(input.durationMs));
  }

  const cleanMeta = sanitizeTelemetryMetadata(input.metadata);
  if (cleanMeta) {
    record.metadata = cleanMeta;
  }

  return record;
}

function logStructuredRecord(record: TelemetryRecord): void {
  if (testSink) {
    return;
  }
  if (typeof window !== 'undefined') {
    if (record.level === 'error' || record.level === 'fatal') {
      console.error('[DevVault Telemetry]', record);
    } else if (record.level === 'warning') {
      console.warn('[DevVault Telemetry]', record);
    }
    return;
  }

  const line = JSON.stringify(record);
  if (record.level === 'error' || record.level === 'fatal') {
    console.error(line);
  } else if (record.level === 'warning') {
    console.warn(line);
  } else if (process.env.NODE_ENV !== 'test') {
    console.info(line);
  }
}

/**
 * Emits a privacy-safe structured telemetry event to structured logs and any
 * active monitoring sink (no-op when disabled).
 */
export function emitTelemetry(input: TelemetryEmitInput): TelemetryRecord {
  const record = buildTelemetryRecord(input);
  logStructuredRecord(record);

  try {
    testSink?.captureEvent?.(record);
  } catch {
    // Telemetry must never throw into application control flow
  }

  try {
    activeMonitoringSink?.captureEvent?.(record);
  } catch {
    // Monitoring sink errors are isolated
  }

  return record;
}

/**
 * Captures an operational error or unexpected exception, classifying severity
 * and forwarding unexpected failures to the external monitoring sink if active.
 */
export function captureOperationalException(
  err: unknown,
  context: {
    event: TelemetryEventName;
    requestId?: string;
    route?: string;
    operation?: string;
    errorCode?: string;
    durationMs?: number;
    levelOverride?: TelemetryLevel;
    metadata?: Record<string, unknown>;
  }
): TelemetryRecord {
  const classified = classifyOperationalError(err);
  const level = context.levelOverride ?? classified.level;
  const errorCode = context.errorCode ?? classified.errorCode;

  const record = emitTelemetry({
    event: context.event,
    level,
    requestId: context.requestId,
    route: context.route,
    operation: context.operation,
    errorCode,
    durationMs: context.durationMs,
    metadata: {
      ...context.metadata,
      errorName: classified.errorName,
    },
  });

  if (!classified.isExpected) {
    const captureContext = {
      level,
      event: context.event,
      requestId: record.requestId,
      route: record.route,
      operation: record.operation,
      errorCode: record.errorCode,
      metadata: record.metadata,
    };

    try {
      testSink?.captureException?.(err, captureContext);
    } catch {
      // Never propagate
    }

    try {
      activeMonitoringSink?.captureException?.(err, captureContext);
    } catch {
      // Never propagate
    }
  }

  return record;
}
