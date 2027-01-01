/**
 * DevVault — Account Deletion (server only)
 *
 * Removes files first, then the beta invitation, then the account itself. The
 * database deletes everything that belongs to the account in that last step, so
 * a failure on the way leaves an account that can still sign in and try again.
 */

import "server-only";
import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { DELETE_ACCOUNT_PHRASE, matchesPhrase } from "@/lib/account/confirmation";
import { hasFreshProviderSignIn } from "@/lib/account/fresh-sign-in";
import { type AdminGuardDependencies, authenticateRequestUser } from "@/lib/auth/admin-guard";
import { type RateLimiterBackend, SlidingWindowRateLimiter } from "@/lib/metadata/rate-limiter";
import { hashCorrelationId } from "@/lib/observability/redaction";
import { emitTelemetry } from "@/lib/observability/telemetry";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { createServerSupabase } from "@/lib/supabase/server";
import { type Database } from "@/lib/supabase/types";

const ROUTE = "/api/account/delete";
const PERSONAL_BUCKETS = ["avatars", "feedback-attachments"] as const;
const PAGE = 100;
const MAX_FILES = 5000;

const defaultRateLimiter = new SlidingWindowRateLimiter(5, 10 * 60 * 1000);

const DeleteAccountSchema = z
  .object({
    confirmation: z.string().max(60),
    understood: z.literal(true),
    password: z.string().min(1).max(200).optional(),
  })
  .strict();

export interface DeleteAccountDependencies extends AdminGuardDependencies {
  rateLimiter?: RateLimiterBackend;
  /** Resolves to the id of the account that the email and password open, or null. */
  checkPassword?: (email: string, password: string) => Promise<string | null>;
  now?: () => number;
}

function reply(status: number, code: string, message: string, headers: Record<string, string> = {}) {
  return NextResponse.json({ code, message }, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

/** Uses its own client, so the cookies of the person's session are never touched. */
async function checkPasswordWithSupabase(email: string, password: string): Promise<string | null> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error("AUTH_NOT_CONFIGURED");
  const client = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error) {
    if (error.code === "invalid_credentials" || error.status === 400) return null;
    throw error;
  }
  await client.auth.signOut({ scope: "local" }).catch(() => undefined);
  return data.user?.id ?? null;
}

async function readAccessToken(req: NextRequest, deps: DeleteAccountDependencies): Promise<string | null> {
  const header = req.headers.get("authorization")?.trim() ?? "";
  if (/^bearer\s+/i.test(header)) return header.replace(/^bearer\s+/i, "").trim() || null;
  const supabase = await (deps.getServerSupabase ?? createServerSupabase)();
  const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
  return data.session?.access_token ?? null;
}

async function listFiles(admin: SupabaseClient<Database>, bucket: string, folder: string): Promise<string[]> {
  const files: string[] = [];
  const folders = [folder];
  while (folders.length > 0) {
    const current = folders.pop() as string;
    for (let offset = 0; ; offset += PAGE) {
      const { data, error } = await admin.storage.from(bucket).list(current, { limit: PAGE, offset });
      if (error) throw error;
      for (const entry of data ?? []) {
        // Folders come back without an id
        (entry.id ? files : folders).push(`${current}/${entry.name}`);
      }
      if (files.length + folders.length > MAX_FILES) throw new Error("TOO_MANY_FILES");
      if (!data || data.length < PAGE) break;
    }
  }
  return files;
}

async function removePersonalFiles(admin: SupabaseClient<Database>, userId: string): Promise<void> {
  await Promise.all(
    PERSONAL_BUCKETS.map(async (bucket) => {
      const files = await listFiles(admin, bucket, userId);
      for (let i = 0; i < files.length; i += PAGE) {
        const { error } = await admin.storage.from(bucket).remove(files.slice(i, i + PAGE));
        if (error) throw error;
      }
    }),
  );
}

async function removeInvitation(admin: SupabaseClient<Database>, user: User): Promise<void> {
  const byAccount = await admin.from("beta_testers").delete().eq("user_id", user.id);
  if (byAccount.error) throw byAccount.error;
  const email = user.email?.trim().toLowerCase();
  if (!email) return;
  const byEmail = await admin.from("beta_testers").delete().eq("normalized_email", email);
  if (byEmail.error) throw byEmail.error;
}

/** Keeps DevVault from losing its only admin. */
async function isOnlyAdmin(admin: SupabaseClient<Database>, userId: string): Promise<boolean> {
  const { data, error } = await admin.from("user_roles").select("user_id").eq("role", "admin");
  if (error) throw error;
  const admins = (data ?? []).map((row) => row.user_id);
  return admins.includes(userId) && admins.length === 1;
}

export async function handleDeleteAccount(
  req: NextRequest,
  deps: DeleteAccountDependencies = {},
): Promise<NextResponse> {
  // Another website must never be able to start this
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") {
    return reply(403, "CROSS_SITE", "This can only be done from DevVault.");
  }
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
    return reply(415, "INVALID_CONTENT_TYPE", "This request can’t be read.");
  }

  const auth = await authenticateRequestUser(req.headers.get("authorization"), deps);
  if (!auth.ok) {
    return reply(auth.statusCode, auth.code, "Sign in again to delete your account.");
  }
  const { user } = auth;
  const correlationHash = hashCorrelationId(user.id);

  const limit = await (deps.rateLimiter ?? defaultRateLimiter).check(`account-delete:${user.id}`);
  if (limit.limited) {
    return reply(429, "RATE_LIMIT_EXCEEDED", "Too many tries. Please wait a few minutes.", {
      "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))),
    });
  }

  const parsed = DeleteAccountSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success || !matchesPhrase(parsed.data.confirmation, DELETE_ACCOUNT_PHRASE)) {
    return reply(400, "NOT_CONFIRMED", `Type “${DELETE_ACCOUNT_PHRASE}” and tick the box first.`);
  }

  const unavailable = () =>
    reply(503, "DELETE_UNAVAILABLE", "Your account couldn’t be deleted. You can still use it, so please try again.");

  // Prove it is really them, not someone at an unlocked computer
  try {
    if (parsed.data.password !== undefined) {
      const owner = user.email
        ? await (deps.checkPassword ?? checkPasswordWithSupabase)(user.email, parsed.data.password)
        : null;
      if (owner !== user.id) {
        return reply(403, "WRONG_PASSWORD", "That password isn’t right.");
      }
    } else if (!hasFreshProviderSignIn(await readAccessToken(req, deps), user.id, (deps.now ?? Date.now)())) {
      return reply(403, "REAUTH_REQUIRED", "Confirm it’s you first.");
    }
  } catch {
    return unavailable();
  }

  let step = "connect";
  try {
    const admin = (deps.getAdminSupabase ?? (() => createAdminSupabase()))();
    if (!admin) return unavailable();

    step = "admin_check";
    if (await isOnlyAdmin(admin, user.id)) {
      return reply(
        409,
        "ONLY_ADMIN",
        "You’re the only admin of DevVault. Make someone else an admin before you delete this account.",
      );
    }

    step = "files";
    await removePersonalFiles(admin, user.id);
    step = "invitation";
    await removeInvitation(admin, user);
    step = "account";
    const { error } = await admin.auth.admin.deleteUser(user.id);
    if (error && error.status !== 404) throw error;
  } catch {
    emitTelemetry({
      event: "account.delete.failed",
      level: "error",
      route: ROUTE,
      operation: step,
      errorCode: "ACCOUNT_DELETE_FAILED",
      metadata: { correlationHash },
    });
    return unavailable();
  }

  emitTelemetry({
    event: "account.delete.succeeded",
    level: "info",
    route: ROUTE,
    operation: "delete_account",
    metadata: { correlationHash },
  });
  return NextResponse.json({ deleted: true }, { status: 200, headers: { "Cache-Control": "no-store" } });
}
