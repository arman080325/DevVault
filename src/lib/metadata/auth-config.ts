/**
 * DevVault — Server-Only Metadata API Authentication & Runtime Guard
 *
 * Centralizes server-side authentication decisions for /api/metadata/extract.
 * Production and preview runtimes fail closed and never accept test-token bypasses.
 */

import crypto from 'crypto';

export const DEV_TEST_USER_ID = 'dev-test-user-0000-0000-000000000000';
const MIN_TEST_TOKEN_LENGTH = 16;

export interface SupabaseAuthLike {
  auth: {
    getUser: (token?: string) => Promise<{ data: { user: { id: string } | null } }>;
  };
}

export type MetadataAuthResult =
  | {
      ok: true;
      userId: string;
      authMethod: 'supabase-bearer' | 'supabase-cookie' | 'dev-test-token';
    }
  | {
      ok: false;
      statusCode: 401 | 503;
      code: 'UNAUTHORIZED' | 'AUTH_NOT_CONFIGURED';
      message: string;
    };

/**
 * Returns true for production or hosted preview runtimes where test-token bypasses
 * must strictly be forbidden.
 */
export function isProductionLikeRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  const nodeEnv = env.NODE_ENV?.trim().toLowerCase();
  const vercelEnv = env.VERCEL_ENV?.trim().toLowerCase();
  return (
    nodeEnv === 'production' ||
    vercelEnv === 'production' ||
    vercelEnv === 'preview'
  );
}

/**
 * Test-token authentication is ONLY allowed in local non-production runtimes
 * when BOTH `ALLOW_DEV_METADATA_TEST_AUTH === 'true'` and an explicit
 * `METADATA_TEST_AUTH_TOKEN` (>= 16 chars) are configured server-side.
 */
export function isDevTestAuthEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (isProductionLikeRuntime(env)) {
    return false;
  }
  if (env.ALLOW_DEV_METADATA_TEST_AUTH !== 'true') {
    return false;
  }
  const configuredToken = env.METADATA_TEST_AUTH_TOKEN?.trim() || '';
  return configuredToken.length >= MIN_TEST_TOKEN_LENGTH;
}

/**
 * Timing-safe verification of the explicit development test token.
 */
export function verifyDevTestToken(
  bearerToken: string | null,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  if (!bearerToken || !isDevTestAuthEnabled(env)) {
    return null;
  }
  const expected = env.METADATA_TEST_AUTH_TOKEN!.trim();
  const actualBuf = Buffer.from(bearerToken, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (actualBuf.length !== expectedBuf.length) {
    return null;
  }
  return crypto.timingSafeEqual(actualBuf, expectedBuf) ? DEV_TEST_USER_ID : null;
}

/**
 * Authenticates a metadata extraction request using server-side configuration.
 * Missing Supabase configuration fails closed (503 in production, 401 otherwise).
 */
export async function authenticateMetadataRequest(
  authorizationHeader: string | null,
  getSupabaseClient: () => Promise<SupabaseAuthLike | null>,
  env: NodeJS.ProcessEnv = process.env
): Promise<MetadataAuthResult> {
  const authHeader = authorizationHeader || '';
  const isBearer = authHeader.toLowerCase().startsWith('bearer ');
  const bearerToken = isBearer ? authHeader.substring(7).trim() : null;

  // 1. Explicit local dev/test credential check (never active in production/preview)
  const devUserId = verifyDevTestToken(bearerToken, env);
  if (devUserId) {
    return { ok: true, userId: devUserId, authMethod: 'dev-test-token' };
  }

  // 2. Standard Supabase server-side authentication
  const supabase = await getSupabaseClient();
  if (!supabase) {
    if (isProductionLikeRuntime(env)) {
      return {
        ok: false,
        statusCode: 503,
        code: 'AUTH_NOT_CONFIGURED',
        message: 'Authentication service is not configured.',
      };
    }
    return {
      ok: false,
      statusCode: 401,
      code: 'UNAUTHORIZED',
      message: 'Authentication required. Please log in or provide a valid session token.',
    };
  }

  try {
    const {
      data: { user },
    } = bearerToken
      ? await supabase.auth.getUser(bearerToken)
      : await supabase.auth.getUser();

    if (!user?.id) {
      return {
        ok: false,
        statusCode: 401,
        code: 'UNAUTHORIZED',
        message: 'Authentication required. Please log in or provide a valid session token.',
      };
    }

    return {
      ok: true,
      userId: user.id,
      authMethod: bearerToken ? 'supabase-bearer' : 'supabase-cookie',
    };
  } catch {
    return {
      ok: false,
      statusCode: 401,
      code: 'UNAUTHORIZED',
      message: 'Authentication failed. Please sign in again.',
    };
  }
}

