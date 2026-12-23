"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AlertCircle } from "lucide-react";

interface OpsState {
  migrationPending: boolean;
  flags: Array<{ id: string; enabled: boolean; percent: number; audience: string }>;
  announcements: Array<{ id: string; title: string; body: string; kind: string; audience: string; state: string }>;
  incidents: Array<{ id: number; title: string; impact: string; severity: number; phase: string }>;
  releaseChecks: Array<{ id: string; state: string }>;
}

const PHASES = ["detected", "contained", "fixed", "reviewed"] as const;

export default function AdminOperationsPage() {
  const [data, setData] = useState<OpsState | null>(null);
  const [tab, setTab] = useState<"flags" | "announcements" | "incidents" | "release">("flags");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [flagId, setFlagId] = useState("");
  const [annTitle, setAnnTitle] = useState("");
  const [annBody, setAnnBody] = useState("");
  const [incTitle, setIncTitle] = useState("");
  const [incImpact, setIncImpact] = useState("");
  const [checkId, setCheckId] = useState("");

  const load = useCallback(() => {
    fetch("/api/admin/operations", { credentials: "same-origin", cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error("Unable to load operations data.");
        return res.json() as Promise<OpsState>;
      })
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load."));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const post = async (payload: Record<string, unknown>, okMsg: string) => {
    setError(null);
    setNotice(null);
    const res = await fetch("/api/admin/operations", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      setError(json?.message || "Operation failed.");
      return false;
    }
    setNotice(okMsg);
    load();
    return true;
  };

  return (
    <div className="space-y-5">
      <div>
        <h1
          className="text-3xl font-medium tracking-tight text-[var(--ink)]"
          style={{ fontFamily: "var(--font-serif)" }}
        >
          Operations
        </h1>
        <p className="mt-1 text-sm text-[var(--muted)]">
          Feature flags, announcements, incident tracking (one-phase transitions), and release checks.
        </p>
      </div>

      {data?.migrationPending && (
        <div role="status" className="rounded-lg border border-[var(--warn)]/30 bg-[var(--warn-bg)] px-4 py-3 text-xs text-[var(--warn)]">
          Operations tables are not yet applied on this database. Apply <code className="font-mono">20261223010000_create_admin_operations.sql</code> to persist flags, announcements, incidents, and release checks.
        </div>
      )}

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-[var(--bad)]/30 bg-[var(--bad-bg)] px-3 py-2 text-xs text-[var(--bad)]">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-lg border border-[var(--good)]/30 bg-[var(--good-bg)] px-3 py-2 text-xs text-[var(--good)]">
          {notice}
        </div>
      )}

      <div className="inline-flex flex-wrap rounded-lg border border-[var(--rule)] bg-[var(--surface)] p-1 text-xs">
        {(["flags", "announcements", "incidents", "release"] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`rounded-md px-3 py-1.5 font-medium capitalize ${
              tab === t
                ? "bg-[var(--accent)] text-[var(--on-accent)]"
                : "text-[var(--muted)]"
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      {tab === "flags" && (
        <div className="space-y-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!flagId.trim()) return;
              const ok = await post(
                { kind: "flag", id: flagId.trim(), enabled: true, percent: 100, audience: "beta" },
                "Feature flag saved."
              );
              if (ok) setFlagId("");
            }}
            className="flex gap-2"
          >
            <input
              type="text"
              value={flagId}
              onChange={(e) => setFlagId(e.target.value)}
              placeholder="flag-key"
              className="h-9 flex-1 rounded-md border border-[var(--rule)] bg-[var(--surface)] px-3 text-xs"
            />
            <button type="submit" className="rounded-md bg-[var(--accent)] px-4 text-xs font-medium text-[var(--on-accent)]">
              Add flag
            </button>
          </form>
          <div className="overflow-hidden rounded-xl border border-[var(--rule)] bg-[var(--surface)]">
            <ul className="divide-y divide-[var(--rule)] text-xs">
              {(data?.flags || []).length === 0 ? (
                <li className="p-4 text-[var(--muted)]">No feature flags defined yet.</li>
              ) : (
                data!.flags.map((f) => (
                  <li key={f.id} className="flex items-center justify-between px-4 py-3">
                    <div>
                      <code className="font-mono font-medium">{f.id}</code>
                      <p className="text-[11px] text-[var(--muted)]">
                        {f.audience} · {f.percent}%
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        post(
                          { kind: "flag", id: f.id, enabled: !f.enabled, percent: f.percent, audience: f.audience },
                          `${f.id} ${f.enabled ? "disabled" : "enabled"}.`
                        )
                      }
                      className={`admin-badge ${f.enabled ? "admin-badge-good" : "admin-badge-neutral"}`}
                    >
                      {f.enabled ? "Enabled" : "Disabled"}
                    </button>
                  </li>
                ))
              )}
            </ul>
          </div>
        </div>
      )}

      {tab === "announcements" && (
        <div className="space-y-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!annTitle.trim() || !annBody.trim()) return;
              const ok = await post(
                { kind: "announcement", title: annTitle.trim(), body: annBody.trim(), type: "update", audience: "beta", state: "draft" },
                "Announcement draft created."
              );
              if (ok) {
                setAnnTitle("");
                setAnnBody("");
              }
            }}
            className="space-y-2 rounded-xl border border-[var(--rule)] bg-[var(--surface)] p-4"
          >
            <input
              type="text"
              value={annTitle}
              onChange={(e) => setAnnTitle(e.target.value)}
              placeholder="Announcement title (max 60)"
              maxLength={60}
              className="h-9 w-full rounded-md border border-[var(--rule)] bg-[var(--canvas)] px-3 text-xs"
            />
            <textarea
              value={annBody}
              onChange={(e) => setAnnBody(e.target.value)}
              placeholder="Short announcement body (max 240)"
              maxLength={240}
              rows={2}
              className="w-full rounded-md border border-[var(--rule)] bg-[var(--canvas)] p-2 text-xs"
            />
            <button type="submit" className="rounded-md bg-[var(--accent)] px-4 py-1.5 text-xs font-medium text-[var(--on-accent)]">
              Save draft
            </button>
          </form>
          <ul className="divide-y divide-[var(--rule)] rounded-xl border border-[var(--rule)] bg-[var(--surface)] text-xs">
            {(data?.announcements || []).length === 0 ? (
              <li className="p-4 text-[var(--muted)]">No announcements yet.</li>
            ) : (
              data!.announcements.map((a) => (
                <li key={a.id} className="px-4 py-3">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">{a.title}</span>
                    <span className="admin-badge admin-badge-neutral">{a.state}</span>
                  </div>
                  <p className="mt-1 text-[var(--muted)]">{a.body}</p>
                </li>
              ))
            )}
          </ul>
        </div>
      )}

      {tab === "incidents" && (
        <div className="space-y-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!incTitle.trim() || !incImpact.trim()) return;
              const ok = await post(
                { kind: "incident", title: incTitle.trim(), impact: incImpact.trim(), severity: 2 },
                "Incident opened."
              );
              if (ok) {
                setIncTitle("");
                setIncImpact("");
              }
            }}
            className="space-y-2 rounded-xl border border-[var(--rule)] bg-[var(--surface)] p-4"
          >
            <input
              type="text"
              value={incTitle}
              onChange={(e) => setIncTitle(e.target.value)}
              placeholder="Incident title"
              className="h-9 w-full rounded-md border border-[var(--rule)] bg-[var(--canvas)] px-3 text-xs"
            />
            <input
              type="text"
              value={incImpact}
              onChange={(e) => setIncImpact(e.target.value)}
              placeholder="Affected scope / impact"
              className="h-9 w-full rounded-md border border-[var(--rule)] bg-[var(--canvas)] px-3 text-xs"
            />
            <button type="submit" className="rounded-md bg-[var(--accent)] px-4 py-1.5 text-xs font-medium text-[var(--on-accent)]">
              Open SEV-2 incident
            </button>
          </form>
          <ul className="divide-y divide-[var(--rule)] rounded-xl border border-[var(--rule)] bg-[var(--surface)] text-xs">
            {(data?.incidents || []).length === 0 ? (
              <li className="p-4 text-[var(--muted)]">No incidents recorded.</li>
            ) : (
              data!.incidents.map((inc) => {
                const nextPhase = PHASES[PHASES.indexOf(inc.phase as (typeof PHASES)[number]) + 1];
                return (
                  <li key={inc.id} className="flex items-center justify-between gap-3 px-4 py-3">
                    <div>
                      <p className="font-semibold">
                        SEV-{inc.severity} · {inc.title}
                      </p>
                      <p className="text-[var(--muted)]">{inc.impact}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="admin-badge admin-badge-warn">{inc.phase}</span>
                      {nextPhase && (
                        <button
                          type="button"
                          onClick={() =>
                            post(
                              { kind: "incident_phase", id: inc.id, phase: nextPhase },
                              `Moved to ${nextPhase}.`
                            )
                          }
                          className="rounded border border-[var(--rule)] px-2.5 py-1 hover:bg-[var(--sunken)]"
                        >
                          → {nextPhase}
                        </button>
                      )}
                    </div>
                  </li>
                );
              })
            )}
          </ul>
        </div>
      )}

      {tab === "release" && (
        <div className="space-y-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!checkId.trim()) return;
              const ok = await post(
                { kind: "release_check", id: checkId.trim(), state: "pass" },
                "Release check recorded."
              );
              if (ok) setCheckId("");
            }}
            className="flex gap-2"
          >
            <input
              type="text"
              value={checkId}
              onChange={(e) => setCheckId(e.target.value)}
              placeholder="e.g. SMK-01"
              className="h-9 flex-1 rounded-md border border-[var(--rule)] bg-[var(--surface)] px-3 text-xs"
            />
            <button type="submit" className="rounded-md bg-[var(--accent)] px-4 text-xs font-medium text-[var(--on-accent)]">
              Record pass
            </button>
          </form>
          <ul className="divide-y divide-[var(--rule)] rounded-xl border border-[var(--rule)] bg-[var(--surface)] text-xs">
            {(data?.releaseChecks || []).length === 0 ? (
              <li className="p-4 text-[var(--muted)]">No release checks recorded yet.</li>
            ) : (
              data!.releaseChecks.map((rc) => (
                <li key={rc.id} className="flex items-center justify-between px-4 py-2.5">
                  <code className="font-mono">{rc.id}</code>
                  <span className={`admin-badge ${rc.state === "pass" ? "admin-badge-good" : rc.state === "fail" ? "admin-badge-bad" : "admin-badge-neutral"}`}>
                    {rc.state}
                  </span>
                </li>
              ))
            )}
          </ul>
        </div>
      )}
    </div>
  );
}

