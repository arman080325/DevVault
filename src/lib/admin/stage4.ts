import "server-only";
import { z } from "zod";
import { type SupabaseClient, type User } from "@supabase/supabase-js";
import { type Database } from "@/lib/supabase/types";
import { type AuditWriteResult, getActorDisplayName, recordAuditLog } from "@/lib/admin/audit";
import { fetchAllPages, isMissingFunctionError, isMissingRelationError } from "@/lib/admin/queries";

export type Stage4SectionStatus = "configured" | "not_configured" | "error";
export type Stage4StorageStatus = "ready" | "truncated" | "error";
export type Stage4MetricStatus = "ready" | "migration_pending" | "truncated" | "error";

export interface PlanLimitItem {
  id: string;
  name: string;
  by: string;
  used: number | null;
  usedStatus: Stage4MetricStatus;
  max: number | null;
  unit: string;
  /** Size in 30 days if it keeps growing as in the last 30. Null when that is not known. */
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
  limitsStatus: Stage4SectionStatus;
  limitsConfigured: boolean;
  limitsUpdatedAt: string | null;
  limitsError: string | null;
  storageStatus: Stage4StorageStatus;
  limits: PlanLimitItem[];
  backups: {
    status: Stage4SectionStatus;
    configured: boolean;
    records: BackupRecord[];
    lastVerifiedAt: string | null;
    restoreSupported: boolean;
    error: string | null;
    note: string;
  };
}

const QUOTA_IDS = ["users", "resources", "emails_30d", "storage_mb", "audit_rows"] as const;

export const PlanLimitInputSchema = z.object({
  kind: z.literal("plan_limits"),
  updatedAt: z.string().datetime({ offset: true }).nullable().optional(),
  quotas: z
    .array(
      z.object({
        id: z.enum(QUOTA_IDS),
        max: z.number().int().positive().max(1_000_000_000),
      })
    )
    .min(1)
    .max(QUOTA_IDS.length)
    .refine((items) => new Set(items.map((item) => item.id)).size === items.length, {
      message: "Duplicate quota identifiers are not allowed.",
    }),
});

export const BackupCheckSchema = z
  .object({
    kind: z.literal("backup_check"),
    status: z.enum(["verified", "failed"]),
    restoreReady: z.boolean(),
    label: z.string().trim().min(1).max(80),
  })
  .strict();

export const BackupCheckRemoveSchema = z
  .object({
    kind: z.literal("backup_check_remove"),
    id: z.string().uuid(),
  })
  .strict();

const BACKUP_SETTINGS_KEY = "admin_backup_records";
const MAX_BACKUP_RECORDS = 60;

export const TurnBackTimePreviewSchema = z.object({
  kind: z.literal("turn_back_time_preview"),
  recoveryPoint: z.string().datetime({ offset: true }),
});

const DEFAULT_LIMIT_DEFS: Array<{
  id: (typeof QUOTA_IDS)[number];
  name: string;
  by: string;
  unit: string;
}> = [
  { id: "users", name: "Registered accounts", by: "Total profiles", unit: "accounts" },
  { id: "resources", name: "Saved vault links", by: "Total resources", unit: "links" },
  { id: "emails_30d", name: "Transactional emails (30d)", by: "Resend webhook events", unit: "emails" },
  { id: "storage_mb", name: "Feedback attachments", by: "Private bucket usage", unit: "MB" },
  { id: "audit_rows", name: "Admin audit log rows", by: "Append-only ledger", unit: "rows" },
];

const ATTACHMENT_PAGE_SIZE = 1000;
const ATTACHMENT_MAX_PAGES = 50;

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
    insert(payload: { key: string; value: unknown; updated_at: string }): {
      select(cols: string): {
        single(): Promise<{ data: { updated_at: string } | null; error: { code?: string; message?: string } | null }>;
      };
    };
    update(payload: { value: unknown; updated_at: string }): {
      eq(col: string, val: string): {
        eq(col2: string, val2: string): {
          select(cols: string): {
            maybeSingle(): Promise<{ data: { updated_at: string } | null; error: { code?: string; message?: string } | null }>;
          };
        };
      };
    };
  };
}

interface Stage4RpcHandle {
  rpc?: (
    fn: string,
    args: Record<string, unknown>
  ) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
}

async function safeQuery<T, F>(fn: () => PromiseLike<T>, fallback: F): Promise<T | F> {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

function resolveCountMetric(res: { count: number | null; error: unknown }): {
  used: number | null;
  usedStatus: Stage4MetricStatus;
} {
  if (res.error) {
    return {
      used: null,
      usedStatus: isMissingRelationError(res.error) ? "migration_pending" : "error",
    };
  }
  if (typeof res.count !== "number" || !Number.isFinite(res.count)) {
    return { used: null, usedStatus: "error" };
  }
  return { used: res.count, usedStatus: "ready" };
}

async function aggregateAttachmentBytes(
  adminSupabase: SupabaseClient<Database>
): Promise<{ bytes: number; status: Stage4StorageStatus }> {
  let bytes = 0;
  for (let page = 0; page < ATTACHMENT_MAX_PAGES; page++) {
    const from = page * ATTACHMENT_PAGE_SIZE;
    const to = from + ATTACHMENT_PAGE_SIZE - 1;
    let res: { data: Array<{ size_bytes: number }> | null; error: unknown };
    try {
      res = await adminSupabase
        .from("beta_feedback_attachments")
        .select("size_bytes")
        .order("id", { ascending: true })
        .range(from, to);
    } catch {
      return { bytes, status: "error" };
    }

    if (res.error) {
      return { bytes, status: "error" };
    }

    const rows = res.data || [];
    for (const r of rows) {
      if (typeof r.size_bytes === "number" && Number.isFinite(r.size_bytes) && r.size_bytes >= 0) {
        bytes += r.size_bytes;
      }
    }

    if (rows.length < ATTACHMENT_PAGE_SIZE) {
      return { bytes, status: "ready" };
    }
  }

  return { bytes, status: "truncated" };
}

async function countDistinctEmailMessages30d(
  adminSupabase: SupabaseClient<Database>,
  since30d: string
): Promise<{ used: number | null; usedStatus: Stage4MetricStatus }> {
  let missing = false;
  let failed = false;
  try {
    const { items, truncated } = await fetchAllPages<{ message_id: string }>(async (from, to) => {
      const res = await adminSupabase
        .from("email_events")
        .select("message_id")
        .gte("created_at", since30d)
        .order("created_at", { ascending: false })
        .range(from, to);
      if (res.error) {
        if (isMissingRelationError(res.error)) missing = true;
        else failed = true;
        return { data: null, error: res.error };
      }
      return res;
    });
    if (missing) return { used: null, usedStatus: "migration_pending" };
    if (failed) return { used: null, usedStatus: "error" };
    if (truncated) return { used: null, usedStatus: "truncated" };
    const uniqueMessages = new Set<string>();
    for (const row of items) {
      if (typeof row.message_id === "string" && row.message_id.trim()) {
        uniqueMessages.add(row.message_id);
      }
    }
    return { used: uniqueMessages.size, usedStatus: "ready" };
  } catch {
    if (missing) return { used: null, usedStatus: "migration_pending" };
    return { used: null, usedStatus: "error" };
  }
}

export async function getStage4Overview(
  adminSupabase: SupabaseClient<Database>
): Promise<Stage4OverviewData> {
  const since30d = new Date(Date.now() - 30 * 86400 * 1000).toISOString();
  const queryErrorCount: { count: number | null; data: null; error: unknown } = {
    count: null,
    data: null,
    error: { message: "COUNT_QUERY_FAILED" },
  };
  const queryErrorSingle: { data: AppSettingsRow | null; error: unknown } = {
    data: null,
    error: { message: "SETTINGS_QUERY_FAILED" },
  };
  const settingsDb = adminSupabase as unknown as AppSettingsHandle;

  const [
    profilesCountRes,
    resourcesCountRes,
    auditCountRes,
    attachAgg,
    limitsSettingRes,
    backupsSettingRes,
    emailMessagesAgg,
    newProfilesRes,
    newResourcesRes,
    newAuditRes,
  ] = await Promise.all([
    safeQuery(() => adminSupabase.from("profiles").select("id", { count: "exact", head: true }), queryErrorCount),
    safeQuery(() => adminSupabase.from("resources").select("id", { count: "exact", head: true }), queryErrorCount),
    safeQuery(() => adminSupabase.from("admin_audit_log").select("id", { count: "exact", head: true }), queryErrorCount),
    aggregateAttachmentBytes(adminSupabase),
    safeQuery(
      () => settingsDb.from("app_settings").select("value, updated_at").eq("key", "admin_plan_limits").maybeSingle(),
      queryErrorSingle
    ),
    safeQuery(
      () => settingsDb.from("app_settings").select("value, updated_at").eq("key", BACKUP_SETTINGS_KEY).maybeSingle(),
      queryErrorSingle
    ),
    countDistinctEmailMessages30d(adminSupabase, since30d),
    safeQuery(() => adminSupabase.from("profiles").select("id", { count: "exact", head: true }).gte("created_at", since30d), queryErrorCount),
    safeQuery(() => adminSupabase.from("resources").select("id", { count: "exact", head: true }).gte("created_at", since30d), queryErrorCount),
    safeQuery(() => adminSupabase.from("admin_audit_log").select("id", { count: "exact", head: true }).gte("created_at", since30d), queryErrorCount),
  ]);

  // Emails already cover a moving 30 days, and attachments are measured in bytes: neither is projected.
  const addedIn30d: Record<string, number | null> = {
    users: resolveCountMetric(newProfilesRes).used,
    resources: resolveCountMetric(newResourcesRes).used,
    audit_rows: resolveCountMetric(newAuditRes).used,
  };

  const usageById: Record<string, { used: number | null; usedStatus: Stage4MetricStatus }> = {
    users: resolveCountMetric(profilesCountRes),
    resources: resolveCountMetric(resourcesCountRes),
    emails_30d: emailMessagesAgg,
    storage_mb:
      attachAgg.status === "error"
        ? { used: null, usedStatus: "error" }
        : attachAgg.status === "truncated"
          ? { used: null, usedStatus: "truncated" }
          : { used: Number((attachAgg.bytes / (1024 * 1024)).toFixed(2)), usedStatus: "ready" },
    audit_rows: resolveCountMetric(auditCountRes),
  };

  const quotaMap = new Map<string, number>();
  let limitsStatus: Stage4SectionStatus = "not_configured";
  let limitsUpdatedAt: string | null = null;
  let limitsError: string | null = null;

  if (limitsSettingRes.error) {
    limitsStatus = "error";
    limitsError = "Unable to load plan limits from app_settings.";
  } else if (limitsSettingRes.data) {
    limitsUpdatedAt = limitsSettingRes.data.updated_at;
    const storedSchema = z.object({
      quotas: z.array(
        z.object({
          id: z.enum(QUOTA_IDS),
          max: z.number().int().positive().max(1_000_000_000),
        })
      ),
    });
    const parsedLimits = storedSchema.safeParse(limitsSettingRes.data.value);
    if (!parsedLimits.success) {
      limitsStatus = "error";
      limitsError = "Stored plan limits configuration in app_settings is invalid.";
    } else if (parsedLimits.data.quotas.length > 0) {
      for (const q of parsedLimits.data.quotas) {
        quotaMap.set(q.id, q.max);
      }
      limitsStatus = "configured";
    }
  }

  const limits: PlanLimitItem[] = DEFAULT_LIMIT_DEFS.map((def) => {
    const metric = usageById[def.id] ?? { used: null, usedStatus: "error" as const };
    const max = quotaMap.get(def.id) ?? null;
    const added = addedIn30d[def.id] ?? null;
    return {
      id: def.id,
      name: def.name,
      by: def.by,
      used: metric.used,
      usedStatus: metric.usedStatus,
      max,
      unit: def.unit,
      projected: max !== null && metric.used !== null && added !== null ? metric.used + added : null,
    };
  });

  const backupRecords: BackupRecord[] = [];
  let backupsStatus: Stage4SectionStatus = "not_configured";
  let lastVerifiedAt: string | null = null;
  let lastVerifiedMs = -Infinity;
  let backupsError: string | null = null;

  if (backupsSettingRes.error) {
    backupsStatus = "error";
    backupsError = "Unable to load backup metadata from app_settings.";
  } else if (backupsSettingRes.data) {
    const val = backupsSettingRes.data.value as Record<string, unknown> | null;
    if (!val || typeof val !== "object" || !Array.isArray(val.records)) {
      backupsStatus = "error";
      backupsError = "Stored backup metadata in app_settings is malformed.";
    } else {
      let invalidCount = 0;
      for (const rec of val.records) {
        if (!rec || typeof rec !== "object") {
          invalidCount += 1;
          continue;
        }
        const r = rec as Record<string, unknown>;
        const tsMs = typeof r.timestamp === "string" ? Date.parse(r.timestamp) : NaN;
        if (
          typeof r.id !== "string" ||
          r.id.trim().length === 0 ||
          typeof r.timestamp !== "string" ||
          !Number.isFinite(tsMs)
        ) {
          invalidCount += 1;
          continue;
        }
        const status =
          r.status === "verified" || r.status === "failed" ? r.status : "pending";
        const restoreReady = Boolean(r.restoreReady) && status === "verified";
        backupRecords.push({
          id: r.id,
          timestamp: r.timestamp,
          status,
          restoreReady,
          label: typeof r.label === "string" && r.label.trim() ? r.label : "Snapshot",
        });
        if (status === "verified" && tsMs > lastVerifiedMs) {
          lastVerifiedMs = tsMs;
          lastVerifiedAt = r.timestamp;
        }
      }

      if (invalidCount > 0 && backupRecords.length === 0) {
        backupsStatus = "error";
        backupsError = "Stored backup records contain invalid timestamps or malformed entries.";
      } else if (backupRecords.length > 0) {
        backupsStatus = "configured";
        if (invalidCount > 0) {
          backupsError = `${invalidCount} malformed backup record(s) skipped.`;
        }
      }
    }
  }

  return {
    limitsStatus,
    limitsConfigured: limitsStatus === "configured",
    limitsUpdatedAt,
    limitsError,
    storageStatus: attachAgg.status,
    limits,
    backups: {
      status: backupsStatus,
      configured: backupsStatus === "configured",
      records: backupRecords,
      lastVerifiedAt,
      restoreSupported: false,
      error: backupsError,
      note:
        backupsStatus === "error"
          ? backupsError || "Unable to read backup metadata."
          : backupsStatus === "configured"
            ? "Checks an administrator recorded after looking at the nightly backup."
            : "A nightly backup goes to Cloudflare R2. This page cannot see it: open Production backup in GitHub Actions, then record what you found.",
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
  const rpcClient = adminSupabase as unknown as Stage4RpcHandle;
  if (typeof rpcClient.rpc !== "function") {
    return {
      ok: false,
      status: 503,
      code: "MIGRATION_PENDING",
      message: "Atomic save_admin_plan_limits RPC is unavailable. Apply 20261229000000_create_admin_remediation_rpcs.sql before saving plan limits.",
    };
  }

  const { data: rpcData, error: rpcError } = await rpcClient.rpc("save_admin_plan_limits", {
    p_actor_id: actor.id,
    p_actor_name: getActorDisplayName(actor),
    p_quotas: input.quotas,
    p_expected_updated_at: input.updatedAt ?? null,
  });

  if (!rpcError) {
    const updatedAt =
      rpcData && typeof rpcData === "object" && typeof (rpcData as Record<string, unknown>).updated_at === "string"
        ? ((rpcData as Record<string, unknown>).updated_at as string)
        : new Date().toISOString();
    return { ok: true, updatedAt, audit: { ok: true } };
  }

  if (isMissingFunctionError(rpcError)) {
    return {
      ok: false,
      status: 503,
      code: "MIGRATION_PENDING",
      message: "Atomic save_admin_plan_limits RPC is not installed. Apply 20261229000000_create_admin_remediation_rpcs.sql before saving plan limits.",
    };
  }

  const msg = (rpcError.message || "").toUpperCase();
  if (msg.includes("STALE_RECORD") || rpcError.code === "23505") {
    return {
      ok: false,
      status: 409,
      code: "STALE_RECORD",
      message: "Plan limits were updated by another administrator. Reload and retry.",
    };
  }
  if (msg.includes("AUDIT") || isMissingRelationError(rpcError)) {
    return {
      ok: false,
      status: 503,
      code: "AUDIT_LOG_UNAVAILABLE",
      message: "Mandatory audit logging failed. Plan limits update was rolled back.",
    };
  }
  return {
    ok: false,
    status: 500,
    code: "SETTINGS_SAVE_FAILED",
    message: "Unable to save plan limits.",
  };
}

type BackupWriteResult =
  | { ok: true; id: string; audit: AuditWriteResult }
  | { ok: false; status: number; code: string; message: string };

/** Changes the stored list only if nobody else changed it since it was read. */
async function changeBackupRecords(
  adminSupabase: SupabaseClient<Database>,
  change: (records: unknown[]) => unknown[] | null
): Promise<{ ok: true } | { ok: false; status: number; code: string; message: string }> {
  const db = adminSupabase as unknown as AppSettingsHandle;
  const failed = {
    ok: false as const,
    status: 500,
    code: "SETTINGS_SAVE_FAILED",
    message: "Unable to save the backup check.",
  };
  const stale = {
    ok: false as const,
    status: 409,
    code: "STALE_RECORD",
    message: "The backup list was changed by another administrator. Reload and retry.",
  };

  const { data: row, error: readErr } = await db
    .from("app_settings")
    .select("value, updated_at")
    .eq("key", BACKUP_SETTINGS_KEY)
    .maybeSingle();
  if (readErr) return failed;

  const stored = (row?.value as { records?: unknown } | null)?.records;
  // Never overwrite a list that cannot be read.
  if (row && !Array.isArray(stored)) {
    return { ...failed, status: 409, code: "MALFORMED_RECORDS", message: "The stored backup list is malformed." };
  }
  const next = change(Array.isArray(stored) ? stored : []);
  if (!next) {
    return { ok: false, status: 404, code: "NOT_FOUND", message: "Backup check not found." };
  }

  const payload = { value: { records: next }, updated_at: new Date().toISOString() };
  if (!row) {
    const { error } = await db
      .from("app_settings")
      .insert({ key: BACKUP_SETTINGS_KEY, ...payload })
      .select("updated_at")
      .single();
    if (!error) return { ok: true };
    return error.code === "23505" ? stale : failed;
  }
  const { data: updated, error } = await db
    .from("app_settings")
    .update(payload)
    .eq("key", BACKUP_SETTINGS_KEY)
    .eq("updated_at", row.updated_at)
    .select("updated_at")
    .maybeSingle();
  if (error) return failed;
  return updated ? { ok: true } : stale;
}

export async function recordBackupCheck(
  adminSupabase: SupabaseClient<Database>,
  actor: User,
  input: z.infer<typeof BackupCheckSchema>
): Promise<BackupWriteResult> {
  const record: BackupRecord = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    status: input.status,
    restoreReady: input.restoreReady && input.status === "verified",
    label: input.label,
  };
  const saved = await changeBackupRecords(adminSupabase, (records) =>
    [record, ...records].slice(0, MAX_BACKUP_RECORDS)
  );
  if (!saved.ok) return saved;
  const audit = await recordAuditLog(adminSupabase, {
    actor,
    area: "system",
    action: `Recorded a ${input.status} backup check`,
    targetId: record.id,
    metadata: { restoreTested: record.restoreReady },
  });
  return { ok: true, id: record.id, audit };
}

export async function removeBackupCheck(
  adminSupabase: SupabaseClient<Database>,
  actor: User,
  id: string
): Promise<BackupWriteResult> {
  const saved = await changeBackupRecords(adminSupabase, (records) => {
    const next = records.filter((r) => (r as { id?: unknown } | null)?.id !== id);
    return next.length === records.length ? null : next;
  });
  if (!saved.ok) return saved;
  const audit = await recordAuditLog(adminSupabase, {
    actor,
    area: "system",
    action: "Removed a backup check",
    targetId: id,
  });
  return { ok: true, id, audit };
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
