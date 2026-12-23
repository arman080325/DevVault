"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AlertCircle, Download } from "lucide-react";

interface AuditEntry {
  id: number;
  actor_name: string;
  area: string;
  action: string;
  target_id: string | null;
  created_at: string;
}

export default function AdminAuditPage() {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [migrationPending, setMigrationPending] = useState(false);
  const [area, setArea] = useState("all");
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    const params = new URLSearchParams();
    if (area !== "all") params.set("area", area);
    if (q.trim()) params.set("q", q.trim());
    fetch(`/api/admin/audit?${params.toString()}`, {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (res) => {
        if (!res.ok) throw new Error("Unable to load audit log.");
        return res.json();
      })
      .then((json) => {
        setEntries(json.entries || []);
        setMigrationPending(Boolean(json.migrationPending));
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load."));
  }, [area, q]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1
            className="text-3xl font-medium tracking-tight text-[var(--ink)]"
            style={{ fontFamily: "var(--font-serif)" }}
          >
            Audit log
          </h1>
          <p className="mt-1 text-sm text-[var(--muted)]">
            Append-only log of administrative actions. Updates and deletes are revoked at the database layer.
          </p>
        </div>
        <a
          href="/api/admin/export?entity=audit"
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--rule)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] hover:bg-[var(--sunken)]"
        >
          <Download className="h-3.5 w-3.5" />
          Export CSV
        </a>
      </div>

      {migrationPending && (
        <div role="status" className="rounded-lg border border-[var(--warn)]/30 bg-[var(--warn-bg)] px-4 py-3 text-xs text-[var(--warn)]">
          The <code className="font-mono">public.admin_audit_log</code> migration has not been applied yet on this database. Apply <code className="font-mono">20261223000000_create_admin_console_foundation.sql</code> to enable persistent audit history.
        </div>
      )}

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-[var(--bad)]/30 bg-[var(--bad-bg)] px-3 py-2 text-xs text-[var(--bad)]">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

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

      <div className="overflow-x-auto rounded-xl border border-[var(--rule)] bg-[var(--surface)]">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[var(--rule)] bg-[var(--sunken)]/50 text-[var(--muted)]">
            <tr>
              <th className="px-4 py-2.5 font-medium">When</th>
              <th className="px-4 py-2.5 font-medium">Actor</th>
              <th className="px-4 py-2.5 font-medium">Area</th>
              <th className="px-4 py-2.5 font-medium">Action</th>
              <th className="px-4 py-2.5 font-medium">Target</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--rule)]">
            {entries.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-[var(--muted)]">
                  No audit entries recorded yet.
                </td>
              </tr>
            ) : (
              entries.map((e) => (
                <tr key={e.id} className="hover:bg-[var(--sunken)]/30">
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
    </div>
  );
}

