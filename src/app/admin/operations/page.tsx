"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Check, Trash2 } from "lucide-react";
import { ErrorNote, loadErrorText, sendChange } from "@/components/admin/admin-page";
import { useAdminToast } from "@/components/admin/admin-toast";
import { APP_FLAGS } from "@/lib/ops/app-flags";
import { GlassSwitch } from "@/components/ui/glass-switch";

interface OpsState {
  migrationPending: boolean;
  flags: Array<{
    id: string;
    enabled: boolean;
    percent: number;
    audience: "admins" | "beta" | "everyone";
  }>;
  announcements: Array<{
    id: string;
    title: string;
    body: string;
    kind: "update" | "issue";
    audience: "beta" | "everyone";
    state: "draft" | "live" | "ended";
  }>;
  incidents: Array<{
    id: number;
    title: string;
    impact: string;
    severity: number;
    phase: "detected" | "contained" | "fixed" | "reviewed";
  }>;
  incidentUpdates: Array<{
    id: number;
    incident_id: number;
    body: string;
    created_at: string;
  }>;
  releaseChecks: Array<{
    id: string;
    state: "todo" | "pass" | "fail";
  }>;
  requiredReleaseChecks?: Array<{ id: string; label: string }>;
  releaseReadiness?: {
    ready: boolean;
    totalRequired: number;
    passedRequired: number;
    failedCount: number;
    pendingRequiredIds: string[];
  };
}

const PHASES = ["detected", "contained", "fixed", "reviewed"] as const;

type Flag = OpsState["flags"][number];

/** Only what the server accepts: rows also carry columns that it would refuse. */
const flagPayload = ({ id, enabled, percent, audience }: Flag) => ({
  kind: "flag",
  id,
  enabled,
  percent,
  audience,
});

/** What the app does for a feature nobody has switched yet. */
const FLAG_DEFAULTS = { enabled: true, percent: 100, audience: "everyone" } as const;

/** The features the app can switch, then any other key somebody saved. */
function flagRows(flags: Flag[]) {
  const known = APP_FLAGS.map((feature) => {
    const row = flags.find((f) => f.id === feature.id);
    return {
      flag: row ?? { id: feature.id, ...FLAG_DEFAULTS },
      stored: Boolean(row),
      name: feature.name as string,
      note: feature.effect as string,
      used: true,
    };
  });
  const others = flags
    .filter((f) => !APP_FLAGS.some((feature) => feature.id === f.id))
    .map((flag) => ({
      flag,
      stored: true,
      name: flag.id,
      note: "No code in the app reads this key, so switching it changes nothing.",
      used: false,
    }));
  return [...known, ...others];
}

/** Four phases on a line. The current one pulses until the incident is reviewed. */
function IncidentPhases({ phase }: { phase: (typeof PHASES)[number] }) {
  const current = PHASES.indexOf(phase);
  const finished = current === PHASES.length - 1;
  return (
    <ol
      className="v2-phases"
      style={{ ["--p" as string]: current / (PHASES.length - 1) }}
      aria-label="Incident phase timeline"
    >
      {PHASES.map((name, i) => {
        const done = i < current || finished;
        return (
          <li
            key={name}
            className={done ? "done" : i === current ? "cur" : undefined}
            aria-current={i === current ? "step" : undefined}
          >
            <i>{done && <Check className="h-3.5 w-3.5" aria-hidden="true" />}</i>
            {name}
          </li>
        );
      })}
    </ol>
  );
}

export default function AdminOperationsPage() {
  const [data, setData] = useState<OpsState | null>(null);
  const [tab, setTab] = useState<"flags" | "announcements" | "incidents" | "release">("flags");
  const [error, setError] = useState<string | null>(null);
  const toast = useAdminToast();
  const dataRef = useRef(data);
  dataRef.current = data;

  const [flagId, setFlagId] = useState("");
  const [flagAudience, setFlagAudience] = useState<"admins" | "beta" | "everyone">("beta");
  const [flagPercent, setFlagPercent] = useState(100);

  const [annTitle, setAnnTitle] = useState("");
  const [annBody, setAnnBody] = useState("");
  const [annType, setAnnType] = useState<"update" | "issue">("update");
  const [annAudience, setAnnAudience] = useState<"beta" | "everyone">("beta");
  const [annState, setAnnState] = useState<"draft" | "live">("draft");
  const [editingAnnId, setEditingAnnId] = useState<string | null>(null);

  const [incTitle, setIncTitle] = useState("");
  const [incImpact, setIncImpact] = useState("");
  const [incSeverity, setIncSeverity] = useState<1 | 2 | 3>(2);
  const [updateDrafts, setUpdateDrafts] = useState<Record<number, string>>({});

  const [checkId, setCheckId] = useState("");
  const [checkState, setCheckState] = useState<"pass" | "fail" | "todo">("pass");

  const load = useCallback(() => {
    setError(null);
    fetch("/api/admin/operations", { credentials: "same-origin", cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error("Unable to load operations data.");
        return res.json() as Promise<OpsState>;
      })
      .then(setData)
      .catch((err) => setError(loadErrorText(err, "Failed to load.")));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const post = async (
    payload: Record<string, unknown>,
    okMsg: string,
    undo?: () => void
  ) => {
    setError(null);
    const sent = await sendChange("/api/admin/operations", "POST", payload, "Operation failed.");
    if (!sent.ok) {
      setError(sent.message);
      return false;
    }
    toast(okMsg, undo);
    load();
    return true;
  };

  /** Changes part of a flag. Undo puts back only that part, on top of any later change. */
  const saveFlag = (flag: Flag, change: Partial<Flag>, okMsg: string, isUndo = false) => {
    const previous = Object.fromEntries(
      Object.keys(change).map((key) => [key, flag[key as keyof Flag]])
    ) as Partial<Flag>;
    return post(
      flagPayload({ ...flag, ...change }),
      okMsg,
      isUndo
        ? undefined
        : () => {
            const latest = dataRef.current?.flags.find((f) => f.id === flag.id);
            if (!latest) {
              toast(`${flag.id} no longer exists`);
              return;
            }
            void saveFlag(latest, previous, `${flag.id} put back`, true);
          }
    );
  };

  return (
    <div className="space-y-5">
      <div className="v2-head">
        <div>
          <h1>Operations</h1>
          <p>
            Feature flags, announcements, incident tracking (one-phase transitions), and release checks.
          </p>
        </div>
      </div>

      {data?.migrationPending && (
        <div role="status" className="rounded-lg border border-[color:color-mix(in_srgb,var(--warn)_30%,transparent)] bg-[var(--warn-bg)] px-4 py-3 text-xs text-[var(--warn)]">
          Operations tables are not yet applied on this database. Apply <code className="font-mono">20261223010000_create_admin_operations.sql</code> to persist flags, announcements, incidents, and release checks.
        </div>
      )}

      <ErrorNote message={error} onRetry={load} />

      <div className="v2-seg flex-wrap" role="group" aria-label="Operations sections">
        {(["flags", "announcements", "incidents", "release"] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            aria-pressed={tab === t}
            className="capitalize"
          >
            {t}
          </button>
        ))}
      </div>

      {data === null && !error && (
        <p role="status" className="text-xs text-[var(--muted)]">Loading operations…</p>
      )}

      {data !== null && tab === "flags" && (
        <div className="space-y-4">
          <p className="text-xs text-[var(--muted)]">
            A change reaches people the next time they open DevVault, or within 5 minutes of coming back to its tab.
          </p>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!flagId.trim()) return;
              const ok = await post(
                {
                  kind: "flag",
                  id: flagId.trim().toLowerCase(),
                  enabled: true,
                  percent: flagPercent,
                  audience: flagAudience,
                },
                "Feature flag saved."
              );
              if (ok) setFlagId("");
            }}
            className="flex flex-wrap items-center gap-2"
          >
            <input
              type="text"
              value={flagId}
              onChange={(e) => setFlagId(e.target.value)}
              placeholder="Reserve a key for a feature still being built"
              aria-label="Feature flag key"
              className="h-9 min-w-[180px] flex-1 rounded-md border border-[var(--rule)] bg-[var(--surface)] px-3 text-xs"
            />
            <select
              value={flagAudience}
              onChange={(e) => setFlagAudience(e.target.value as "admins" | "beta" | "everyone")}
              aria-label="Feature flag audience"
              className="h-9 rounded-md border border-[var(--rule)] bg-[var(--surface)] px-2.5 text-xs"
            >
              <option value="admins">admins</option>
              <option value="beta">beta</option>
              <option value="everyone">everyone</option>
            </select>
            <input
              type="number"
              min={0}
              max={100}
              value={flagPercent}
              onChange={(e) => setFlagPercent(Math.max(0, Math.min(100, Number(e.target.value) || 0)))}
              aria-label="Rollout percentage"
              className="h-9 w-20 rounded-md border border-[var(--rule)] bg-[var(--surface)] px-2.5 text-xs"
            />
            <button type="submit" className="h-9 rounded-md bg-[var(--accent)] px-4 text-xs font-medium text-[var(--on-accent)]">
              Save flag
            </button>
          </form>
          <div className="v2-glass-card overflow-hidden p-0">
            <ul className="divide-y divide-[var(--rule)] text-xs">
              {flagRows(data.flags).map(({ flag: f, stored, name, note, used }) => (
                  <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                    <div className="min-w-0 max-w-[60ch]">
                      <p className="flex flex-wrap items-center gap-2 font-medium">
                        {name}
                        {used ? (
                          <code className="font-mono text-[11px] font-normal text-[var(--muted)]">{f.id}</code>
                        ) : (
                          <span className="admin-badge admin-badge-warn">Not used by the app</span>
                        )}
                      </p>
                      <p className="text-[11px] text-[var(--muted)]">
                        {used && !f.enabled ? `Off now. ${note}` : used ? `Turning it off: ${note.charAt(0).toLowerCase()}${note.slice(1)}` : note}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={f.audience}
                        aria-label={`Audience for ${f.id}`}
                        onChange={(e) =>
                          saveFlag(
                            f,
                            { audience: e.target.value as Flag["audience"] },
                            `${f.id} now goes to ${e.target.value}`
                          )
                        }
                        className="h-7 rounded border border-[var(--rule)] bg-[var(--canvas)] px-2 text-[11px]"
                      >
                        <option value="admins">admins</option>
                        <option value="beta">beta</option>
                        <option value="everyone">everyone</option>
                      </select>
                      <select
                        value={f.percent}
                        aria-label={`Rollout percent for ${f.id}`}
                        onChange={(e) =>
                          saveFlag(
                            f,
                            { percent: Number(e.target.value) },
                            `Set ${f.id} to ${e.target.value}%`
                          )
                        }
                        className="h-7 rounded border border-[var(--rule)] bg-[var(--canvas)] px-2 text-[11px]"
                      >
                        {[0, 10, 25, 50, 100]
                          .concat(f.percent && ![0, 10, 25, 50, 100].includes(f.percent) ? [f.percent] : [])
                          .sort((a, b) => a - b)
                          .map((pct) => (
                            <option key={pct} value={pct}>
                              {pct}%
                            </option>
                          ))}
                      </select>
                      <span className="flex items-center gap-2">
                        <span className="w-6 text-right text-[11px] text-[var(--muted)]" aria-hidden="true">
                          {f.enabled ? "On" : "Off"}
                        </span>
                        <GlassSwitch
                          checked={f.enabled}
                          label={`${name} (${f.id})`}
                          onToggle={() =>
                            saveFlag(
                              f,
                              { enabled: !f.enabled },
                              `Turned ${f.enabled ? "off" : "on"} ${f.id}`
                            )
                          }
                        />
                      </span>
                      {stored && <button
                        type="button"
                        title={used ? "Back to the default: on for everyone" : "Delete this key"}
                        aria-label={`Delete flag ${f.id}`}
                        onClick={() =>
                          post(
                            { kind: "flag_delete", id: f.id },
                            used ? `${f.id} is back to its default` : `Deleted ${f.id}`,
                            () => void post(flagPayload(f), `${f.id} put back`)
                          )
                        }
                        className="rounded border border-[var(--rule)] p-1 text-[var(--muted)] hover:text-[var(--bad)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>}
                    </div>
                  </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {data !== null && tab === "announcements" && (
        <div className="space-y-4">
          <p className="text-xs text-[var(--muted)]">
            A live announcement shows at the top of DevVault until each person closes it or you end it. An issue shows before an update.
          </p>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!annTitle.trim() || !annBody.trim()) return;
              const ok = editingAnnId
                ? await post(
                    {
                      kind: "announcement_edit",
                      id: editingAnnId,
                      title: annTitle.trim(),
                      body: annBody.trim(),
                      type: annType,
                      audience: annAudience,
                    },
                    "Draft announcement updated."
                  )
                : await post(
                    {
                      kind: "announcement",
                      title: annTitle.trim(),
                      body: annBody.trim(),
                      type: annType,
                      audience: annAudience,
                      state: annState,
                    },
                    annState === "live" ? "Announcement published" : "Announcement draft created."
                  );
              if (ok) {
                setEditingAnnId(null);
                setAnnTitle("");
                setAnnBody("");
              }
            }}
            className="v2-glass-card space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[var(--muted)]">Title</span>
              <span className={`v2-char-count ${annTitle.length >= 48 ? "near" : ""}`}>
                {annTitle.length}/60
              </span>
            </div>
            <input
              type="text"
              value={annTitle}
              onChange={(e) => setAnnTitle(e.target.value)}
              placeholder="Announcement title (max 60)"
              maxLength={60}
              className="h-9 w-full rounded-md border border-[var(--rule)] bg-[var(--canvas)] px-3 text-xs"
            />
            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="text-[11px] font-medium text-[var(--muted)]">Message</span>
              <span className={`v2-char-count ${annBody.length >= 192 ? "near" : ""}`}>
                {annBody.length}/240
              </span>
            </div>
            <textarea
              value={annBody}
              onChange={(e) => setAnnBody(e.target.value)}
              placeholder="Short announcement body (max 240)"
              maxLength={240}
              rows={2}
              className="w-full rounded-md border border-[var(--rule)] bg-[var(--canvas)] p-2 text-xs"
            />
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={annType}
                onChange={(e) => setAnnType(e.target.value as "update" | "issue")}
                aria-label="Announcement kind"
                className="h-8 rounded-md border border-[var(--rule)] bg-[var(--canvas)] px-2 text-xs"
              >
                <option value="update">update</option>
                <option value="issue">issue</option>
              </select>
              <select
                value={annAudience}
                onChange={(e) => setAnnAudience(e.target.value as "beta" | "everyone")}
                aria-label="Announcement audience"
                className="h-8 rounded-md border border-[var(--rule)] bg-[var(--canvas)] px-2 text-xs"
              >
                <option value="beta">beta</option>
                <option value="everyone">everyone</option>
              </select>
              {!editingAnnId && (
                <select
                  value={annState}
                  onChange={(e) => setAnnState(e.target.value as "draft" | "live")}
                  aria-label="Initial state"
                  className="h-8 rounded-md border border-[var(--rule)] bg-[var(--canvas)] px-2 text-xs"
                >
                  <option value="draft">Save as draft</option>
                  <option value="live">Publish live</option>
                </select>
              )}
              <button type="submit" className="h-8 rounded-md bg-[var(--accent)] px-4 text-xs font-medium text-[var(--on-accent)]">
                {editingAnnId ? "Update draft" : annState === "live" ? "Publish" : "Save draft"}
              </button>
              {editingAnnId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingAnnId(null);
                    setAnnTitle("");
                    setAnnBody("");
                  }}
                  className="h-8 rounded-md border border-[var(--rule)] px-3 text-xs hover:bg-[var(--sunken)]"
                >
                  Cancel
                </button>
              )}
            </div>
          </form>
          <ul className="v2-glass-card divide-y divide-[var(--rule)] p-0 text-xs">
            {(data?.announcements || []).length === 0 ? (
              <li className="p-4 text-[var(--muted)]">No announcements yet.</li>
            ) : (
              data!.announcements.map((a) => (
                <li key={a.id} className="space-y-1.5 px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold">{a.title}</span>
                      <span className="text-[11px] text-[var(--muted)]">
                        {a.kind} · {a.audience}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`admin-badge ${
                          a.state === "live"
                            ? "admin-badge-good"
                            : a.state === "ended"
                              ? "admin-badge-neutral"
                              : "admin-badge-warn"
                        }`}
                      >
                        {a.state}
                      </span>
                      {a.state === "draft" && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingAnnId(a.id);
                              setAnnTitle(a.title);
                              setAnnBody(a.body);
                              setAnnType(a.kind);
                              setAnnAudience(a.audience);
                            }}
                            className="rounded border border-[var(--rule)] px-2 py-0.5 hover:bg-[var(--sunken)]"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              post({ kind: "announcement_state", id: a.id, state: "live" }, "Announcement published")
                            }
                            className="rounded border border-[var(--rule)] px-2 py-0.5 hover:bg-[var(--sunken)]"
                          >
                            Publish
                          </button>
                          <button
                            type="button"
                            aria-label={`Delete draft ${a.title}`}
                            onClick={() =>
                              post({ kind: "announcement_delete", id: a.id }, "Draft deleted")
                            }
                            className="rounded border border-[var(--rule)] p-1 text-[var(--muted)] hover:text-[var(--bad)]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                      {(a.state === "draft" || a.state === "live") && (
                        <button
                          type="button"
                          onClick={() =>
                            post({ kind: "announcement_state", id: a.id, state: "ended" }, "Announcement ended")
                          }
                          className="rounded border border-[var(--rule)] px-2 py-0.5 hover:bg-[var(--sunken)]"
                        >
                          End
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="text-[var(--muted)]">{a.body}</p>
                </li>
              ))
            )}
          </ul>
        </div>
      )}

      {data !== null && tab === "incidents" && (
        <div className="space-y-4">
          <div className="v2-glass-card grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div>
              <p className="text-[11px] font-semibold text-[var(--bad)]">SEV-1 · Critical</p>
              <p className="mt-0.5 text-[11px] text-[var(--muted)]">Auth/vault outage. Acknowledge within 15m; update every 30m.</p>
            </div>
            <div>
              <p className="text-[11px] font-semibold text-[var(--warn)]">SEV-2 · High</p>
              <p className="mt-0.5 text-[11px] text-[var(--muted)]">Degraded sync or metadata. Update within 1h.</p>
            </div>
            <div>
              <p className="text-[11px] font-semibold text-[var(--ink)]">SEV-3 · Moderate</p>
              <p className="mt-0.5 text-[11px] text-[var(--muted)]">Localized UI or non-blocking defect. Track to next deploy.</p>
            </div>
          </div>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!incTitle.trim() || !incImpact.trim()) return;
              const ok = await post(
                { kind: "incident", title: incTitle.trim(), impact: incImpact.trim(), severity: incSeverity },
                `SEV-${incSeverity} incident opened`
              );
              if (ok) {
                setIncTitle("");
                setIncImpact("");
              }
            }}
            className="v2-glass-card space-y-2"
          >
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={incTitle}
                onChange={(e) => setIncTitle(e.target.value)}
                placeholder="Incident title"
                className="h-9 min-w-[200px] flex-1 rounded-md border border-[var(--rule)] bg-[var(--canvas)] px-3 text-xs"
              />
              <select
                value={incSeverity}
                onChange={(e) => setIncSeverity(Number(e.target.value) as 1 | 2 | 3)}
                aria-label="Incident severity"
                className="h-9 rounded-md border border-[var(--rule)] bg-[var(--canvas)] px-2.5 text-xs"
              >
                <option value={1}>SEV-1 (Critical)</option>
                <option value={2}>SEV-2 (High)</option>
                <option value={3}>SEV-3 (Moderate)</option>
              </select>
            </div>
            <input
              type="text"
              value={incImpact}
              onChange={(e) => setIncImpact(e.target.value)}
              placeholder="Affected scope / impact"
              className="h-9 w-full rounded-md border border-[var(--rule)] bg-[var(--canvas)] px-3 text-xs"
            />
            <button type="submit" className="rounded-md bg-[var(--accent)] px-4 py-1.5 text-xs font-medium text-[var(--on-accent)]">
              Open SEV-{incSeverity} incident
            </button>
          </form>
          <ul className="v2-glass-card divide-y divide-[var(--rule)] p-0 text-xs">
            {(data?.incidents || []).length === 0 ? (
              <li className="p-4 text-[var(--muted)]">No incidents recorded.</li>
            ) : (
              data!.incidents.map((inc) => {
                const nextPhase = PHASES[PHASES.indexOf(inc.phase) + 1];
                const updates = (data?.incidentUpdates || []).filter(
                  (u) => u.incident_id === inc.id
                );
                const draft = updateDrafts[inc.id] || "";
                return (
                  <li key={inc.id} className="space-y-3 px-4 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <p className="font-semibold">
                          SEV-{inc.severity} · {inc.title}
                        </p>
                        <p className="text-[var(--muted)]">{inc.impact}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        {nextPhase && (
                          <button
                            type="button"
                            onClick={() =>
                              post(
                                { kind: "incident_phase", id: inc.id, phase: nextPhase },
                                `Moved to ${nextPhase}`
                              )
                            }
                            className="v2-btn ghost"
                          >
                            Mark as {nextPhase}
                          </button>
                        )}
                      </div>
                    </div>

                    <IncidentPhases phase={inc.phase} />

                    {updates.length > 0 && (
                      <ul className="space-y-1 border-l-2 border-[var(--rule)] pl-3 text-[11px] text-[var(--muted)]">
                        {updates.map((u) => (
                          <li key={u.id}>
                            <span className="font-mono">{u.created_at.slice(0, 16).replace("T", " ")}</span>
                            {" — "}
                            <span className="text-[var(--ink)]">{u.body}</span>
                          </li>
                        ))}
                      </ul>
                    )}

                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        if (!draft.trim()) return;
                        const ok = await post(
                          { kind: "incident_update", incidentId: inc.id, body: draft.trim() },
                          "Incident update posted."
                        );
                        if (ok) {
                          setUpdateDrafts((prev) => ({ ...prev, [inc.id]: "" }));
                        }
                      }}
                      className="flex gap-2"
                    >
                      <input
                        type="text"
                        value={draft}
                        onChange={(e) =>
                          setUpdateDrafts((prev) => ({ ...prev, [inc.id]: e.target.value }))
                        }
                        placeholder="Add timeline update..."
                        maxLength={1000}
                        className="h-8 flex-1 rounded border border-[var(--rule)] bg-[var(--canvas)] px-2.5 text-xs"
                      />
                      <button
                        type="submit"
                        className="h-8 rounded border border-[var(--rule)] px-3 text-xs hover:bg-[var(--sunken)]"
                      >
                        Post update
                      </button>
                    </form>
                  </li>
                );
              })
            )}
          </ul>
        </div>
      )}

      {data !== null && tab === "release" && (
        <div className="space-y-4">
          {data?.releaseReadiness && (
            <div
              role="status"
              className={`rounded-xl border px-4 py-3 text-xs ${
                data.releaseReadiness.ready
                  ? "border-[color:color-mix(in_srgb,var(--good)_30%,transparent)] bg-[var(--good-bg)] text-[var(--good)]"
                  : "border-[color:color-mix(in_srgb,var(--warn)_30%,transparent)] bg-[var(--warn-bg)] text-[var(--warn)]"
              }`}
            >
              <span className="font-semibold">
                {data.releaseReadiness.ready ? "Release Ready" : "Release Not Ready"}
              </span>{" "}
              · {data.releaseReadiness.passedRequired}/{data.releaseReadiness.totalRequired} required checks passed
              {data.releaseReadiness.failedCount > 0 && ` · ${data.releaseReadiness.failedCount} failed`}
            </div>
          )}
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!checkId.trim()) return;
              const ok = await post(
                { kind: "release_check", id: checkId.trim(), state: checkState },
                `Release check recorded as ${checkState}`
              );
              if (ok) setCheckId("");
            }}
            className="flex flex-wrap gap-2"
          >
            <input
              type="text"
              value={checkId}
              onChange={(e) => setCheckId(e.target.value)}
              placeholder="e.g. SMK-01"
              className="h-9 min-w-[180px] flex-1 rounded-md border border-[var(--rule)] bg-[var(--surface)] px-3 text-xs"
            />
            <select
              value={checkState}
              onChange={(e) => setCheckState(e.target.value as "pass" | "fail" | "todo")}
              aria-label="Release check state"
              className="h-9 rounded-md border border-[var(--rule)] bg-[var(--surface)] px-2.5 text-xs"
            >
              <option value="pass">pass</option>
              <option value="fail">fail</option>
              <option value="todo">todo</option>
            </select>
            <button type="submit" className="h-9 rounded-md bg-[var(--accent)] px-4 text-xs font-medium text-[var(--on-accent)]">
              Record check
            </button>
          </form>
          <ul className="v2-glass-card divide-y divide-[var(--rule)] p-0 text-xs">
            {(data?.releaseChecks || []).length === 0 ? (
              <li className="p-4 text-[var(--muted)]">No release checks recorded yet.</li>
            ) : (
              data!.releaseChecks.map((rc) => (
                <li key={rc.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                  <code className="font-mono">{rc.id}</code>
                  <div className="flex items-center gap-2">
                    <span className={`admin-badge ${rc.state === "pass" ? "admin-badge-good" : rc.state === "fail" ? "admin-badge-bad" : "admin-badge-neutral"}`}>
                      {rc.state}
                    </span>
                    {(["pass", "fail", "todo"] as const)
                      .filter((s) => s !== rc.state)
                      .map((s) => (
                        <button
                          key={s}
                          type="button"
                          onClick={() =>
                            post(
                              { kind: "release_check", id: rc.id, state: s },
                              `${rc.id} marked ${s}`,
                              () =>
                                void post(
                                  { kind: "release_check", id: rc.id, state: rc.state },
                                  `${rc.id} put back to ${rc.state}`
                                )
                            )
                          }
                          className="rounded border border-[var(--rule)] px-2 py-0.5 capitalize hover:bg-[var(--sunken)]"
                        >
                          {s === "todo" ? "Reset" : s}
                        </button>
                      ))}
                  </div>
                </li>
              ))
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
