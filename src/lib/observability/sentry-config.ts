/**
 * DevVault — Sentry Configuration & Privacy Sanitization Hooks
 *
 * Ensures Sentry remains safely disabled when no DSN is configured, strips
 * all PII/headers/cookies/query params via `beforeSend` and `beforeBreadcrumb`,
 * and bridges the shared telemetry layer to Sentry when enabled.
 */

import {
  redactSensitiveString,
  sanitizeTelemetryMetadata,
  sanitizeUrlForTelemetry,
} from './redaction';
import type { TelemetryLevel, TelemetryRecord, TelemetrySink } from './telemetry';

export interface SentryLikeClient {
  captureException: (err: unknown, context?: Record<string, unknown>) => unknown;
  captureMessage?: (message: string, context?: Record<string, unknown>) => unknown;
  addBreadcrumb?: (breadcrumb: Record<string, unknown>) => void;
}

export function resolveSentryDsn(isClient: boolean): string | undefined {
  const raw = isClient
    ? process.env.NEXT_PUBLIC_SENTRY_DSN
    : process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN;

  if (!raw || typeof raw !== 'string') {
    return undefined;
  }

  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.includes('your-sentry-dsn') ||
    trimmed.includes('examplePublicKey') ||
    trimmed === 'disabled'
  ) {
    return undefined;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return undefined;
    }
    return trimmed;
  } catch {
    return undefined;
  }
}

export function isSentryEnabled(isClient: boolean): boolean {
  return Boolean(resolveSentryDsn(isClient));
}

export function resolveSentryEnvironment(): string {
  return (
    process.env.SENTRY_ENVIRONMENT ||
    process.env.NEXT_PUBLIC_APP_ENV ||
    process.env.VERCEL_ENV ||
    process.env.NODE_ENV ||
    'development'
  );
}

/**
 * Strips headers, cookies, user PII, query parameters, and sensitive tokens
 * before any event is transmitted to Sentry.
 */
export function sanitizeSentryEvent<T extends Record<string, any>>(event: T): T {
  const cloned: Record<string, any> = { ...event };

  if (cloned.request && typeof cloned.request === 'object') {
    const req = { ...cloned.request };
    delete req.headers;
    delete req.cookies;
    delete req.data;
    delete req.query_string;
    if (typeof req.url === 'string') {
      req.url = sanitizeUrlForTelemetry(req.url);
    }
    cloned.request = req;
  }

  if (cloned.user && typeof cloned.user === 'object') {
    const sanitizedUser: Record<string, unknown> = {};
    if (typeof cloned.user.id === 'string' && cloned.user.id.startsWith('h_')) {
      sanitizedUser.id = cloned.user.id;
    }
    cloned.user = sanitizedUser;
  }

  if (typeof cloned.message === 'string') {
    cloned.message = redactSensitiveString(cloned.message);
  }

  if (cloned.exception && Array.isArray(cloned.exception.values)) {
    cloned.exception = {
      ...cloned.exception,
      values: cloned.exception.values.map((val: Record<string, any>) => ({
        ...val,
        value: typeof val.value === 'string' ? redactSensitiveString(val.value) : val.value,
      })),
    };
  }

  if (cloned.extra && typeof cloned.extra === 'object') {
    cloned.extra = sanitizeTelemetryMetadata(cloned.extra) ?? {};
  }

  return cloned as T;
}

/**
 * Sanitizes Sentry breadcrumbs so URLs never retain query parameters or tokens.
 */
export function sanitizeSentryBreadcrumb<T extends Record<string, any>>(
  breadcrumb: T | null | undefined
): T | null {
  if (!breadcrumb || typeof breadcrumb !== 'object') {
    return null;
  }

  const sanitized: Record<string, any> = { ...breadcrumb };

  if (typeof sanitized.message === 'string') {
    sanitized.message = redactSensitiveString(sanitized.message);
  }

  if (sanitized.data && typeof sanitized.data === 'object') {
    const cleanData: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(sanitized.data)) {
      if (k === 'url' || k === 'from' || k === 'to') {
        if (typeof v === 'string') {
          cleanData[k] = sanitizeUrlForTelemetry(v);
        }
      } else if (typeof v === 'string') {
        cleanData[k] = redactSensitiveString(v);
      } else if (typeof v === 'number' || typeof v === 'boolean') {
        cleanData[k] = v;
      }
    }
    sanitized.data = cleanData;
  }

  return sanitized as T;
}

function mapSeverity(level: TelemetryLevel): 'debug' | 'info' | 'warning' | 'error' | 'fatal' {
  return level;
}

/**
 * Creates a TelemetrySink backed by Sentry. When `enabled` is false, returns a
 * safe no-op sink so callers never need conditional checks.
 */
export function createSentryTelemetrySink(
  client: SentryLikeClient,
  enabled: boolean
): TelemetrySink {
  if (!enabled) {
    return {};
  }

  return {
    captureEvent(record: TelemetryRecord) {
      client.addBreadcrumb?.({
        category: record.operation || 'telemetry',
        message: record.event,
        level: mapSeverity(record.level),
        data: {
          route: record.route,
          errorCode: record.errorCode,
          durationMs: record.durationMs,
          requestId: record.requestId,
        },
      });
    },
    captureException(err, context) {
      client.captureException(err, {
        level: mapSeverity(context.level),
        tags: {
          event: context.event,
          ...(context.route ? { route: context.route } : {}),
          ...(context.operation ? { operation: context.operation } : {}),
          ...(context.errorCode ? { errorCode: context.errorCode } : {}),
          ...(context.requestId ? { requestId: context.requestId } : {}),
        },
        extra: context.metadata,
      });
    },
  };
}
