"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Download, UserPlus } from "lucide-react";
import { CountUp, FlipGroup } from "@/components/admin/admin-effects";
import { useAdminToast } from "@/components/admin/admin-toast";

interface TesterRow {
  id: string;
  email: string;
  status: "invited" | "active" | "revoked";
  cohort: string | null;
  notes: string | null;
  resource_count: number;
  feedback_count: number;
  invited_at: string;
  activated_at: string | null;
  revoked_at: string | null;
}

export default function AdminTestersPage() {
  const [items, setItems] = useState<TesterRow[]>([]);
  const [statusFilter, setStatusFilter] = useState("all");
  const [q, setQ] = useState("");
  const [email, setEmail] = useState("");
  const [cohort, setCohort] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const toast = useAdminToast();

  const load = useCallback(() => {
    const params = new URLSearchParams();
    if (statusFilter !== "all") params.set("status", statusFilter);
    if (q.trim()) params.set("q", q.trim());
    fetch(`/api/admin/testers?${params.toString()}`, {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (res) => {
        if (!res.ok) throw new Error("Unable to load beta testers.");
        return res.json();
      })
      .then((json) => setItems(json.items || []))
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load."))
      .finally(() => setLoaded(true));
  }, [statusFilter, q]);

  useEffect(() => {
    load();
  }, [load]);

  // Undo can run after the filters changed, so it always reloads with the latest ones.
  const loadRef = useRef(load);
  loadRef.current = load;

  const inviteTester = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/testers", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: email.trim(),
          cohort: cohort.trim() || null,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setError(json?.message || "Unable to record invitation.");
        return;
      }
      setEmail("");
      setCohort("");
      toast(json?.notice || "Invitation recorded");
      load();
    } finally {
      setSaving(false);
    }
  };

  const actOnTester = async (
    id: string,
    action: "revoke" | "restore",
    isUndo = false
  ): Promise<void> => {
    setError(null);
    const res = await fetch(`/api/admin/testers/${id}`, {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      setError(json?.message || "Action failed.");
      if (isUndo) toast("Undo did not go through");
      return;
    }
    toast(
      action === "revoke" ? "Beta access revoked" : "Beta access restored",
      isUndo
        ? undefined
        : () => actOnTester(id, action === "revoke" ? "restore" : "revoke", true)
    );
    loadRef.current();
  };

  const invitedCount = items.filter((t) => t.status === "invited").length;
  const activeCount = items.filter((t) => t.status === "active").length;
  const engagedCount = items.filter((t) => t.resource_count > 0).length;
  const revokedCount = items.filter((t) => t.status === "revoked").length;

  return (
    <div className="space-y-5">
      <div className="v2-head">
        <div>
          <h1>Beta testers</h1>
          <p>
            Manage beta invitations, Resend invitation emails, and activation status.
          </p>
        </div>
        <a
          href="/api/admin/export?entity=testers"
          className="v2-btn ghost"
        >
          <Download className="h-3.5 w-3.5" />
          Export CSV
        </a>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="v2-glass-card">
          <p className="text-[11px] font-medium text-[var(--muted)]">Invited</p>
          <p className="mt-1 font-mono text-xl font-medium text-[var(--ink)]">
            {loaded ? <CountUp value={invitedCount} /> : "–"}
          </p>
        </div>
        <div className="v2-glass-card">
          <p className="text-[11px] font-medium text-[var(--muted)]">Active</p>
          <p className="mt-1 font-mono text-xl font-medium text-[var(--ink)]">
            {loaded ? <CountUp value={activeCount} /> : "–"}
          </p>
        </div>
        <div className="v2-glass-card">
          <p className="text-[11px] font-medium text-[var(--muted)]">Saved 1+ links</p>
          <p className="mt-1 font-mono text-xl font-medium text-[var(--ink)]">
            {loaded ? <CountUp value={engagedCount} /> : "–"}
          </p>
        </div>
        <div className="v2-glass-card">
          <p className="text-[11px] font-medium text-[var(--muted)]">Revoked</p>
          <p className="mt-1 font-mono text-xl font-medium text-[var(--ink)]">
            {loaded ? <CountUp value={revokedCount} /> : "–"}
          </p>
        </div>
      </div>

      <form
        onSubmit={inviteTester}
        className="v2-glass-card flex flex-wrap items-end gap-2"
      >
        <label className="min-w-[220px] flex-1 space-y-1 text-xs">
          <span className="font-medium text-[var(--muted)]">Email to invite</span>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="tester@example.com"
            className="h-9 w-full rounded-md border border-[var(--rule)] bg-[var(--canvas)] px-3 text-xs outline-none focus:border-[var(--accent)]"
          />
        </label>
        <label className="w-40 space-y-1 text-xs">
          <span className="font-medium text-[var(--muted)]">Cohort (optional)</span>
          <input
            type="text"
            value={cohort}
            onChange={(e) => setCohort(e.target.value)}
            placeholder="wave-1"
            className="h-9 w-full rounded-md border border-[var(--rule)] bg-[var(--canvas)] px-3 text-xs outline-none focus:border-[var(--accent)]"
          />
        </label>
        <button
          type="submit"
          disabled={saving}
          className="v2-btn main h-9"
        >
          <UserPlus className="h-3.5 w-3.5" />
          Record invite
        </button>
      </form>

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
          placeholder="Search email or cohort..."
          className="h-9 min-w-[200px] flex-1 rounded-md border border-[var(--rule)] bg-[var(--surface)] px-3 text-xs"
        />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          aria-label="Filter tester status"
          className="h-9 rounded-md border border-[var(--rule)] bg-[var(--surface)] px-2.5 text-xs"
        >
          <option value="all">All statuses</option>
          <option value="invited">Invited</option>
          <option value="active">Active</option>
          <option value="revoked">Revoked</option>
        </select>
      </div>

      <div className="v2-glass-card overflow-x-auto p-0">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[var(--rule)] bg-[var(--sunken)]/50 text-[var(--muted)]">
            <tr>
              <th className="px-4 py-2.5 font-medium">Email</th>
              <th className="px-4 py-2.5 font-medium">Status</th>
              <th className="px-4 py-2.5 font-medium">Cohort</th>
              <th className="px-4 py-2.5 font-medium">Links</th>
              <th className="px-4 py-2.5 font-medium">Reports</th>
              <th className="px-4 py-2.5 font-medium">Invited</th>
              <th className="px-4 py-2.5 font-medium text-right">Action</th>
            </tr>
          </thead>
          <FlipGroup as="tbody" className="divide-y divide-[var(--rule)]">
            {items.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-6 text-center text-[var(--muted)]">
                  No beta testers found.
                </td>
              </tr>
            ) : (
              items.map((t) => (
                <tr key={t.id} data-flip={t.id} className="hover:bg-[var(--sunken)]/30">
                  <td className="px-4 py-2.5 font-medium text-[var(--ink)]">{t.email}</td>
                  <td className="px-4 py-2.5">
                    <span
                      className={`admin-badge ${
                        t.status === "active"
                          ? "admin-badge-good"
                          : t.status === "revoked"
                            ? "admin-badge-bad"
                            : "admin-badge-warn"
                      }`}
                    >
                      {t.status}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-[var(--muted)]">{t.cohort || "—"}</td>
                  <td className="px-4 py-2.5 font-mono">{t.resource_count}</td>
                  <td className="px-4 py-2.5 font-mono">{t.feedback_count}</td>
                  <td className="px-4 py-2.5 font-mono text-[var(--muted)]">
                    {t.invited_at.slice(0, 10)}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    {t.status === "revoked" ? (
                      <button
                        type="button"
                        onClick={() => actOnTester(t.id, "restore")}
                        className="rounded border border-[var(--rule)] px-2.5 py-1 text-xs font-medium hover:bg-[var(--sunken)]"
                      >
                        Restore
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => actOnTester(t.id, "revoke")}
                        className="rounded border border-[var(--bad)]/40 px-2.5 py-1 text-xs font-medium text-[var(--bad)] hover:bg-[var(--bad-bg)]"
                      >
                        Revoke
                      </button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </FlipGroup>
        </table>
      </div>
    </div>
  );
}
