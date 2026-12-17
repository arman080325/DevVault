/**
 * DevVault — Server-Side Administrator Authorization Guard
 *
 * Reusable guard for all `/api/admin/*` endpoints and server-side admin actions.
 * Always verifies the caller via `supabase.auth.getUser()`, then checks the
 * server-managed `public.user_roles` table. Never trusts client-supplied roles,
 * request body claims, user metadata, or `profiles.role_title`.
 */

import { type SupabaseClient, type User } from "@supabase/supabase-js";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { createServerSupabase } from "@/lib/supabase/server";
import { type Database } from "@/lib/supabase/types";

export interface AuthenticatedUserResult {
  ok: true;
  user: User;
  authMethod: "supabase-bearer" | "supabase-cookie";
}

export interface AuthFailureResult {
  ok: false;
  statusCode: 401 | 403 | 503;
  code:
    | "UNAUTHORIZED"
    | "FORBIDDEN"
    | "AUTH_NOT_CONFIGURED"
    | "ADMIN_AUTH_NOT_CONFIGURED"
    | "ADMIN_CHECK_FAILED";
  message: string;
}

export type AdminAuthResult =
  | {
      ok: true;
      user: User;
      role: "admin";
      adminSupabase: SupabaseClient<Database>;
    }
  | AuthFailureResult;

export interface AdminGuardDependencies {
  getServerSupabase?: () => Promise<SupabaseClient<Database> | null>;
  getAdminSupabase?: () => SupabaseClient<Database> | null;
}

function extractBearerToken(authorizationHeader: string | null): string | null {
  if (!authorizationHeader) return null;
  const trimmed = authorizationHeader.trim();
  if (!trimmed.toLowerCase().startsWith("bearer ")) {
    return null;
  }
  const token = trimmed.slice(7).trim();
  return token.length > 0 ? token : null;
}

/**
 * Verifies the authenticated Supabase user from either a Bearer JWT or SSR
 * session cookies. Fails closed when auth is unconfigured or invalid.
 */
export async function authenticateRequestUser(
  authorizationHeader: string | null,
  deps: Pick<AdminGuardDependencies, "getServerSupabase"> = {}
): Promise<AuthenticatedUserResult | AuthFailureResult> {
  const getServerClient = deps.getServerSupabase ?? createServerSupabase;
  const supabase = await getServerClient();

  if (!supabase) {
    return {
      ok: false,
      statusCode: 503,
      code: "AUTH_NOT_CONFIGURED",
      message: "Authentication service is not configured.",
    };
  }

  const bearerToken = extractBearerToken(authorizationHeader);

  try {
    const {
      data: { user },
      error,
    } = bearerToken
      ? await supabase.auth.getUser(bearerToken)
      : await supabase.auth.getUser();

    if (error || !user) {
      return {
        ok: false,
        statusCode: 401,
        code: "UNAUTHORIZED",
        message: "Authentication required.",
      };
    }

    return {
      ok: true,
      user,
      authMethod: bearerToken ? "supabase-bearer" : "supabase-cookie",
    };
  } catch {
    return {
      ok: false,
      statusCode: 401,
      code: "UNAUTHORIZED",
      message: "Authentication required.",
    };
  }
}

/**
 * Verifies that the caller is both authenticated AND holds an explicit `admin`
 * record in `public.user_roles`. Fails closed on any missing config or error.
 */
export async function requireAdmin(
  authorizationHeader: string | null,
  deps: AdminGuardDependencies = {}
): Promise<AdminAuthResult> {
  const authResult = await authenticateRequestUser(authorizationHeader, deps);
  if (!authResult.ok) {
    return authResult;
  }

  const getAdminClient = deps.getAdminSupabase ?? (() => createAdminSupabase());
  let adminSupabase: SupabaseClient<Database> | null = null;

  try {
    adminSupabase = getAdminClient();
  } catch {
    adminSupabase = null;
  }

  if (!adminSupabase) {
    return {
      ok: false,
      statusCode: 503,
      code: "ADMIN_AUTH_NOT_CONFIGURED",
      message: "Administrator authorization service is unavailable.",
    };
  }

  try {
    const { data, error } = await adminSupabase
      .from("user_roles")
      .select("user_id, role")
      .eq("user_id", authResult.user.id)
      .maybeSingle();

    if (error) {
      return {
        ok: false,
        statusCode: 503,
        code: "ADMIN_CHECK_FAILED",
        message: "Unable to verify administrator authorization.",
      };
    }

    if (!data || data.role !== "admin") {
      return {
        ok: false,
        statusCode: 403,
        code: "FORBIDDEN",
        message: "Administrator access required.",
      };
    }

    return {
      ok: true,
      user: authResult.user,
      role: "admin",
      adminSupabase,
    };
  } catch {
    return {
      ok: false,
      statusCode: 503,
      code: "ADMIN_CHECK_FAILED",
      message: "Unable to verify administrator authorization.",
    };
  }
}
