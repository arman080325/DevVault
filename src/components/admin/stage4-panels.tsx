"use client";

import React, { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Clock, Database, HardDrive, Info, ShieldAlert } from "lucide-react";

export type Stage4SectionStatus = "configured" | "not_configured" | "error";
export type Stage4StorageStatus = "ready" | "truncated" | "error";
export type Stage4MetricStatus = "ready" | "migration_pending" | "truncated" | "error";

export interface Stage4PlanLimitItem {
  id: string;
  name: string;
  by: string;
  used: number | null;
  usedStatus: Stage4MetricStatus;
  max: number | null;
  unit: string;
  projected: number | null;
}

export interface Stage4BackupRecord {
  id: string;
  timestamp: string;
  status: "verified" | "failed" | "pending";
  restoreReady: boolean;
  label: string;
}

export interface Stage4Payload {
  limitsStatus: Stage4SectionStatus;
  limitsConfigured: boolean;
  limitsUpdatedAt: string | null;
  limitsError: string | null;
  storageStatus: Stage4StorageStatus;
  limits: Stage4PlanLimitItem[];
  backups: {
    status: Stage4SectionStatus;
    configured: boolean;
    records: Stage4BackupRecord[];
    lastVerifiedAt: string | null;
    restoreSupported: boolean;
    error: string | null;
    note: string;
  };
}

interface TurnBackTimePreviewResult {
  recoveryPoint: string;
  links: number;
  reports: number;
  accounts: number;
  dryRunOnly: true;
}

const plural = new Intl.PluralRules("en");
const noun = (count: number, one: string) => (plural.select(count) === "one" ? one : `${one}s`);

const DAY_MS = 24 * 60 * 60 * 1000;
const LINE_DAYS = 14;

/** Time as a line. Turning back slides "now" to the recovery point and shades what is lost. */
function RecoveryLine({
  records,
  point,
  turnedBack,
}: {
  records: Stage4BackupRecord[];
  point: string | null;
  turnedBack: boolean;
}) {
  const [now] = useState(() => Date.now());
  const pointMs = point ? Date.parse(point) : now;
  const span = Math.max(LINE_DAYS * DAY_MS, (now - pointMs) * 1.1);
  const at = (ms: number) => Math.min(100, Math.max(0, 100 - ((now - ms) / span) * 100));
  const lost = 100 - at(pointMs);
  const shown = records.filter((r) => {
    const ms = Date.parse(r.timestamp);
    return ms <= now && ms >= now - span;
  });

  return (
    <div
      className={`v2-bk${turnedBack ? " on" : ""}`}
      role="img"
      aria-label={
        turnedBack && point
          ? `Timeline turned back to ${new Date(point).toLocaleString()}. Everything after that point is shaded as lost.`
          : "Timeline ending now"
      }
    >
      <span className="v2-bk-risk" style={{ width: `${lost}%` }} />
      {shown.map((r, i) => (
        <span
          key={r.id}
          className={`v2-bk-dot ${r.status}`}
          style={{ left: `${at(Date.parse(r.timestamp))}%`, ["--i" as string]: i }}
          title={`${r.label}: ${r.status}`}
        />
      ))}
      <span
        className="v2-bk-rail"
        style={{ transform: `translateX(-${turnedBack ? lost : 0}%)` }}
      />
      <small className="start">{new Date(now - span).toLocaleDateString()}</small>
      <small className="end">Now</small>
    </div>
  );
}

function defaultRecoveryPointLocal(): string {
  const d = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function sectionBadgeClass(status: Stage4SectionStatus): string {
  if (status === "configured") return "admin-badge-good";
  if (status === "error") return "admin-badge-bad";
  return "admin-badge-warn";
}

function sectionBadgeLabel(status: Stage4SectionStatus): string {
  if (status === "configured") return "configured";
  if (status === "error") return "error";
  return "not configured";
}

export function Stage4Panels({
  stage4,
  onRefresh,
  show = "all",
  backupActions,
}: {
  stage4: Stage4Payload;
  onRefresh: () => void;
  /** System health shows the limits; Backups and keys shows the rest. */
  show?: "all" | "limits" | "backups";
  /** Controls that record a backup check, placed above the list. */
  backupActions?: React.ReactNode;
}) {
  const [editingQuotas, setEditingQuotas] = useState(false);
  const [quotaDraft, setQuotaDraft] = useState<Record<string, string>>({});
  const [savingQuotas, setSavingQuotas] = useState(false);
  const [quotaMessage, setQuotaMessage] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const [recoveryInput, setRecoveryInput] = useState(defaultRecoveryPointLocal);
  const [confirmPreview, setConfirmPreview] = useState(false);
  const [runningPreview, setRunningPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewResult, setPreviewResult] = useState<TurnBackTimePreviewResult | null>(null);

  // Kept after "Back to now", so the shaded part can shrink from where it was.
  const [linePoint, setLinePoint] = useState<string | null>(null);

  useEffect(() => {
    const next: Record<string, string> = {};
    for (const item of stage4.limits) {
      next[item.id] = item.max === null ? "" : String(item.max);
    }
    setQuotaDraft(next);
  }, [stage4.limits]);

  async function handleSaveQuotas(e: React.FormEvent) {
    e.preventDefault();
    setQuotaMessage(null);
    const quotas: Array<{ id: string; max: number }> = [];
    for (const item of stage4.limits) {
      const raw = (quotaDraft[item.id] ?? "").trim();
      if (raw === "") continue;
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 1_000_000_000) {
        setQuotaMessage({
          kind: "err",
          text: `Quota for ${item.name} must be a positive whole integer.`,
        });
        return;
      }
      quotas.push({ id: item.id, max: parsed });
    }
    if (quotas.length === 0) {
      setQuotaMessage({ kind: "err", text: "Enter at least one positive integer quota limit." });
      return;
    }

    setSavingQuotas(true);
    try {
      const res = await fetch("/api/admin/operations", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "plan_limits",
          updatedAt: stage4.limitsUpdatedAt,
          quotas,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        const shouldRefresh = res.status === 409;
        setQuotaMessage({
          kind: "err",
          text:
            res.status === 409
              ? "Plan limits were updated elsewhere. Refreshing latest values..."
              : json?.message || "Unable to save plan limits.",
        });
        if (shouldRefresh) onRefresh();
        return;
      }
      setQuotaMessage({ kind: "ok", text: "Plan limits saved and audited." });
      setEditingQuotas(false);
      onRefresh();
    } catch {
      setQuotaMessage({ kind: "err", text: "Network error while saving plan limits." });
    } finally {
      setSavingQuotas(false);
    }
  }

  async function handleRunPreview() {
    setPreviewError(null);
    const parsedDate = new Date(recoveryInput);
    if (Number.isNaN(parsedDate.getTime())) {
      setPreviewError("Enter a valid recovery date and time.");
      return;
    }

    setRunningPreview(true);
    try {
      const res = await fetch("/api/admin/operations", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "turn_back_time_preview",
          recoveryPoint: parsedDate.toISOString(),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPreviewError(json.message || "Unable to run dry-run preview.");
        return;
      }
      setPreviewResult(json.preview);
      setLinePoint(json.preview.recoveryPoint);
      setConfirmPreview(false);
    } catch {
      setPreviewError("Network error while running dry-run preview.");
    } finally {
      setRunningPreview(false);
    }
  }

  return (
    <div className="space-y-4">
      {show !== "backups" && (
      <section className="v2-glass-card" aria-labelledby="stage4-limits-heading">
        <div className="v2-panel-head">
          <div>
            <h2 id="stage4-limits-heading">Plan limits &amp; capacity</h2>
            <p>
              Live measured usage against configured operational quotas
              {stage4.limitsUpdatedAt
                ? ` · updated ${new Date(stage4.limitsUpdatedAt).toLocaleString()}`
                : ""}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className={`admin-badge ${sectionBadgeClass(stage4.limitsStatus)}`}>
              {sectionBadgeLabel(stage4.limitsStatus)}
            </span>
            <button
              type="button"
              className="admin-btn admin-btn-ghost text-xs"
              onClick={() => {
                setQuotaMessage(null);
                setEditingQuotas((v) => !v);
              }}
            >
              {editingQuotas ? "Cancel" : "Edit quotas"}
            </button>
          </div>
        </div>

        <p className="mb-3 flex items-center gap-1.5 text-[11px] text-[var(--muted)]">
          <Info className="h-3.5 w-3.5 shrink-0" />
          <span>Configuration only — these limits are not yet enforced by application services.</span>
        </p>

        {stage4.limitsError && (
          <div
            role="alert"
            className="mb-3 flex items-center gap-2 rounded-lg border border-[color:color-mix(in_srgb,var(--bad)_30%,transparent)] bg-[var(--bad-bg)] px-3 py-2 text-xs text-[var(--bad)]"
          >
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>{stage4.limitsError}</span>
          </div>
        )}

        {quotaMessage && (
          <div
            role={quotaMessage.kind === "err" ? "alert" : "status"}
            className={`mb-3 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
              quotaMessage.kind === "err"
                ? "border-[color:color-mix(in_srgb,var(--bad)_30%,transparent)] bg-[var(--bad-bg)] text-[var(--bad)]"
                : "border-[color:color-mix(in_srgb,var(--good)_30%,transparent)] bg-[var(--good-bg)] text-[var(--good)]"
            }`}
          >
            {quotaMessage.kind === "err" ? (
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            )}
            <span>{quotaMessage.text}</span>
          </div>
        )}

        {editingQuotas ? (
          <form onSubmit={handleSaveQuotas} className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {stage4.limits.map((item) => (
                <label key={item.id} className="block space-y-1 text-xs">
                  <span className="font-medium text-[var(--ink)]">
                    {item.name} ({item.unit}) —{" "}
                    {item.used === null
                      ? item.usedStatus === "migration_pending"
                        ? "migration pending"
                        : item.usedStatus === "truncated"
                          ? "partial (scan limit)"
                          : "unavailable"
                      : `used ${item.used}`}
                  </span>
                  <input
                    type="number"
                    min={1}
                    step={1}
                    placeholder="Unconfigured"
                    value={quotaDraft[item.id] ?? ""}
                    onChange={(e) =>
                      setQuotaDraft((prev) => ({ ...prev, [item.id]: e.target.value }))
                    }
                    className="admin-input w-full font-mono text-xs"
                  />
                </label>
              ))}
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="submit"
                disabled={savingQuotas}
                className="admin-btn admin-btn-primary text-xs"
              >
                {savingQuotas ? "Saving..." : "Save quotas"}
              </button>
            </div>
          </form>
        ) : (
          <ul className="v2-limits">
            {stage4.limits.map((item) => {
              const hasMax = item.max !== null && item.max > 0;
              const hasUsed = item.used !== null;
              const usedVal = item.used ?? 0;
              const usedPct =
                hasMax && hasUsed ? Math.min(100, (usedVal / (item.max as number)) * 100) : 0;
              const projPct =
                hasMax && hasUsed && item.projected !== null
                  ? Math.min(100, (item.projected / (item.max as number)) * 100)
                  : 0;
              const near =
                hasMax &&
                hasUsed &&
                (usedVal / (item.max as number) >= 0.8 ||
                  (item.projected !== null && item.projected / (item.max as number) >= 0.9));

              return (
                <li key={item.id}>
                  <div>
                    <div className="text-xs font-semibold text-[var(--ink)]">{item.name}</div>
                    <div className="text-[11px] text-[var(--muted)]">
                      {item.by}
                      {item.usedStatus === "migration_pending"
                        ? " · migration pending"
                        : item.usedStatus === "truncated"
                          ? " · scan limit reached (partial)"
                          : item.usedStatus === "error"
                            ? " · measurement error"
                            : item.id === "storage_mb" && stage4.storageStatus === "truncated"
                              ? " · scan limit reached (partial)"
                              : ""}
                    </div>
                  </div>
                  <div
                    className={`v2-tank${near ? " near" : ""}`}
                    aria-label={`${item.name}: ${
                      hasUsed ? `${usedVal} ${item.unit}` : item.usedStatus
                    }${item.max !== null ? ` of ${item.max}` : ", quota not configured"}`}
                  >
                    {hasMax && hasUsed && projPct > usedPct && <u style={{ width: `${projPct}%` }} />}
                    <i style={{ width: `${hasMax && hasUsed ? usedPct : 0}%` }} />
                  </div>
                  <div className="text-right font-mono text-xs text-[var(--ink)]">
                    {hasUsed
                      ? usedVal.toLocaleString()
                      : item.usedStatus === "migration_pending"
                        ? "migration pending"
                        : item.usedStatus === "truncated"
                          ? "partial (scan limit)"
                          : "unavailable"}{" "}
                    /{" "}
                    {item.max !== null ? `${item.max.toLocaleString()} ${item.unit}` : "unconfigured"}
                    {item.projected !== null && (
                      <span className="block text-[11px] text-[var(--muted)]">
                        in 30 days at this pace: {item.projected.toLocaleString()} {item.unit}
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      )}

      {show !== "limits" && (
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="v2-glass-card" aria-labelledby="stage4-backups-heading">
          <div className="v2-panel-head">
            <div>
              <h2 id="stage4-backups-heading" className="flex items-center gap-1.5">
                <HardDrive className="h-4 w-4 text-[var(--muted)]" /> Backups &amp; recovery readiness
              </h2>
              <p>{stage4.backups.note}</p>
            </div>
            <span className={`admin-badge ${sectionBadgeClass(stage4.backups.status)}`}>
              {stage4.backups.status === "configured" ? "checked" : stage4.backups.status === "error" ? "error" : "never checked"}
            </span>
          </div>

          {backupActions}

          {stage4.backups.status === "error" ? (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-lg border border-[color:color-mix(in_srgb,var(--bad)_30%,transparent)] bg-[var(--bad-bg)] px-3 py-2 text-xs text-[var(--bad)]"
            >
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>{stage4.backups.error || "Unable to load backup metadata."}</span>
            </div>
          ) : stage4.backups.records.length === 0 ? (
            <p className="text-xs text-[var(--muted)]">
              No backup check recorded yet. Restores are done in Supabase, never from this page.
            </p>
          ) : (
            <ul className="space-y-2 text-xs">
              {stage4.backups.records.slice(0, 5).map((rec) => (
                <li
                  key={rec.id}
                  className="flex items-center justify-between rounded-lg border border-[var(--rule)] px-3 py-2"
                >
                  <div>
                    <div className="font-medium text-[var(--ink)]">{rec.label}</div>
                    <div className="font-mono text-[11px] text-[var(--muted)]">
                      {new Date(rec.timestamp).toLocaleString()}
                    </div>
                  </div>
                  <span
                    className={`admin-badge ${
                      rec.status === "verified"
                        ? "admin-badge-good"
                        : rec.status === "failed"
                          ? "admin-badge-bad"
                          : "admin-badge-warn"
                    }`}
                  >
                    {rec.status === "verified" && rec.restoreReady ? "restore tested" : rec.status}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section
          className={`v2-glass-card v2-loss${previewResult ? " on" : ""}`}
          aria-labelledby="stage4-tbt-heading"
        >
          <div className="w-full space-y-3">
            <div className="v2-panel-head mb-0">
              <div>
                <h2 id="stage4-tbt-heading" className="flex items-center gap-1.5">
                  <Clock className="h-4 w-4 text-[var(--muted)]" /> Turn Back Time (dry-run preview)
                </h2>
                <p>
                  Counts rows created after this timestamp only. Edits, deletions, and cascading child records are not included.
                </p>
              </div>
              <span className="admin-badge admin-badge-warn">dry-run only</span>
            </div>

            {previewError && (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-lg border border-[color:color-mix(in_srgb,var(--bad)_30%,transparent)] bg-[var(--bad-bg)] px-3 py-2 text-xs text-[var(--bad)]"
              >
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span>{previewError}</span>
              </div>
            )}

            <RecoveryLine
              records={stage4.backups.records}
              point={linePoint}
              turnedBack={previewResult !== null}
            />

            <div className="flex flex-wrap items-end gap-3">
              <label className="flex-1 space-y-1 text-xs">
                <span className="font-medium text-[var(--ink)]">Recovery point (local time)</span>
                <input
                  type="datetime-local"
                  value={recoveryInput}
                  onChange={(e) => {
                    setRecoveryInput(e.target.value);
                    setConfirmPreview(false);
                  }}
                  className="admin-input w-full font-mono text-xs"
                />
              </label>

              {previewResult && !confirmPreview && (
                <button
                  type="button"
                  onClick={() => setPreviewResult(null)}
                  className="admin-btn admin-btn-ghost text-xs"
                >
                  Back to now
                </button>
              )}

              {!confirmPreview ? (
                <button
                  type="button"
                  onClick={() => {
                    setPreviewError(null);
                    setConfirmPreview(true);
                  }}
                  className="admin-btn admin-btn-ghost text-xs"
                >
                  Turn back time
                </button>
              ) : (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={runningPreview}
                    onClick={handleRunPreview}
                    className="admin-btn admin-btn-primary text-xs"
                  >
                    {runningPreview ? "Calculating..." : "Run dry-run preview"}
                  </button>
                  <button
                    type="button"
                    disabled={runningPreview}
                    onClick={() => setConfirmPreview(false)}
                    className="admin-btn admin-btn-ghost text-xs"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>

            {previewResult && (
              <div className="space-y-2 border-t border-[var(--rule)] pt-3">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--bad)]">
                  <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    Dry-run created-row count since {new Date(previewResult.recoveryPoint).toLocaleString()} (zero records changed)
                  </span>
                </div>
                <ul>
                  <li style={{ ["--i" as string]: 0 }}>
                    <strong>{previewResult.links}</strong>
                    <span className="text-xs text-[var(--muted)]">{noun(previewResult.links, "link")}</span>
                  </li>
                  <li style={{ ["--i" as string]: 1 }}>
                    <strong>{previewResult.reports}</strong>
                    <span className="text-xs text-[var(--muted)]">{noun(previewResult.reports, "report")}</span>
                  </li>
                  <li style={{ ["--i" as string]: 2 }}>
                    <strong>{previewResult.accounts}</strong>
                    <span className="text-xs text-[var(--muted)]">{noun(previewResult.accounts, "account")}</span>
                  </li>
                </ul>
              </div>
            )}

            {!previewResult && (
              <p className="flex items-center gap-1.5 text-[11px] text-[var(--muted)]">
                <Database className="h-3.5 w-3.5 shrink-0" />
                <span>Every dry-run preview is recorded in the append-only audit log.</span>
              </p>
            )}
          </div>
        </section>
      </div>
      )}
    </div>
  );
}
