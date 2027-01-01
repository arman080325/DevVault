/**
 * DevVault — Metadata Extraction API Route
 *
 * POST /api/metadata/extract
 *
 * Protected endpoint for authenticated metadata extraction with SSRF defense,
 * Zod validation, runtime-isolated rate limiting, global deadline propagation,
 * and sanitized error responses.
 */

import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  MetadataError,
  metadataExtractor,
  metadataRateLimiter,
} from '@/lib/metadata';
import { authenticateMetadataRequest } from '@/lib/metadata/auth-config';
import {
  failedLookup,
  isCachedLookup,
  lookupOutcome,
  type LookupProvider,
  lookupProvider,
  recordLookup,
  shouldCountRateLimit,
} from '@/lib/metadata/usage-log';
import { hashCorrelationId } from '@/lib/observability/redaction';
import {
  captureOperationalException,
  emitTelemetry,
} from '@/lib/observability/telemetry';
import { createServerSupabase } from '@/lib/supabase/server';

export const runtime = 'nodejs';
export const maxDuration = 10;

const ExtractRequestSchema = z.object({
  url: z
    .string({
      error: (issue) =>
        issue.input === undefined ? 'URL is required.' : 'URL must be a string.',
    })
    .url('The provided string is not a valid URL format.'),
  skipCache: z.boolean().optional().default(false),
});

function resolveRequestId(req: NextRequest): string {
  const incoming = req.headers.get('x-request-id')?.trim();
  if (incoming && /^[A-Za-z0-9_-]{8,64}$/.test(incoming)) {
    return incoming;
  }
  return crypto.randomUUID();
}

export async function POST(req: NextRequest) {
  const startedAt = Date.now();
  const requestId = resolveRequestId(req);
  const route = '/api/metadata/extract';
  let correlationHash: string | undefined;
  let lookup: { provider: LookupProvider | null; fromCache: boolean; startedAt: number } | null =
    null;

  try {
    // 1. Authenticate Request (server-side decision; fails closed on missing config)
    const authResult = await authenticateMetadataRequest(
      req.headers.get('authorization'),
      () => createServerSupabase()
    );

    if (!authResult.ok) {
      emitTelemetry({
        event: 'metadata.auth.rejected',
        level: 'warning',
        requestId,
        route,
        operation: 'authenticate',
        errorCode: authResult.code,
        durationMs: Date.now() - startedAt,
        metadata: { statusCode: authResult.statusCode },
      });
      return NextResponse.json(
        {
          error: authResult.statusCode === 503 ? 'Service Unavailable' : 'Unauthorized',
          code: authResult.code,
          message: authResult.message,
        },
        {
          status: authResult.statusCode,
          headers: { 'X-Request-Id': requestId },
        }
      );
    }

    const userId = authResult.userId;
    correlationHash = hashCorrelationId(userId);

    // 2. Sliding Window Rate Limiting (30 req / 60 sec per user; process-local by default)
    const rateLimit = await metadataRateLimiter.check(userId);
    const rateLimitHeaders: Record<string, string> = {
      'X-Request-Id': requestId,
      'X-RateLimit-Limit': String(rateLimit.totalLimit),
      'X-RateLimit-Remaining': String(rateLimit.remaining),
      'X-RateLimit-Reset': String(Math.ceil((Date.now() + rateLimit.resetMs) / 1000)),
      'X-RateLimit-Scope': rateLimit.enforcementMode,
    };

    if (rateLimit.limited) {
      rateLimitHeaders['Retry-After'] = String(Math.ceil(rateLimit.resetMs / 1000));
      emitTelemetry({
        event: 'metadata.rate_limit.exceeded',
        level: 'warning',
        requestId,
        route,
        operation: 'rate_limit',
        errorCode: 'RATE_LIMIT_EXCEEDED',
        durationMs: Date.now() - startedAt,
        metadata: { statusCode: 429, correlationHash },
      });
      if (shouldCountRateLimit(userId)) {
        recordLookup({ outcome: 'limited', duration_ms: Date.now() - startedAt });
      }
      return NextResponse.json(
        {
          error: 'Too Many Requests',
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Rate limit exceeded. Please wait before extracting more links.',
        },
        {
          status: 429,
          headers: rateLimitHeaders,
        }
      );
    }

    // 3. Parse and Validate Request Body
    let bodyJson: unknown;
    try {
      bodyJson = await req.json();
    } catch {
      emitTelemetry({
        event: 'metadata.request.rejected',
        level: 'info',
        requestId,
        route,
        operation: 'parse_json',
        errorCode: 'INVALID_JSON',
        durationMs: Date.now() - startedAt,
        metadata: { statusCode: 400, correlationHash },
      });
      return NextResponse.json(
        {
          error: 'Bad Request',
          code: 'INVALID_JSON',
          message: 'Request body must be valid JSON.',
        },
        { status: 400, headers: rateLimitHeaders }
      );
    }

    const parseResult = ExtractRequestSchema.safeParse(bodyJson);
    if (!parseResult.success) {
      const firstError = parseResult.error.issues[0]?.message || 'Invalid request body.';
      emitTelemetry({
        event: 'metadata.request.rejected',
        level: 'info',
        requestId,
        route,
        operation: 'validate_body',
        errorCode: 'VALIDATION_ERROR',
        durationMs: Date.now() - startedAt,
        metadata: { statusCode: 400, correlationHash },
      });
      return NextResponse.json(
        {
          error: 'Bad Request',
          code: 'VALIDATION_ERROR',
          message: firstError,
          details: z.flattenError(parseResult.error),
        },
        { status: 400, headers: rateLimitHeaders }
      );
    }

    const { url, skipCache } = parseResult.data;

    emitTelemetry({
      event: 'metadata.extraction.started',
      level: 'info',
      requestId,
      route,
      operation: 'extract',
      metadata: { targetOrigin: url, correlationHash },
    });

    lookup = {
      provider: lookupProvider(url),
      fromCache: !skipCache && isCachedLookup(url),
      startedAt: Date.now(),
    };

    // 4. Extract Metadata with shared request signal and global deadline
    const metadata = await metadataExtractor.extract(url, {
      skipCache,
      userId,
      signal: req.signal,
    });

    emitTelemetry({
      event: 'metadata.extraction.succeeded',
      level: 'info',
      requestId,
      route,
      operation: 'extract',
      durationMs: Date.now() - startedAt,
      metadata: {
        provider: metadata.platform,
        targetOrigin: url,
        correlationHash,
      },
    });

    recordLookup({
      provider: lookup.provider,
      outcome: lookupOutcome(metadata),
      duration_ms: Date.now() - lookup.startedAt,
      from_cache: lookup.fromCache,
    });

    return NextResponse.json(
      {
        success: true,
        data: metadata,
      },
      {
        status: 200,
        headers: rateLimitHeaders,
      }
    );
  } catch (err: unknown) {
    const failure = lookup && failedLookup(err);
    if (lookup && failure) {
      recordLookup({
        provider: lookup.provider,
        outcome: failure.outcome,
        error_code: failure.errorCode,
        duration_ms: Date.now() - lookup.startedAt,
      });
    }

    // 5. Handle Known Sanitized Metadata, Network, Timeout, Cancel, and SSRF Errors
    if (err instanceof MetadataError) {
      const durationMs = Date.now() - startedAt;
      const event =
        err.code === 'TIMEOUT'
          ? 'metadata.deadline.exceeded'
          : err.code === 'PROVIDER_ERROR' ||
              err.code === 'NETWORK_ERROR' ||
              err.code === 'HTTP_ERROR' ||
              err.code === 'PARSING_ERROR'
            ? 'metadata.provider.unavailable'
            : 'metadata.request.rejected';

      emitTelemetry({
        event,
        level: err.code === 'CANCELLED' ? 'info' : 'warning',
        requestId,
        route,
        operation: 'extract',
        errorCode: err.code,
        durationMs,
        metadata: {
          statusCode: err.statusCode,
          errorName: err.name,
          correlationHash,
        },
      });

      return NextResponse.json(
        {
          error: err.name,
          code: err.code,
          message: err.message,
        },
        {
          status: err.statusCode,
          headers: { 'X-Request-Id': requestId },
        }
      );
    }

    // 6. Generic Internal Server Error (Never leak stack traces or internal network details)
    captureOperationalException(err, {
      event: 'metadata.server.unexpected_error',
      requestId,
      route,
      operation: 'extract',
      durationMs: Date.now() - startedAt,
      metadata: { statusCode: 500, correlationHash },
    });

    return NextResponse.json(
      {
        error: 'Internal Server Error',
        code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred while processing metadata.',
      },
      {
        status: 500,
        headers: { 'X-Request-Id': requestId },
      }
    );
  }
}
