/**
 * DevVault — Beta Eligibility & Admin Role Resolution
 *
 * Resolves beta tester eligibility and admin status strictly from server-side
 * verified identity (`supabase.auth.getUser()`) and the privileged `service_role`
 * client. Never falls back to cookie-only clients on Bearer requests, never
 * overwrites another user's `user_id`, and never activates revoked invitations.
 */

import { type SupabaseClient, type User } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import {
  type AdminGuardDependencies,
  authenticateRequestUser,
} from "@/lib/auth/admin-guard";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { type Database } from "@/lib/supabase/types";

export type BetaTesterStatus = "invited" | "active" | "revoked";

export interface BetaStatusPayload {
  isBetaTester: boolean;
  status: BetaTesterStatus | null;
  isAdmin: boolean;
}

export interface BetaStatusDependencies {
  adminSupabase: SupabaseClient<Database>;
  now?: () => string;
}

type BetaInvitationRecord = {
  id: string;
  user_id: string | null;
  status: BetaTesterStatus;
  normalized_email: string;
};

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
};

export function normalizeBetaEmail(email: string | null | undefined): string | null {
  if (!email || typeof email !== "string") return null;
  const normalized = email.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

function evaluateAuthoritativeRecord(
  record: BetaInvitationRecord | null,
  userId: string,
  emailVerified: boolean,
  isAdmin: boolean
): BetaStatusPayload {
  if (!record) {
    return { isBetaTester: false, status: null, isAdmin };
  }

  if (record.status === "revoked") {
    return { isBetaTester: false, status: "revoked", isAdmin };
  }

  if (record.user_id && record.user_id !== userId) {
    return { isBetaTester: false, status: null, isAdmin };
  }

  if (record.status === "active") {
    if (!record.user_id && !emailVerified) {
      return { isBetaTester: false, status: "invited", isAdmin };
    }
    return { isBetaTester: true, status: "active", isAdmin };
  }

  if (record.status === "invited") {
    return { isBetaTester: false, status: "invited", isAdmin };
  }

  return { isBetaTester: false, status: null, isAdmin };
}

export async function evaluateBetaStatus(
  user: User,
  deps: BetaStatusDependencies
): Promise<BetaStatusPayload> {
  const { adminSupabase } = deps;
  const nowIso = (deps.now ?? (() => new Date().toISOString()))();
  const normalizedEmail = normalizeBetaEmail(user.email);
  const emailVerified = Boolean(user.email_confirmed_at);

  // 1. Check admin role independently from public.user_roles (fail closed on DB errors)
  let isAdmin = false;
  try {
    const { data: roleRow, error: roleError } = await adminSupabase
      .from("user_roles")
      .select("role")
      .eq("user_id", user.id)
      .maybeSingle();

    if (roleError) {
      throw new Error("Failed to evaluate administrator role status.");
    }

    isAdmin = roleRow?.role === "admin";
  } catch {
    throw new Error("Failed to evaluate administrator role status.");
  }

  // 2. Look up invitation record by bound user_id first, then by normalized email
  let invitation: BetaInvitationRecord | null = null;

  const { data: byUserId, error: byUserErr } = await adminSupabase
    .from("beta_testers")
    .select("id, user_id, status, normalized_email")
    .eq("user_id", user.id)
    .maybeSingle();

  if (byUserErr) {
    throw new Error("Failed to evaluate beta tester status.");
  }

  if (byUserId) {
    invitation = byUserId;
  } else if (normalizedEmail) {
    const { data: byEmail, error: byEmailErr } = await adminSupabase
      .from("beta_testers")
      .select("id, user_id, status, normalized_email")
      .eq("normalized_email", normalizedEmail)
      .maybeSingle();

    if (byEmailErr) {
      throw new Error("Failed to evaluate beta tester status.");
    }

    if (byEmail) {
      invitation = byEmail;
    }
  }

  if (!invitation) {
    return { isBetaTester: false, status: null, isAdmin };
  }

  // 3. Revoked invitations and foreign-owned invitations are never activated
  if (invitation.status !== "invited" || !emailVerified) {
    return evaluateAuthoritativeRecord(invitation, user.id, emailVerified, isAdmin);
  }

  if (invitation.user_id && invitation.user_id !== user.id) {
    return { isBetaTester: false, status: null, isAdmin };
  }

  // 4. Conditional atomic activation: require status='invited' AND matching/null user_id
  let updateQuery = adminSupabase
    .from("beta_testers")
    .update({
      user_id: user.id,
      status: "active",
      activated_at: nowIso,
    })
    .eq("id", invitation.id)
    .eq("status", "invited");

  updateQuery =
    invitation.user_id === null
      ? updateQuery.is("user_id", null)
      : updateQuery.eq("user_id", user.id);

  const { data: activated, error: activateError } = await updateQuery
    .select("id, user_id, status, normalized_email")
    .maybeSingle();

  if (activateError) {
    throw new Error("Failed to activate beta invitation.");
  }

  if (activated) {
    return evaluateAuthoritativeRecord(activated, user.id, emailVerified, isAdmin);
  }

  // 5. Conditional UPDATE returned 0 rows (concurrent revoke or claim): re-query authoritatively
  const { data: refreshed, error: requeryError } = await adminSupabase
    .from("beta_testers")
    .select("id, user_id, status, normalized_email")
    .eq("id", invitation.id)
    .maybeSingle();

  if (requeryError || !refreshed) {
    throw new Error("Failed to confirm authoritative beta invitation state.");
  }

  return evaluateAuthoritativeRecord(refreshed, user.id, emailVerified, isAdmin);
}

/**
 * Shared HTTP handler for GET /api/beta/status. Supports dependency injection
 * for deterministic route-level verification while enforcing fail-closed behavior.
 */
export async function handleBetaStatusRequest(
  authorizationHeader: string | null,
  deps: AdminGuardDependencies & { now?: () => string } = {}
): Promise<NextResponse> {
  const authResult = await authenticateRequestUser(authorizationHeader, deps);

  if (!authResult.ok) {
    return NextResponse.json(
      {
        error:
          authResult.statusCode === 503 ? "Service Unavailable" : "Unauthorized",
        code: authResult.code,
        message: authResult.message,
      },
      {
        status: authResult.statusCode,
        headers: NO_STORE_HEADERS,
      }
    );
  }

  const getAdminClient = deps.getAdminSupabase ?? (() => createAdminSupabase());
  let adminSupabase: SupabaseClient<Database> | null = null;
  try {
    adminSupabase = getAdminClient();
  } catch {
    adminSupabase = null;
  }

  if (!adminSupabase) {
    return NextResponse.json(
      {
        error: "Service Unavailable",
        code: "BETA_STATUS_UNAVAILABLE",
        message: "Beta eligibility service is unavailable.",
      },
      {
        status: 503,
        headers: NO_STORE_HEADERS,
      }
    );
  }

  try {
    const payload = await evaluateBetaStatus(authResult.user, {
      adminSupabase,
      now: deps.now,
    });

    return NextResponse.json(payload, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  } catch {
    return NextResponse.json(
      {
        error: "Service Unavailable",
        code: "BETA_STATUS_UNAVAILABLE",
        message: "Unable to evaluate beta eligibility status.",
      },
      {
        status: 503,
        headers: NO_STORE_HEADERS,
      }
    );
  }
}
