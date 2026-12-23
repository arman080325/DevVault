"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AlertCircle, ShieldCheck } from "lucide-react";

interface UserRow {
  id: string;
  full_name: string | null;
  email: string | null;
  is_admin: boolean;
}

export default function AdminAccessPage() {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    fetch("/api/admin/users", { credentials: "same-origin", cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error("Unable to load access list.");
        return res.json();
      })
      .then((json) => setUsers(json.items || []))
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load."));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const changeRole = async (userId: string, action: "grant" | "revoke") => {
    setError(null);
    setNotice(null);
    const res = await fetch("/api/admin/access", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId, action }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      setError(json?.message || "Unable to update role.");
      return;
    }
    setNotice(
      action === "grant"
        ? "Administrator role granted and logged."
        : "Administrator role revoked and logged."
    );
    load();
  };

  const admins = users.filter((u) => u.is_admin);
  const members = users.filter((u) => !u.is_admin);

  return (
    <div className="space-y-5">
      <div>
        <h1
          className="text-3xl font-medium tracking-tight text-[var(--ink)]"
          style={{ fontFamily: "var(--font-serif)" }}
        >
          Admin access
        </h1>
        <p className="mt-1 text-sm text-[var(--muted)]">
          Server-managed via <code className="font-mono">public.user_roles</code>. Self-removal and removing the last administrator are blocked server-side.
        </p>
      </div>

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

      <section className="overflow-hidden rounded-xl border border-[var(--rule)] bg-[var(--surface)]">
        <div className="flex items-center gap-2 border-b border-[var(--rule)] px-4 py-3">
          <ShieldCheck className="h-4 w-4 text-[var(--accent)]" />
          <h2 className="text-sm font-semibold">Administrators ({admins.length})</h2>
        </div>
        <ul className="divide-y divide-[var(--rule)]">
          {admins.map((u) => (
            <li key={u.id} className="flex items-center justify-between gap-3 px-4 py-3 text-xs">
              <div>
                <p className="font-medium text-[var(--ink)]">{u.full_name || "Admin"}</p>
                <p className="text-[var(--muted)]">{u.email || u.id}</p>
              </div>
              <button
                type="button"
                onClick={() => changeRole(u.id, "revoke")}
                className="rounded border border-[var(--bad)]/40 px-2.5 py-1 font-medium text-[var(--bad)] hover:bg-[var(--bad-bg)]"
              >
                Revoke
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="overflow-hidden rounded-xl border border-[var(--rule)] bg-[var(--surface)]">
        <div className="border-b border-[var(--rule)] px-4 py-3">
          <h2 className="text-sm font-semibold">Other accounts ({members.length})</h2>
        </div>
        <ul className="divide-y divide-[var(--rule)]">
          {members.length === 0 ? (
            <li className="px-4 py-4 text-xs text-[var(--muted)]">No non-admin accounts found.</li>
          ) : (
            members.map((u) => (
              <li key={u.id} className="flex items-center justify-between gap-3 px-4 py-3 text-xs">
                <div>
                  <p className="font-medium text-[var(--ink)]">{u.full_name || "Member"}</p>
                  <p className="text-[var(--muted)]">{u.email || u.id}</p>
                </div>
                <button
                  type="button"
                  onClick={() => changeRole(u.id, "grant")}
                  className="rounded border border-[var(--rule)] px-2.5 py-1 font-medium hover:bg-[var(--sunken)]"
                >
                  Grant admin
                </button>
              </li>
            ))
          )}
        </ul>
      </section>
    </div>
  );
}

