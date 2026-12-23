/**
 * DevVault — Server-Only Admin Health & Operations Handlers
 *
 * ENV KEY RULE: Never return secret values, lengths, or suffixes — only
 * 'set' | 'missing'.
 */

import "server-only";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  type AdminGuardDependencies,
  requireAdmin,
} from "@/lib/auth/admin-guard";
import { recordAuditLog } from "@/lib/admin/audit";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

const ENV_KEY_NAMES = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "NEXT_PUBLIC_SITE_URL",
  "NEXT_PUBLIC_APP_ENV",
  "SENTRY_DSN",
  "NEXT_PUBLIC_SENTRY_DSN",
  "RESEND_API_KEY",
] as const;

export async function handleAdminHealth(
  req: NextRequest,
  deps: AdminGuardDependencies = {}
) {
  const auth = await requireAdmin(req.headers.get("authorization"), deps);
  if (!auth.ok) {
    return NextResponse.json(
      { error: "Unauthorized", code: auth.code, message: auth.message },
      { status: auth.statusCode, headers: NO_STORE_HEADERS }
    );
  }

  let dbStatus: "ok" | "error" = "error";
  let storageStatus: "ok" | "error" = "error";
  let storageBucketPrivate: boolean | null = null;

  try {
    const { error } = await auth.adminSupabase
      .from("profiles")
      .select("id", { count: "exact", head: true });
    if (!error) dbStatus = "ok";
  } catch {
    dbStatus = "error";
  }

  try {
    const { data, error } = await auth.adminSupabase.storage.getBucket(
      "feedback-attachments"
    );
    if (!error && data) {
      storageStatus = "ok";
      storageBucketPrivate = data.public === false;
    }
  } catch {
    storageStatus = "error";
  }

  const envKeys = ENV_KEY_NAMES.map((name) => ({
    name,
    status: (process.env[name] || "").trim().length > 0 ? "set" : "missing",
  }));

  return NextResponse.json(
    {
      checkedAt: new Date().toISOString(),
      services: {
        database: dbStatus,
        storage: storageStatus,
        storageBucketPrivate,
        emailProvider: (process.env.RESEND_API_KEY || "").trim()
          ? "configured"
          : "not_configured",
      },
      deployment: {
        environment: process.env.VERCEL_ENV || process.env.NODE_ENV || "development",
        commitSha: process.env.VERCEL_GIT_COMMIT_SHA
          ? process.env.VERCEL_GIT_COMMIT_SHA.slice(0, 12)
          : null,
        nodeVersion: process.version,
      },
      envKeys,
    },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}

const FlagSchema = z
  .object({
    kind: z.literal("flag"),
    id: z.string().trim().min(1).max(64),
    enabled: z.boolean(),
    percent: z.number().int().min(0).max(100),
    audience: z.enum(["admins", "beta", "everyone"]),
  })
  .strict();

const AnnouncementSchema = z
  .object({
    kind: z.literal("announcement"),
    title: z.string().trim().min(1).max(60),
    body: z.string().trim().min(1).max(240),
    type: z.enum(["update", "issue"]),
    audience: z.enum(["beta", "everyone"]),
    state: z.enum(["draft", "live", "ended"]),
  })
  .strict();

const IncidentSchema = z
  .object({
    kind: z.literal("incident"),
    title: z.string().trim().min(1).max(160),
    impact: z.string().trim().min(1).max(400),
    severity: z.number().int().min(1).max(3),
  })
  .strict();

const IncidentPhaseSchema = z
  .object({
    kind: z.literal("incident_phase"),
    id: z.number().int().positive(),
    phase: z.enum(["detected", "contained", "fixed", "reviewed"]),
  })
  .strict();

const ReleaseCheckSchema = z
  .object({
    kind: z.literal("release_check"),
    id: z.string().trim().min(1).max(64),
    state: z.enum(["todo", "pass", "fail"]),
  })
  .strict();

const OperationMutationSchema = z.discriminatedUnion("kind", [
  FlagSchema,
  AnnouncementSchema,
  IncidentSchema,
  IncidentPhaseSchema,
  ReleaseCheckSchema,
]);

const PHASE_ORDER = ["detected", "contained", "fixed", "reviewed"] as const;

export async function handleAdminOperationsGet(
  req: NextRequest,
  deps: AdminGuardDependencies = {}
) {
  const auth = await requireAdmin(req.headers.get("authorization"), deps);
  if (!auth.ok) {
    return NextResponse.json(
      { error: "Unauthorized", code: auth.code, message: auth.message },
      { status: auth.statusCode, headers: NO_STORE_HEADERS }
    );
  }

  // Operations tables live in 20261223010000_create_admin_operations.sql.
  // Use untyped table handles cleanly so we fail gracefully if migration is pending.
  const db = auth.adminSupabase as unknown as {
    from: (table: string) => {
      select: (cols: string) => {
        order: (col: string, opts: { ascending: boolean }) => Promise<{
          data: unknown[] | null;
          error: { code?: string } | null;
        }>;
      };
    };
  };

  const [flags, announcements, incidents, releaseChecks] = await Promise.all([
    db.from("feature_flags").select("*").order("id", { ascending: true }),
    db.from("announcements").select("*").order("created_at", { ascending: false }),
    db.from("incidents").select("*").order("started_at", { ascending: false }),
    db.from("release_checks").select("*").order("id", { ascending: true }),
  ]);

  const migrationPending = Boolean(
    flags.error || announcements.error || incidents.error || releaseChecks.error
  );

  return NextResponse.json(
    {
      migrationPending,
      flags: flags.data || [],
      announcements: announcements.data || [],
      incidents: incidents.data || [],
      releaseChecks: releaseChecks.data || [],
    },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}

export async function handleAdminOperationsPost(
  req: NextRequest,
  deps: AdminGuardDependencies = {}
) {
  const auth = await requireAdmin(req.headers.get("authorization"), deps);
  if (!auth.ok) {
    return NextResponse.json(
      { error: "Unauthorized", code: auth.code, message: auth.message },
      { status: auth.statusCode, headers: NO_STORE_HEADERS }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Bad Request", code: "INVALID_JSON", message: "Invalid JSON body." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const parsed = OperationMutationSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Bad Request", code: "VALIDATION_ERROR", message: "Invalid operation payload." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const db = auth.adminSupabase as unknown as {
    from: (table: string) => {
      upsert: (row: Record<string, unknown>, opts?: { onConflict?: string }) => Promise<{ error: unknown }>;
      insert: (row: Record<string, unknown>) => Promise<{ error: unknown }>;
      select: (cols: string) => {
        eq: (col: string, val: unknown) => {
          maybeSingle: () => Promise<{ data: Record<string, unknown> | null; error: unknown }>;
        };
      };
      update: (row: Record<string, unknown>) => {
        eq: (col: string, val: unknown) => Promise<{ error: unknown }>;
      };
    };
  };

  const payload = parsed.data;
  if (payload.kind === "flag") {
    const { error } = await db.from("feature_flags").upsert(
      {
        id: payload.id,
        enabled: payload.enabled,
        percent: payload.percent,
        audience: payload.audience,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "id" }
    );
    if (error) {
      return NextResponse.json(
        { error: "Service Unavailable", code: "MIGRATION_PENDING", message: "Apply 20261223010000_create_admin_operations.sql first." },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }
    await recordAuditLog(auth.adminSupabase, {
      actor: auth.user,
      area: "system",
      action: `Updated feature flag ${payload.id}`,
      targetId: payload.id,
      metadata: { enabled: payload.enabled, percent: payload.percent, audience: payload.audience },
    });
    return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE_HEADERS });
  }

  if (payload.kind === "announcement") {
    const now = new Date().toISOString();
    const { error } = await db.from("announcements").insert({
      title: payload.title,
      body: payload.body,
      kind: payload.type,
      audience: payload.audience,
      state: payload.state,
      published_at: payload.state === "live" ? now : null,
      ended_at: payload.state === "ended" ? now : null,
    });
    if (error) {
      return NextResponse.json(
        { error: "Service Unavailable", code: "MIGRATION_PENDING", message: "Apply 20261223010000_create_admin_operations.sql first." },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }
    await recordAuditLog(auth.adminSupabase, {
      actor: auth.user,
      area: "system",
      action: `Created announcement (${payload.state})`,
      targetId: payload.title,
    });
    return NextResponse.json({ ok: true }, { status: 201, headers: NO_STORE_HEADERS });
  }

  if (payload.kind === "incident") {
    const { error } = await db.from("incidents").insert({
      title: payload.title,
      impact: payload.impact,
      severity: payload.severity,
      phase: "detected",
      lead_id: auth.user.id,
    });
    if (error) {
      return NextResponse.json(
        { error: "Service Unavailable", code: "MIGRATION_PENDING", message: "Apply 20261223010000_create_admin_operations.sql first." },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }
    await recordAuditLog(auth.adminSupabase, {
      actor: auth.user,
      area: "system",
      action: `Opened SEV-${payload.severity} incident`,
      targetId: payload.title,
    });
    return NextResponse.json({ ok: true }, { status: 201, headers: NO_STORE_HEADERS });
  }

  if (payload.kind === "incident_phase") {
    const { data: existing, error: findErr } = await db
      .from("incidents")
      .select("id, phase")
      .eq("id", payload.id)
      .maybeSingle();
    if (findErr || !existing) {
      return NextResponse.json(
        { error: "Not Found", code: "NOT_FOUND", message: "Incident not found." },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }
    const curIdx = PHASE_ORDER.indexOf(existing.phase as (typeof PHASE_ORDER)[number]);
    const nextIdx = PHASE_ORDER.indexOf(payload.phase);
    if (nextIdx !== curIdx + 1) {
      return NextResponse.json(
        {
          error: "Conflict",
          code: "INVALID_PHASE_TRANSITION",
          message: "Incidents move one phase at a time: detected → contained → fixed → reviewed.",
        },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }
    const { error } = await db
      .from("incidents")
      .update({
        phase: payload.phase,
        closed_at: payload.phase === "reviewed" ? new Date().toISOString() : null,
      })
      .eq("id", payload.id);
    if (error) {
      return NextResponse.json(
        { error: "Service Unavailable", code: "UPDATE_FAILED", message: "Unable to advance incident phase." },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }
    await recordAuditLog(auth.adminSupabase, {
      actor: auth.user,
      area: "system",
      action: `Moved incident #${payload.id} to ${payload.phase}`,
      targetId: String(payload.id),
    });
    return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE_HEADERS });
  }

  const { error } = await db.from("release_checks").upsert(
    {
      id: payload.id,
      state: payload.state,
      checked_by: auth.user.id,
      checked_at: new Date().toISOString(),
    },
    { onConflict: "id" }
  );
  if (error) {
    return NextResponse.json(
      { error: "Service Unavailable", code: "MIGRATION_PENDING", message: "Apply 20261223010000_create_admin_operations.sql first." },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }
  await recordAuditLog(auth.adminSupabase, {
    actor: auth.user,
    area: "system",
    action: `Updated release check ${payload.id} to ${payload.state}`,
    targetId: payload.id,
  });
  return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE_HEADERS });
}

