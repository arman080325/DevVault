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
  authenticateRequestUser,
  requireAdmin,
} from "@/lib/auth/admin-guard";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { type SupabaseClient } from "@supabase/supabase-js";
import { type AuditWriteResult, recordAuditLog } from "@/lib/admin/audit";
import { fetchAllPages, isMissingRelationError } from "@/lib/admin/queries";
import { getEmailConfig } from "@/lib/email/config";
import { getEmailOperationalMetrics } from "@/lib/email/resend-service";
import {
  getStage4Overview,
  PlanLimitInputSchema,
  previewTurnBackTime,
  savePlanLimits,
  TurnBackTimePreviewSchema,
} from "@/lib/admin/stage4";
import { type Database } from "@/lib/supabase/types";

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
  "RESEND_FROM_EMAIL",
  "ADMIN_NOTIFICATION_EMAILS",
  "RESEND_WEBHOOK_SECRET",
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
  let dbDurationMs = 0;
  let storageDurationMs = 0;

  const dbStart = Date.now();
  try {
    const { error } = await auth.adminSupabase
      .from("profiles")
      .select("id", { count: "exact", head: true });
    if (!error) dbStatus = "ok";
  } catch {
    dbStatus = "error";
  }
  dbDurationMs = Math.max(0, Date.now() - dbStart);

  const storageStart = Date.now();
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
  storageDurationMs = Math.max(0, Date.now() - storageStart);

  // Stage 3 persistent telemetry (distinguishes missing relation vs genuine DB error per panel)
  type TelemetryStatus = "ready" | "migration_pending" | "error";
  let emailEventsStatus: TelemetryStatus = "ready";
  let emailEventsTruncated = false;
  const emailCounts = { accepted: 0, delivered: 0, bounced: 0, complained: 0, failed: 0 };
  try {
    const sinceIso = new Date(Date.now() - 30 * 86400 * 1000).toISOString();
    const evResult = await fetchAllPages<{ event: string }>(async (from, to) => {
      const res = await auth.adminSupabase
        .from("email_events")
        .select("event")
        .gte("created_at", sinceIso)
        .order("created_at", { ascending: false })
        .range(from, to);
      if (res.error) {
        emailEventsStatus = isMissingRelationError(res.error)
          ? "migration_pending"
          : "error";
        throw res.error;
      }
      return res;
    });
    emailEventsTruncated = evResult.truncated;
    for (const row of evResult.items) {
      if (row.event in emailCounts) {
        emailCounts[row.event as keyof typeof emailCounts]++;
      }
    }
  } catch {
    if (emailEventsStatus === "ready") emailEventsStatus = "error";
  }

  let heartbeatsStatus: TelemetryStatus = "ready";
  let heartbeats: Array<{ service: string; ok: boolean; duration_ms: number; created_at: string }> = [];
  try {
    const { error: insErr } = await auth.adminSupabase.from("service_checks").insert([
      { service: "database", ok: dbStatus === "ok", duration_ms: dbDurationMs },
      { service: "storage", ok: storageStatus === "ok", duration_ms: storageDurationMs },
    ]);
    if (insErr) {
      heartbeatsStatus = isMissingRelationError(insErr) ? "migration_pending" : "error";
    } else {
      const { data: hbRows, error: hbErr } = await auth.adminSupabase
        .from("service_checks")
        .select("service, ok, duration_ms, created_at")
        .order("created_at", { ascending: false })
        .limit(40);
      if (hbErr) {
        heartbeatsStatus = isMissingRelationError(hbErr) ? "migration_pending" : "error";
      } else {
        heartbeats = hbRows || [];
      }
    }
  } catch {
    heartbeatsStatus = "error";
  }

  let vitalsStatus: TelemetryStatus = "ready";
  let vitalsTruncated = false;
  const vitalsSummary: Array<{
    route: string;
    device: "phone" | "desktop";
    metric: string;
    p75: number;
    samples: number;
  }> = [];
  try {
    const sinceIso = new Date(Date.now() - 30 * 86400 * 1000).toISOString();
    const vResult = await fetchAllPages<{
      route: string;
      device: string;
      metric: string;
      value: number;
    }>(async (from, to) => {
      const res = await auth.adminSupabase
        .from("page_vitals")
        .select("route, device, metric, value")
        .gte("created_at", sinceIso)
        .order("created_at", { ascending: false })
        .range(from, to);
      if (res.error) {
        vitalsStatus = isMissingRelationError(res.error)
          ? "migration_pending"
          : "error";
        throw res.error;
      }
      return res;
    });
    vitalsTruncated = vResult.truncated;
    const grouped = new Map<string, number[]>();
    for (const r of vResult.items) {
      const key = `${r.route}|${r.device}|${r.metric}`;
      const arr = grouped.get(key) || [];
      arr.push(r.value);
      grouped.set(key, arr);
    }
    for (const [key, vals] of grouped.entries()) {
      const [route, device, metric] = key.split("|");
      vals.sort((a, b) => a - b);
      const p75Idx = Math.min(vals.length - 1, Math.floor(vals.length * 0.75));
      vitalsSummary.push({
        route,
        device: device === "phone" ? "phone" : "desktop",
        metric,
        p75: Number(vals[p75Idx].toFixed(2)),
        samples: vals.length,
      });
    }
  } catch {
    if (vitalsStatus === "ready") vitalsStatus = "error";
  }

  const envKeys = ENV_KEY_NAMES.map((name) => ({
    name,
    status: (process.env[name] || "").trim().length > 0 ? "set" : "missing",
  }));

  const emailConfig = getEmailConfig();
  const stage4 = await getStage4Overview(auth.adminSupabase);

  return NextResponse.json(
    {
      checkedAt: new Date().toISOString(),
      services: {
        database: dbStatus,
        storage: storageStatus,
        storageBucketPrivate,
        emailProvider: emailConfig.configured
          ? "configured"
          : "not_configured",
        email: {
          configured: emailConfig.configured,
          fromDomain: emailConfig.fromDomain,
          metrics: getEmailOperationalMetrics(),
        },
      },
      deployment: {
        environment: process.env.VERCEL_ENV || process.env.NODE_ENV || "development",
        commitSha: process.env.VERCEL_GIT_COMMIT_SHA
          ? process.env.VERCEL_GIT_COMMIT_SHA.slice(0, 12)
          : null,
        nodeVersion: process.version,
      },
      envKeys,
      stage3: {
        emailEvents: { status: emailEventsStatus, truncated: emailEventsTruncated, counts: emailCounts },
        heartbeats: { status: heartbeatsStatus, recent: heartbeats },
        pageVitals: { status: vitalsStatus, truncated: vitalsTruncated, summary: vitalsSummary },
      },
      stage4,
    },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}

const FLAG_KEY_REGEX = /^[a-z0-9][a-z0-9._-]{0,63}$/;

const FlagSchema = z
  .object({
    kind: z.literal("flag"),
    id: z.string().trim().min(1).max(64).regex(FLAG_KEY_REGEX),
    enabled: z.boolean(),
    percent: z.number().int().min(0).max(100),
    audience: z.enum(["admins", "beta", "everyone"]),
  })
  .strict();

const FlagDeleteSchema = z
  .object({
    kind: z.literal("flag_delete"),
    id: z.string().trim().min(1).max(64).regex(FLAG_KEY_REGEX),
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

const AnnouncementEditSchema = z
  .object({
    kind: z.literal("announcement_edit"),
    id: z.string().uuid(),
    title: z.string().trim().min(1).max(60),
    body: z.string().trim().min(1).max(240),
    type: z.enum(["update", "issue"]),
    audience: z.enum(["beta", "everyone"]),
  })
  .strict();

const AnnouncementStateSchema = z
  .object({
    kind: z.literal("announcement_state"),
    id: z.string().uuid(),
    state: z.enum(["live", "ended"]),
  })
  .strict();

const AnnouncementDeleteSchema = z
  .object({
    kind: z.literal("announcement_delete"),
    id: z.string().uuid(),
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

const IncidentUpdateSchema = z
  .object({
    kind: z.literal("incident_update"),
    incidentId: z.number().int().positive(),
    body: z.string().trim().min(1).max(1000),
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
  FlagDeleteSchema,
  AnnouncementSchema,
  AnnouncementEditSchema,
  AnnouncementStateSchema,
  AnnouncementDeleteSchema,
  IncidentSchema,
  IncidentPhaseSchema,
  IncidentUpdateSchema,
  ReleaseCheckSchema,
  PlanLimitInputSchema,
  TurnBackTimePreviewSchema,
]);

export const REQUIRED_RELEASE_CHECKS = [
  { id: "SMK-01", label: "Auth & session persistence verified" },
  { id: "SMK-02", label: "Vault CRUD & metadata extraction verified" },
  { id: "SMK-03", label: "Cross-account RLS isolation verified" },
  { id: "SMK-04", label: "Beta feedback & private attachment upload verified" },
  { id: "SMK-05", label: "Admin guard & append-only audit verified" },
  { id: "MIG-01", label: "Production Supabase migrations applied" },
  { id: "ENV-01", label: "Production environment variables verified" },
] as const;

export interface ReleaseCheckRecord {
  id: string;
  state: string;
  checked_by?: string | null;
  checked_at?: string | null;
}

export interface ReleaseReadinessSummary {
  ready: boolean;
  totalRequired: number;
  passedRequired: number;
  failedCount: number;
  pendingRequiredIds: string[];
}

export function computeReleaseReadiness(
  checks: ReleaseCheckRecord[]
): ReleaseReadinessSummary {
  const byId = new Map(checks.map((c) => [c.id, c.state]));
  let passedRequired = 0;
  const pendingRequiredIds: string[] = [];

  for (const req of REQUIRED_RELEASE_CHECKS) {
    const state = byId.get(req.id) ?? "todo";
    if (state === "pass") {
      passedRequired++;
    } else {
      pendingRequiredIds.push(req.id);
    }
  }

  const failedCount = checks.filter((c) => c.state === "fail").length;
  const ready =
    passedRequired === REQUIRED_RELEASE_CHECKS.length && failedCount === 0;

  return {
    ready,
    totalRequired: REQUIRED_RELEASE_CHECKS.length,
    passedRequired,
    failedCount,
    pendingRequiredIds,
  };
}

export interface FeatureFlagRecord {
  id: string;
  enabled: boolean;
  percent: number;
  audience: "admins" | "beta" | "everyone";
}

export interface EvaluationContext {
  userId: string | null;
  isAdmin: boolean;
  isBetaTester: boolean;
}

function deterministicBucket(flagId: string, userId: string): number {
  let hash = 2166136261;
  const input = `${flagId}:${userId}`;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 100;
}

export function evaluateFeatureFlag(
  flag: FeatureFlagRecord,
  context: EvaluationContext
): boolean {
  if (!flag.enabled) return false;
  if (flag.audience === "admins" && !context.isAdmin) return false;
  if (flag.audience === "beta" && !context.isAdmin && !context.isBetaTester) {
    return false;
  }
  if (flag.percent <= 0) return false;
  if (flag.percent >= 100) return true;
  if (!context.userId) return false;
  return deterministicBucket(flag.id, context.userId) < flag.percent;
}

export async function getEvaluatedFeatureFlags(
  adminSupabase: SupabaseClient<Database>,
  context: EvaluationContext
): Promise<Record<string, boolean>> {
  try {
    const db = adminSupabase as unknown as OpsDbHandle;
    const { data, error } = await db
      .from("feature_flags")
      .select("id, enabled, percent, audience")
      .order("id", { ascending: true });
    if (error || !data) return {};
    const out: Record<string, boolean> = {};
    for (const row of data as FeatureFlagRecord[]) {
      if (row && typeof row.id === "string") {
        out[row.id] = evaluateFeatureFlag(row, context);
      }
    }
    return out;
  } catch {
    return {};
  }
}

export interface ActiveAnnouncement {
  id: string;
  title: string;
  body: string;
  kind: "update" | "issue";
  audience: "beta" | "everyone";
  published_at: string | null;
}

export async function getActiveAnnouncements(
  adminSupabase: SupabaseClient<Database>,
  context: { isAdmin: boolean; isBetaTester: boolean }
): Promise<ActiveAnnouncement[]> {
  try {
    const db = adminSupabase as unknown as OpsDbHandle;
    const { data, error } = await db
      .from("announcements")
      .select("id, title, body, kind, audience, state, published_at")
      .order("created_at", { ascending: false });
    if (error || !data) return [];
    const canSeeBeta = context.isAdmin || context.isBetaTester;
    return (data as Array<ActiveAnnouncement & { state?: string }>)
      .filter((row) => {
        if (row.state !== "live") return false;
        if (row.audience === "beta" && !canSeeBeta) return false;
        return row.audience === "everyone" || row.audience === "beta";
      })
      .map((row) => ({
        id: row.id,
        title: row.title,
        body: row.body,
        kind: row.kind,
        audience: row.audience,
        published_at: row.published_at ?? null,
      }));
  } catch {
    return [];
  }
}

function opsAuditErrorResponse(auditRes: AuditWriteResult): NextResponse | null {
  if (auditRes.ok) return null;
  return NextResponse.json(
    {
      error: "Service Unavailable",
      code: "AUDIT_PERSISTENCE_FAILED",
      message: "Unable to record mandatory administrative audit entry.",
    },
    { status: 503, headers: NO_STORE_HEADERS }
  );
}

const PHASE_ORDER = ["detected", "contained", "fixed", "reviewed"] as const;

type DbError = { code?: string; message?: string } | null;

interface OpsDbHandle {
  from: (table: string) => {
    select: (cols: string) => {
      order: (col: string, opts: { ascending: boolean }) => Promise<{
        data: unknown[] | null;
        error: DbError;
      }>;
      eq: (col: string, val: unknown) => {
        maybeSingle: () => Promise<{ data: Record<string, unknown> | null; error: DbError }>;
      };
    };
    upsert: (row: Record<string, unknown>, opts?: { onConflict?: string }) => Promise<{ error: DbError }>;
    insert: (row: Record<string, unknown>) => Promise<{ error: DbError }>;
    update: (row: Record<string, unknown>) => {
      eq: (col: string, val: unknown) => {
        eq: (col2: string, val2: unknown) => {
          select: (cols: string) => {
            maybeSingle: () => Promise<{ data: Record<string, unknown> | null; error: DbError }>;
          };
        };
      };
    };
    delete: () => {
      eq: (col: string, val: unknown) => {
        select: (cols: string) => {
          maybeSingle: () => Promise<{ data: Record<string, unknown> | null; error: DbError }>;
        };
        eq: (col2: string, val2: unknown) => {
          select: (cols: string) => {
            maybeSingle: () => Promise<{ data: Record<string, unknown> | null; error: DbError }>;
          };
        };
      };
    };
  };
}

function opsErrorResponse(error: DbError, fallbackMessage: string) {
  if (isMissingRelationError(error)) {
    return NextResponse.json(
      {
        error: "Service Unavailable",
        code: "MIGRATION_PENDING",
        message: "Apply 20261223010000_create_admin_operations.sql first.",
      },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }
  return NextResponse.json(
    {
      error: "Service Unavailable",
      code: "OPERATION_FAILED",
      message: fallbackMessage,
    },
    { status: 503, headers: NO_STORE_HEADERS }
  );
}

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

  const db = auth.adminSupabase as unknown as OpsDbHandle;

  const [flags, announcements, incidents, incidentUpdates, releaseChecks] =
    await Promise.all([
      db.from("feature_flags").select("*").order("id", { ascending: true }),
      db.from("announcements").select("*").order("created_at", { ascending: false }),
      db.from("incidents").select("*").order("started_at", { ascending: false }),
      db.from("incident_updates").select("*").order("created_at", { ascending: true }),
      db.from("release_checks").select("*").order("id", { ascending: true }),
    ]);

  const errors = [
    flags.error,
    announcements.error,
    incidents.error,
    incidentUpdates.error,
    releaseChecks.error,
  ].filter(Boolean);

  if (errors.length > 0) {
    if (errors.every((err) => isMissingRelationError(err))) {
      return NextResponse.json(
        {
          migrationPending: true,
          flags: [],
          announcements: [],
          incidents: [],
          incidentUpdates: [],
          releaseChecks: [],
          requiredReleaseChecks: REQUIRED_RELEASE_CHECKS,
          releaseReadiness: computeReleaseReadiness([]),
        },
        { status: 200, headers: NO_STORE_HEADERS }
      );
    }
    return NextResponse.json(
      {
        error: "Service Unavailable",
        code: "OPERATION_FAILED",
        message: "Unable to load operations data.",
      },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }

  const checks = (releaseChecks.data || []) as ReleaseCheckRecord[];

  return NextResponse.json(
    {
      migrationPending: false,
      flags: flags.data || [],
      announcements: announcements.data || [],
      incidents: incidents.data || [],
      incidentUpdates: incidentUpdates.data || [],
      releaseChecks: checks,
      requiredReleaseChecks: REQUIRED_RELEASE_CHECKS,
      releaseReadiness: computeReleaseReadiness(checks),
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

  const db = auth.adminSupabase as unknown as OpsDbHandle;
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
    if (error) return opsErrorResponse(error, "Unable to save feature flag.");
    const auditRes = await recordAuditLog(auth.adminSupabase, {
      actor: auth.user,
      area: "system",
      action: `Updated feature flag ${payload.id}`,
      targetId: payload.id,
      metadata: { enabled: payload.enabled, percent: payload.percent, audience: payload.audience },
    });
    const auditErr = opsAuditErrorResponse(auditRes);
    if (auditErr) return auditErr;
    return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE_HEADERS });
  }

  if (payload.kind === "flag_delete") {
    const { data: deleted, error } = await db
      .from("feature_flags")
      .delete()
      .eq("id", payload.id)
      .select("id")
      .maybeSingle();
    if (error) return opsErrorResponse(error, "Unable to delete feature flag.");
    if (!deleted) {
      return NextResponse.json(
        { error: "Not Found", code: "NOT_FOUND", message: "Feature flag not found." },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }
    const auditRes = await recordAuditLog(auth.adminSupabase, {
      actor: auth.user,
      area: "system",
      action: `Deleted feature flag ${payload.id}`,
      targetId: payload.id,
    });
    const auditErr = opsAuditErrorResponse(auditRes);
    if (auditErr) return auditErr;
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
    if (error) return opsErrorResponse(error, "Unable to create announcement.");
    const auditRes = await recordAuditLog(auth.adminSupabase, {
      actor: auth.user,
      area: "system",
      action: `Created announcement (${payload.state})`,
      targetId: payload.title,
      metadata: { type: payload.type, audience: payload.audience, state: payload.state },
    });
    const auditErr = opsAuditErrorResponse(auditRes);
    if (auditErr) return auditErr;
    return NextResponse.json({ ok: true }, { status: 201, headers: NO_STORE_HEADERS });
  }

  if (payload.kind === "announcement_edit") {
    const { data: existing, error: findErr } = await db
      .from("announcements")
      .select("id, state")
      .eq("id", payload.id)
      .maybeSingle();
    if (findErr) return opsErrorResponse(findErr, "Unable to load announcement.");
    if (!existing) {
      return NextResponse.json(
        { error: "Not Found", code: "NOT_FOUND", message: "Announcement not found." },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }
    if (existing.state !== "draft") {
      return NextResponse.json(
        {
          error: "Conflict",
          code: "ANNOUNCEMENT_NOT_DRAFT",
          message: "Only draft announcements can be edited.",
        },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }
    const { data: updated, error: updateErr } = await db
      .from("announcements")
      .update({
        title: payload.title,
        body: payload.body,
        kind: payload.type,
        audience: payload.audience,
      })
      .eq("id", payload.id)
      .eq("state", "draft")
      .select("id")
      .maybeSingle();
    if (updateErr) return opsErrorResponse(updateErr, "Unable to edit draft announcement.");
    if (!updated) {
      return NextResponse.json(
        {
          error: "Conflict",
          code: "CONCURRENT_MODIFICATION",
          message: "Announcement state changed concurrently.",
        },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }
    const auditRes = await recordAuditLog(auth.adminSupabase, {
      actor: auth.user,
      area: "system",
      action: "Edited draft announcement",
      targetId: payload.id,
      metadata: { type: payload.type, audience: payload.audience },
    });
    const auditErr = opsAuditErrorResponse(auditRes);
    if (auditErr) return auditErr;
    return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE_HEADERS });
  }

  if (payload.kind === "announcement_state") {
    const { data: existing, error: findErr } = await db
      .from("announcements")
      .select("id, state, title, published_at")
      .eq("id", payload.id)
      .maybeSingle();
    if (findErr) return opsErrorResponse(findErr, "Unable to load announcement.");
    if (!existing) {
      return NextResponse.json(
        { error: "Not Found", code: "NOT_FOUND", message: "Announcement not found." },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    const currentState = existing.state as string;
    const allowed =
      (currentState === "draft" && (payload.state === "live" || payload.state === "ended")) ||
      (currentState === "live" && payload.state === "ended");
    if (!allowed) {
      return NextResponse.json(
        {
          error: "Conflict",
          code: "INVALID_ANNOUNCEMENT_TRANSITION",
          message: `Cannot transition announcement from ${currentState} to ${payload.state}.`,
        },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }

    const now = new Date().toISOString();
    const patch: Record<string, unknown> = { state: payload.state };
    if (payload.state === "live") {
      patch.published_at = existing.published_at || now;
    } else if (payload.state === "ended") {
      patch.ended_at = now;
    }

    const { data: updated, error: updateErr } = await db
      .from("announcements")
      .update(patch)
      .eq("id", payload.id)
      .eq("state", currentState)
      .select("id")
      .maybeSingle();
    if (updateErr) return opsErrorResponse(updateErr, "Unable to update announcement state.");
    if (!updated) {
      return NextResponse.json(
        {
          error: "Conflict",
          code: "CONCURRENT_MODIFICATION",
          message: "Announcement state changed concurrently; reload and retry.",
        },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }

    const auditRes = await recordAuditLog(auth.adminSupabase, {
      actor: auth.user,
      area: "system",
      action: `Transitioned announcement to ${payload.state}`,
      targetId: payload.id,
      metadata: { from: currentState, to: payload.state },
    });
    const auditErr = opsAuditErrorResponse(auditRes);
    if (auditErr) return auditErr;
    return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE_HEADERS });
  }

  if (payload.kind === "announcement_delete") {
    const { data: existing, error: findErr } = await db
      .from("announcements")
      .select("id, state")
      .eq("id", payload.id)
      .maybeSingle();
    if (findErr) return opsErrorResponse(findErr, "Unable to load announcement.");
    if (!existing) {
      return NextResponse.json(
        { error: "Not Found", code: "NOT_FOUND", message: "Announcement not found." },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }
    if (existing.state !== "draft") {
      return NextResponse.json(
        {
          error: "Conflict",
          code: "ANNOUNCEMENT_NOT_DRAFT",
          message: "Only draft announcements can be deleted; end live announcements instead.",
        },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }
    const { data: deleted, error: delErr } = await db
      .from("announcements")
      .delete()
      .eq("id", payload.id)
      .eq("state", "draft")
      .select("id")
      .maybeSingle();
    if (delErr) return opsErrorResponse(delErr, "Unable to delete announcement.");
    if (!deleted) {
      return NextResponse.json(
        {
          error: "Conflict",
          code: "CONCURRENT_MODIFICATION",
          message: "Announcement state changed concurrently.",
        },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }
    const auditRes = await recordAuditLog(auth.adminSupabase, {
      actor: auth.user,
      area: "system",
      action: "Deleted draft announcement",
      targetId: payload.id,
    });
    const auditErr = opsAuditErrorResponse(auditRes);
    if (auditErr) return auditErr;
    return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE_HEADERS });
  }

  if (payload.kind === "incident") {
    const { error } = await db.from("incidents").insert({
      title: payload.title,
      impact: payload.impact,
      severity: payload.severity,
      phase: "detected",
      lead_id: auth.user.id,
    });
    if (error) return opsErrorResponse(error, "Unable to open incident.");
    const auditRes = await recordAuditLog(auth.adminSupabase, {
      actor: auth.user,
      area: "system",
      action: `Opened SEV-${payload.severity} incident`,
      targetId: payload.title,
    });
    const auditErr = opsAuditErrorResponse(auditRes);
    if (auditErr) return auditErr;
    return NextResponse.json({ ok: true }, { status: 201, headers: NO_STORE_HEADERS });
  }

  if (payload.kind === "incident_phase") {
    const { data: existing, error: findErr } = await db
      .from("incidents")
      .select("id, phase")
      .eq("id", payload.id)
      .maybeSingle();
    if (findErr) return opsErrorResponse(findErr, "Unable to load incident.");
    if (!existing) {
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
    const { data: updated, error } = await db
      .from("incidents")
      .update({
        phase: payload.phase,
        closed_at: payload.phase === "reviewed" ? new Date().toISOString() : null,
      })
      .eq("id", payload.id)
      .eq("phase", existing.phase)
      .select("id")
      .maybeSingle();
    if (error) return opsErrorResponse(error, "Unable to advance incident phase.");
    if (!updated) {
      return NextResponse.json(
        {
          error: "Conflict",
          code: "CONCURRENT_MODIFICATION",
          message: "Incident phase changed concurrently; reload and retry.",
        },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }
    const auditRes = await recordAuditLog(auth.adminSupabase, {
      actor: auth.user,
      area: "system",
      action: `Moved incident #${payload.id} to ${payload.phase}`,
      targetId: String(payload.id),
    });
    const auditErr = opsAuditErrorResponse(auditRes);
    if (auditErr) return auditErr;
    return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE_HEADERS });
  }

  if (payload.kind === "incident_update") {
    const { data: existing, error: findErr } = await db
      .from("incidents")
      .select("id")
      .eq("id", payload.incidentId)
      .maybeSingle();
    if (findErr) return opsErrorResponse(findErr, "Unable to load incident.");
    if (!existing) {
      return NextResponse.json(
        { error: "Not Found", code: "NOT_FOUND", message: "Incident not found." },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }
    const { error } = await db.from("incident_updates").insert({
      incident_id: payload.incidentId,
      author_id: auth.user.id,
      body: payload.body,
    });
    if (error) return opsErrorResponse(error, "Unable to post incident update.");
    const auditRes = await recordAuditLog(auth.adminSupabase, {
      actor: auth.user,
      area: "system",
      action: `Posted update on incident #${payload.incidentId}`,
      targetId: String(payload.incidentId),
    });
    const auditErr = opsAuditErrorResponse(auditRes);
    if (auditErr) return auditErr;
    return NextResponse.json({ ok: true }, { status: 201, headers: NO_STORE_HEADERS });
  }

  if (payload.kind === "plan_limits") {
    const res = await savePlanLimits(auth.adminSupabase, auth.user, payload);
    if (!res.ok) {
      return NextResponse.json(
        { error: res.status === 409 ? "Conflict" : "Bad Request", code: res.code, message: res.message },
        { status: res.status, headers: NO_STORE_HEADERS }
      );
    }
    const auditErr = opsAuditErrorResponse(res.audit);
    if (auditErr) return auditErr;
    return NextResponse.json({ ok: true, updatedAt: res.updatedAt }, { status: 200, headers: NO_STORE_HEADERS });
  }

  if (payload.kind === "turn_back_time_preview") {
    const res = await previewTurnBackTime(auth.adminSupabase, auth.user, payload.recoveryPoint);
    if (!res.ok) {
      return NextResponse.json(
        { error: "Bad Request", code: res.code, message: res.message },
        { status: res.status, headers: NO_STORE_HEADERS }
      );
    }
    const auditErr = opsAuditErrorResponse(res.audit);
    if (auditErr) return auditErr;
    return NextResponse.json({ ok: true, preview: res.preview }, { status: 200, headers: NO_STORE_HEADERS });
  }

  const now = new Date().toISOString();
  const { error } = await db.from("release_checks").upsert(
    {
      id: payload.id,
      state: payload.state,
      checked_by: payload.state === "todo" ? null : auth.user.id,
      checked_at: payload.state === "todo" ? null : now,
    },
    { onConflict: "id" }
  );
  if (error) return opsErrorResponse(error, "Unable to save release check.");
  const auditRes = await recordAuditLog(auth.adminSupabase, {
    actor: auth.user,
    area: "system",
    action: `Updated release check ${payload.id} to ${payload.state}`,
    targetId: payload.id,
  });
  const auditErr = opsAuditErrorResponse(auditRes);
  if (auditErr) return auditErr;
  return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE_HEADERS });
}

export async function handleOperationsRuntimeConfig(
  req: NextRequest,
  deps: AdminGuardDependencies = {}
) {
  const authResult = await authenticateRequestUser(
    req.headers.get("authorization"),
    deps
  );

  const getAdminClient = deps.getAdminSupabase ?? (() => createAdminSupabase());
  let adminSupabase: SupabaseClient<Database> | null = null;
  try {
    adminSupabase = getAdminClient();
  } catch {
    adminSupabase = null;
  }

  if (!adminSupabase) {
    return NextResponse.json(
      { flags: {}, announcements: [] },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  }

  let userId: string | null = null;
  let isAdmin = false;
  let isBetaTester = false;

  if (authResult.ok) {
    userId = authResult.user.id;
    const { data: roleRow } = await adminSupabase
      .from("user_roles")
      .select("role")
      .eq("user_id", userId)
      .maybeSingle();
    isAdmin = roleRow?.role === "admin";

    const { data: testerRow } = await adminSupabase
      .from("beta_testers")
      .select("status")
      .eq("user_id", userId)
      .maybeSingle();
    isBetaTester = testerRow?.status === "active";
  }

  const [flags, announcements] = await Promise.all([
    getEvaluatedFeatureFlags(adminSupabase, { userId, isAdmin, isBetaTester }),
    getActiveAnnouncements(adminSupabase, { isAdmin, isBetaTester }),
  ]);

  return NextResponse.json(
    { flags, announcements },
    { status: 200, headers: NO_STORE_HEADERS }
  );
}
