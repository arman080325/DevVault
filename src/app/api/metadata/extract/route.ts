/**
 * DevVault — Metadata Extraction API Route
 *
 * POST /api/metadata/extract
 *
 * Protected endpoint for authenticated metadata extraction with SSRF defense,
 * Zod validation, runtime-isolated rate limiting, global deadline propagation,
 * and sanitized error responses.
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  MetadataError,
  metadataExtractor,
  metadataRateLimiter,
} from '@/lib/metadata';
import { authenticateMetadataRequest } from '@/lib/metadata/auth-config';
import { createServerSupabase } from '@/lib/supabase/server';

export const runtime = 'nodejs';
export const maxDuration = 10;

const ExtractRequestSchema = z.object({
  url: z
    .string({
      required_error: 'URL is required.',
      invalid_type_error: 'URL must be a string.',
    })
    .url('The provided string is not a valid URL format.'),
  skipCache: z.boolean().optional().default(false),
});

export async function POST(req: NextRequest) {
  try {
    // 1. Authenticate Request (server-side decision; fails closed on missing config)
    const authResult = await authenticateMetadataRequest(
      req.headers.get('authorization'),
      () => createServerSupabase()
    );

    if (!authResult.ok) {
      return NextResponse.json(
        {
          error: authResult.statusCode === 503 ? 'Service Unavailable' : 'Unauthorized',
          code: authResult.code,
          message: authResult.message,
        },
        { status: authResult.statusCode }
      );
    }

    const userId = authResult.userId;

    // 2. Sliding Window Rate Limiting (30 req / 60 sec per user)
    const rateLimit = await metadataRateLimiter.check(userId);
    const rateLimitHeaders: Record<string, string> = {
      'X-RateLimit-Limit': String(rateLimit.totalLimit),
      'X-RateLimit-Remaining': String(rateLimit.remaining),
      'X-RateLimit-Reset': String(Math.ceil((Date.now() + rateLimit.resetMs) / 1000)),
      'X-RateLimit-Scope': rateLimit.enforcementMode,
    };

    if (rateLimit.limited) {
      rateLimitHeaders['Retry-After'] = String(Math.ceil(rateLimit.resetMs / 1000));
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
      const firstError = parseResult.error.errors[0]?.message || 'Invalid request body.';
      return NextResponse.json(
        {
          error: 'Bad Request',
          code: 'VALIDATION_ERROR',
          message: firstError,
          details: parseResult.error.flatten(),
        },
        { status: 400, headers: rateLimitHeaders }
      );
    }

    const { url, skipCache } = parseResult.data;

    // 4. Extract Metadata with shared request signal and global deadline
    const metadata = await metadataExtractor.extract(url, {
      skipCache,
      userId,
      signal: req.signal,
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
    // 5. Handle Known Sanitized Metadata, Network, Timeout, Cancel, and SSRF Errors
    if (err instanceof MetadataError) {
      return NextResponse.json(
        {
          error: err.name,
          code: err.code,
          message: err.message,
        },
        { status: err.statusCode }
      );
    }

    // 6. Generic Internal Server Error (Never leak stack traces or internal network details)
    console.error('[API /api/metadata/extract] Unhandled error:', err);
    return NextResponse.json(
      {
        error: 'Internal Server Error',
        code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred while processing metadata.',
      },
      { status: 500 }
    );
  }
}
