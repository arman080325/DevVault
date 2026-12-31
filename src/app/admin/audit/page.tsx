"use client";

import React, { useCallback, useEffect, useState } from "react";
import { ErrorNote, loadErrorText } from "@/components/admin/admin-page";
import { Download } from "lucide-react";

interface AuditEntry {
  id: number;
  actor_name: string;
  area: string;
  action: string;
  target_id: string | null;
  created_at: string;
}

export default function AdminAuditPage() {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [total, setTotal] = useState(0);
  const [migrationPending, setMigrationPending] = useState(false);
  const [area, setArea] = useState("all");
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback((signal: AbortSignal) => {
    const params = new URLSearchParams();
    if (area !== "all") params.set("area", area);
    if (q.trim()) params.set("q", q.trim());
    fetch(`/api/admin/audit?${params.toString()}`, {
      credentials: "same-origin",
      cache: "no-store",
      signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error("Unable to load audit log.");
        return res.json();
      })
      .then((json) => {
        setEntries(json.entries || []);
        setTotal(json.total ?? 0);
        setMigrationPending(Boolean(json.migrationPending));
        setError(null);
      })
      .catch((err) => {
        if (signal.aborted) return;
        setError(loadErrorText(err, "Failed to load."));
      });
  }, [area, q]);

  // Waits for a pause in typing, and drops an answer that a newer search replaced.
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => load(controller.signal), q ? 200 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [load, q]);

  return (
    <div className="space-y-5">
      <div className="v2-head">
        <div>
          <h1>Audit log</h1>
          <p>
            Append-only log of administrative actions. Updates and deletes are revoked at the database layer.
          </p>
        </div>
        <a
          href="/api/admin/export?entity=audit"
          className="v2-btn ghost"
        >
          <Download className="h-3.5 w-3.5" />
          Export CSV
        </a>
      </div>

      {migrationPending && (
        <div role="status" className="rounded-lg border border-[color:color-mix(in_srgb,var(--warn)_30%,transparent)] bg-[var(--warn-bg)] px-4 py-3 text-xs text-[var(--warn)]">
          The <code className="font-mono">public.admin_audit_log</code> migration has not been applied yet on this database. Apply <code className="font-mono">20261223000000_create_admin_console_foundation.sql</code> to enable persistent audit history.
        </div>
      )}

      <ErrorNote message={error} onRetry={() => load(new AbortController().signal)} />

      <div className="flex flex-wrap gap-2">
        <input
          type="text"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search actor, action, or target..."
          className="h-9 min-w-[200px] flex-1 rounded-md border border-[var(--rule)] bg-[var(--surface)] px-3 text-xs"
        />
        <select
          value={area}
          onChange={(e) => setArea(e.target.value)}
          aria-label="Filter by area"
          className="h-9 rounded-md border border-[var(--rule)] bg-[var(--surface)] px-2.5 text-xs"
        >
          <option value="all">All areas</option>
          {["feedback", "testers", "users", "access", "overview", "export", "system"].map(
            (a) => (
              <option key={a} value={a}>
                {a}
              </option>
            )
          )}
        </select>
      </div>

      <div className="v2-glass-card overflow-x-auto p-0">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[var(--rule)] bg-[color:color-mix(in_srgb,var(--sunken)_50%,transparent)] text-[var(--muted)]">
            <tr>
              <th className="px-4 py-2.5 font-medium">When</th>
              <th className="px-4 py-2.5 font-medium">Actor</th>
              <th className="px-4 py-2.5 font-medium">Area</th>
              <th className="px-4 py-2.5 font-medium">Action</th>
              <th className="px-4 py-2.5 font-medium">Target</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--rule)]">
            {entries === null ? (
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-[var(--muted)]">
                  {error ? "The log could not be loaded." : "Loading the log…"}
                </td>
              </tr>
            ) : entries.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-[var(--muted)]">
                  {q.trim() || area !== "all"
                    ? "No actions match. Try another area or search."
                    : "No audit entries recorded yet."}
                </td>
              </tr>
            ) : (
              entries.map((e) => (
                <tr key={e.id} className="hover:bg-[color:color-mix(in_srgb,var(--sunken)_30%,transparent)]">
                  <td className="px-4 py-2.5 font-mono text-[var(--muted)]">
                    {e.created_at.slice(0, 19).replace("T", " ")}
                  </td>
                  <td className="px-4 py-2.5 font-medium text-[var(--ink)]">{e.actor_name}</td>
                  <td className="px-4 py-2.5">
                    <span className="admin-badge admin-badge-neutral">{e.area}</span>
                  </td>
                  <td className="px-4 py-2.5 text-[var(--ink)]">{e.action}</td>
                  <td className="px-4 py-2.5 font-mono text-[var(--muted)]">
                    {e.target_id || "—"}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {entries !== null && total > entries.length && (
        <p className="text-xs text-[var(--muted)]">
          Showing the newest {entries.length} of {total.toLocaleString()}. Search and Export CSV cover all of them.
        </p>
      )}
    </div>
  );
}
