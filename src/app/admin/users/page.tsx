"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AlertCircle } from "lucide-react";

interface UserRow {
  id: string;
  full_name: string | null;
  email: string | null;
  created_at: string;
  updated_at: string;
  is_admin: boolean;
  beta_status: string | null;
  resource_count: number;
  collection_count: number;
}

export default function AdminUsersPage() {
  const [items, setItems] = useState<UserRow[]>([]);
  const [roleFilter, setRoleFilter] = useState("");
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    const params = new URLSearchParams();
    if (roleFilter) params.set("role", roleFilter);
    if (q.trim()) params.set("q", q.trim());
    fetch(`/api/admin/users?${params.toString()}`, {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (res) => {
        if (!res.ok) throw new Error("Unable to load users.");
        return res.json();
      })
      .then((json) => setItems(json.items || []))
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load."))
      .finally(() => setLoading(false));
  }, [roleFilter, q]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="space-y-5">
      <div>
        <h1
          className="text-3xl font-medium tracking-tight text-[var(--ink)]"
          style={{ fontFamily: "var(--font-serif)" }}
        >
          Users
        </h1>
        <p className="mt-1 text-sm text-[var(--muted)]">
          Directory with aggregate counts only. Private resource titles, URLs, and notes are never queried.
        </p>
      </div>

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
          placeholder="Search name, email, or user ID..."
          className="h-9 min-w-[200px] flex-1 rounded-md border border-[var(--rule)] bg-[var(--surface)] px-3 text-xs"
        />
        <select
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value)}
          aria-label="Filter users"
          className="h-9 rounded-md border border-[var(--rule)] bg-[var(--surface)] px-2.5 text-xs"
        >
          <option value="">All users</option>
          <option value="admin">Admins</option>
          <option value="beta">Active beta testers</option>
        </select>
      </div>

      <div className="overflow-x-auto rounded-xl border border-[var(--rule)] bg-[var(--surface)]">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[var(--rule)] bg-[var(--sunken)]/50 text-[var(--muted)]">
            <tr>
              <th className="px-4 py-2.5 font-medium">User</th>
              <th className="px-4 py-2.5 font-medium">Role</th>
              <th className="px-4 py-2.5 font-medium">Beta</th>
              <th className="px-4 py-2.5 font-medium">Resources</th>
              <th className="px-4 py-2.5 font-medium">Collections</th>
              <th className="px-4 py-2.5 font-medium">Joined</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--rule)]">
            {loading ? (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-[var(--muted)]">
                  Loading users...
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-[var(--muted)]">
                  No users match your filter.
                </td>
              </tr>
            ) : (
              items.map((u) => (
                <tr key={u.id} className="hover:bg-[var(--sunken)]/30">
                  <td className="px-4 py-2.5">
                    <p className="font-medium text-[var(--ink)]">{u.full_name || "—"}</p>
                    <p className="text-[11px] text-[var(--muted)]">{u.email || u.id}</p>
                  </td>
                  <td className="px-4 py-2.5">
                    {u.is_admin ? (
                      <span className="admin-badge admin-badge-accent">Admin</span>
                    ) : (
                      <span className="admin-badge admin-badge-neutral">Member</span>
                    )}
                  </td>
                  <td className="px-4 py-2.5">
                    {u.beta_status ? (
                      <span
                        className={`admin-badge ${
                          u.beta_status === "active"
                            ? "admin-badge-good"
                            : u.beta_status === "revoked"
                              ? "admin-badge-bad"
                              : "admin-badge-warn"
                        }`}
                      >
                        {u.beta_status}
                      </span>
                    ) : (
                      <span className="text-[var(--muted)]">—</span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 font-mono">{u.resource_count}</td>
                  <td className="px-4 py-2.5 font-mono">{u.collection_count}</td>
                  <td className="px-4 py-2.5 font-mono text-[var(--muted)]">
                    {u.created_at.slice(0, 10)}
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

