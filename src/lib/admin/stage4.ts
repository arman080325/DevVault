import "server-only";
import { z } from "zod";
import { type SupabaseClient, type User } from "@supabase/supabase-js";
import { type Database } from "@/lib/supabase/types";
import { type AuditWriteResult, recordAuditLog } from "@/lib/admin/audit";
import { isMissingRelationError } from "@/lib/admin/queries";

export interface PlanLimitItem {
  id: string;
  name: string;
  by: string;
  used: number;
  max: number | null;
  unit: string;
  projected: number | null;
}

export interface BackupRecord {
  id: string;
  timestamp: string;
  status: "verified" | "failed" | "pending";
  restoreReady: boolean;
  label: string;
}

export interface Stage4OverviewData {
  limitsConfigured: boolean;
  limitsUpdatedAt: string | null;
  limits: PlanLimitItem[];
  backups: {
    configured: boolean;
    records: BackupRecord[];
    lastVerifiedAt: string | null;
    restoreSupported: boolean;
    note: string;
  };
}

export const PlanLimitInputSchema = z.object({
  kind: z.literal("plan_limits"),
  updatedAt: z.string().datetime().nullable().optional(),
  quotas: z
    .array(
      z.object({
        id: z.enum(["users", "resources", "emails_30d", "storage_mb", "audit_rows"]),
        max: z.number().finite().positive().max(1_000_000_000),
      })
    )
    .min(1)
    .max(10),
});

export const TurnBackTimePreviewSchema = z.object({
  kind: z.literal("turn_back_time_preview"),
  recoveryPoint: z.string().datetime(),
});

const DEFAULT_LIMIT_DEFS: Array<{ id: "users" | "resources" | "emails_30d" | "storage_mb" | "audit_rows"; name: string; by: string; unit: string }> = [
  { id: "users", name: "Registered accounts", by: "Total profiles", unit: "accounts" },
  { id: "resources", name: "Saved vault links", by: "Total resources", unit: "links" },
  { id: "emails_30d", name: "Transactional emails (30d)", by: "Resend webhook events", unit: "emails" },
  { id: "storage_mb", name: "Feedback attachments", by: "Private bucket usage", unit: "MB" },
  { id: "audit_rows", name: "Admin audit log rows", by: "Append-only ledger", unit: "rows" },
];

interface AppSettingsRow {
  value: unknown;
  updated_at: string;
}

interface AppSettingsHandle {
  from(table: "app_settings"): {
    select(cols: string): {
      eq(col: string, val: string): {
        maybeSingle(): Promise<{ data: AppSettingsRow | null; error: unknown }>;
      };
    };
    upsert(payload: { key: string; value: unknown; updated_at: string }): Promise<{ error: unknown }>;
  };
}

async function safeQuery<T, F>(fn: () => PromiseLike<T>, fallback: F): Promise<T | F> {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

export async function getStage4Overview(
  adminSupabase: SupabaseClient<Database>
): Promise<Stage4OverviewData> {
  const since30d = new Date(Date.now() - 30 * 86400 * 1000).toISOString();
  const emptyCount = { count: 0, data: null, error: null };
  const emptySingle: { data: AppSettingsRow | null; error: unknown } = { data: null, error: null };
  const settingsDb = adminSupabase as unknown as AppSettingsHandle;

  const [
    profilesCountRes,
    resourcesCountRes,
    auditCountRes,
    attachRes,
    limitsSettingRes,
    backupsSettingRes,
    emailEventsRes,
  ] = await Promise.all([
    safeQuery(() => adminSupabase.from("profiles").select("id", { count: "exact", head: true }), emptyCount),
    safeQuery(() => adminSupabase.from("resources").select("id", { count: "exact", head: true }), emptyCount),
    safeQuery(() => adminSupabase.from("admin_audit_log").select("id", { count: "exact", head: true }), emptyCount),
    safeQuery(() => adminSupabase.from("beta_feedback_attachments").select("size_bytes").limit(1000), { data: [] as Array<{ size_bytes: number }>, error: null }),
    safeQuery(() => settingsDb.from("app_settings").select("value, updated_at").eq("key", "admin_plan_limits").maybeSingle(), emptySingle),
    safeQuery(() => settingsDb.from("app_settings").select("value, updated_at").eq("key", "admin_backup_records").maybeSingle(), emptySingle),
    safeQuery(() => adminSupabase.from("email_events").select("id", { count: "exact", head: true }).gte("created_at", since30d), emptyCount),
  ]);

  const totalAttachBytes = (attachRes.data || []).reduce(
    (sum, r) => sum + (typeof r.size_bytes === "number" ? r.size_bytes : 0),
    0
  );
  const emailCount30d =
    !emailEventsRes.error || isMissingRelationError(emailEventsRes.error)
      ? emailEventsRes.count ?? 0
      : 0;

  const usageById: Record<string, number> = {
    users: profilesCountRes.count ?? 0,
    resources: resourcesCountRes.count ?? 0,
    emails_30d: emailCount30d,
    storage_mb: Number((totalAttachBytes / (1024 * 1024)).toFixed(2)),
    audit_rows: auditCountRes.count ?? 0,
  };

  const quotaMap = new Map<string, number>();
  let limitsConfigured = false;
  let limitsUpdatedAt: string | null = null;
  if (!limitsSettingRes.error && limitsSettingRes.data) {
    limitsUpdatedAt = limitsSettingRes.data.updated_at;
    const val = limitsSettingRes.data.value as Record<string, unknown> | null;
    if (val && typeof val === "object" && Array.isArray(val.quotas)) {
      for (const q of val.quotas) {
        if (
          q &&
          typeof q === "object" &&
          typeof (q as Record<string, unknown>).id === "string" &&
          typeof (q as Record<string, unknown>).max === "number"
        ) {
          quotaMap.set(
            (q as Record<string, unknown>).id as string,
            (q as Record<string, unknown>).max as number
          );
        }
      }
      limitsConfigured = quotaMap.size > 0;
    }
  }

  const limits: PlanLimitItem[] = DEFAULT_LIMIT_DEFS.map((def) => {
    const used = usageById[def.id] ?? 0;
    const max = quotaMap.get(def.id) ?? null;
    return {
      id: def.id,
      name: def.name,
      by: def.by,
      used,
      max,
      unit: def.unit,
      projected: max !== null ? Math.round(used * 1.15) : null,
    };
  });

  const backupRecords: BackupRecord[] = [];
  let backupsConfigured = false;
  let lastVerifiedAt: string | null = null;
  if (!backupsSettingRes.error && backupsSettingRes.data) {
    const val = backupsSettingRes.data.value as Record<string, unknown> | null;
    if (val && typeof val === "object" && Array.isArray(val.records)) {
      backupsConfigured = true;
      for (const rec of val.records) {
        if (!rec || typeof rec !== "object") continue;
        const r = rec as Record<string, unknown>;
        if (typeof r.id === "string" && typeof r.timestamp === "string") {
          const status =
            r.status === "verified" || r.status === "failed" ? r.status : "pending";
          const restoreReady = Boolean(r.restoreReady) && status === "verified";
          backupRecords.push({
            id: r.id,
            timestamp: r.timestamp,
            status,
            restoreReady,
            label: typeof r.label === "string" ? r.label : "Snapshot",
          });
          if (status === "verified" && (!lastVerifiedAt || r.timestamp > lastVerifiedAt)) {
            lastVerifiedAt = r.timestamp;
          }
        }
      }
    }
  }

  return {
    limitsConfigured,
    limitsUpdatedAt,
    limits,
    backups: {
      configured: backupsConfigured,
      records: backupRecords,
      lastVerifiedAt,
      restoreSupported: false,
      note: backupsConfigured
        ? "Backup metadata loaded from app_settings. Automated restore execution is disabled in Stage 4."
        : "No external backup provider connected. Turn Back Time runs read-only impact previews only.",
    },
  };
}

export async function savePlanLimits(
  adminSupabase: SupabaseClient<Database>,
  actor: User,
  input: z.infer<typeof PlanLimitInputSchema>
): Promise<
  | { ok: true; updatedAt: string; audit: AuditWriteResult }
  | { ok: false; status: number; code: string; message: string }
> {
  const settingsDb = adminSupabase as unknown as AppSettingsHandle;
  const existing = await settingsDb
    .from("app_settings")
    .select("updated_at")
    .eq("key", "admin_plan_limits")
    .maybeSingle();

  if (existing.error) {
    return {
      ok: false,
      status: 500,
      code: "SETTINGS_READ_FAILED",
      message: "Unable to read existing plan limits.",
    };
  }

  if (existing.data && input.updatedAt && existing.data.updated_at !== input.updatedAt) {
    return {
      ok: false,
      status: 409,
      code: "STALE_RECORD",
      message: "Plan limits were updated by another administrator. Reload and retry.",
    };
  }

  const nowIso = new Date().toISOString();
  const { error } = await settingsDb.from("app_settings").upsert({
    key: "admin_plan_limits",
    value: { quotas: input.quotas },
    updated_at: nowIso,
  });

  if (error) {
    return {
      ok: false,
      status: 500,
      code: "SETTINGS_SAVE_FAILED",
      message: "Unable to save plan limits.",
    };
  }

  const audit = await recordAuditLog(adminSupabase, {
    actor,
    area: "system",
    action: "Updated Stage 4 plan limits",
    targetId: "admin_plan_limits",
    metadata: { quotaCount: input.quotas.length },
  });

  return { ok: true, updatedAt: nowIso, audit };
}

export async function previewTurnBackTime(
  adminSupabase: SupabaseClient<Database>,
  actor: User,
  recoveryPointIso: string
): Promise<
  | {
      ok: true;
      preview: {
        recoveryPoint: string;
        links: number;
        reports: number;
        accounts: number;
        dryRunOnly: true;
      };
      audit: AuditWriteResult;
    }
  | { ok: false; status: number; code: string; message: string }
> {
  const targetMs = new Date(recoveryPointIso).getTime();
  const nowMs = Date.now();
  if (!Number.isFinite(targetMs) || targetMs > nowMs || nowMs - targetMs > 90 * 86400 * 1000) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_RECOVERY_POINT",
      message: "Recovery point must be in the past and within the last 90 days.",
    };
  }

  const [linksRes, reportsRes, accountsRes] = await Promise.all([
    adminSupabase
      .from("resources")
      .select("id", { count: "exact", head: true })
      .gt("created_at", recoveryPointIso),
    adminSupabase
      .from("beta_feedback")
      .select("id", { count: "exact", head: true })
      .gt("created_at", recoveryPointIso),
    adminSupabase
      .from("profiles")
      .select("id", { count: "exact", head: true })
      .gt("created_at", recoveryPointIso),
  ]);

  if (linksRes.error || reportsRes.error || accountsRes.error) {
    return {
      ok: false,
      status: 500,
      code: "PREVIEW_FAILED",
      message: "Unable to compute recovery impact counts.",
    };
  }

  const preview = {
    recoveryPoint: recoveryPointIso,
    links: linksRes.count ?? 0,
    reports: reportsRes.count ?? 0,
    accounts: accountsRes.count ?? 0,
    dryRunOnly: true as const,
  };

  const audit = await recordAuditLog(adminSupabase, {
    actor,
    area: "system",
    action: "Previewed Turn Back Time recovery impact (dry-run)",
    targetId: recoveryPointIso,
    metadata: {
      links: preview.links,
      reports: preview.reports,
      accounts: preview.accounts,
      dryRunOnly: true,
    },
  });

  return { ok: true, preview, audit };
}
