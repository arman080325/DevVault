"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { ErrorNote, loadErrorText } from "@/components/admin/admin-page";
import { FlipGroup } from "@/components/admin/admin-effects";
import { UsersOrbit, type OrbitUserItem } from "@/components/admin/users-orbit";

type UserRow = OrbitUserItem;

export default function AdminUsersPage() {
  const [items, setItems] = useState<UserRow[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [roleFilter, setRoleFilter] = useState("");
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Only the first load shows a placeholder: filtering keeps the orbit and rows in place.
  const [loading, setLoading] = useState(true);

  const request = useRef(0);
  const load = useCallback(() => {
    // A slow answer to an older search must not replace a newer one.
    const id = ++request.current;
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
      .then((json) => {
        if (id !== request.current) return;
        setItems(json.items || []);
        setTruncated(Boolean(json.truncated));
      })
      .catch((err) => {
        if (id === request.current) setError(loadErrorText(err, "Failed to load."));
      })
      .finally(() => setLoading(false));
  }, [roleFilter, q]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="space-y-5">
      <div className="v2-head">
        <div>
          <h1>Users</h1>
          <p>
            Directory and activity orbit using aggregate counts only. Private resource titles, URLs, and notes are never queried.
          </p>
        </div>
      </div>

      <ErrorNote message={error} onRetry={load} />

      {truncated && (
        <div role="status" className="rounded-lg border border-[color:color-mix(in_srgb,var(--warn)_35%,transparent)] bg-[var(--warn-bg)] px-3 py-2 text-xs text-[var(--ink)]">
          Scan limit reached (50,000 rows per table). Activity or resource totals may be incomplete.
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

      {!loading && !(error && items.length === 0) && (
        <UsersOrbit
          users={items}
          selectedUserId={selectedUserId}
          onSelectUser={(id) => setSelectedUserId(id)}
        />
      )}

      <div className="v2-glass-card overflow-x-auto p-0">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[var(--rule)] bg-[color:color-mix(in_srgb,var(--sunken)_50%,transparent)] text-[var(--muted)]">
            <tr>
              <th className="px-4 py-2.5 font-medium">User</th>
              <th className="px-4 py-2.5 font-medium">Role</th>
              <th className="px-4 py-2.5 font-medium">Beta</th>
              <th className="px-4 py-2.5 font-medium">Resources</th>
              <th className="px-4 py-2.5 font-medium">Collections</th>
              <th className="px-4 py-2.5 font-medium">Joined</th>
            </tr>
          </thead>
          <FlipGroup as="tbody" className="divide-y divide-[var(--rule)]">
            {loading ? (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-[var(--muted)]">
                  Loading users...
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-[var(--muted)]">
                  {error ? "The list could not be loaded." : "No users match your filter."}
                </td>
              </tr>
            ) : (
              items.map((u) => (
                <tr
                  key={u.id}
                  data-flip={u.id}
                  className={`hover:bg-[color:color-mix(in_srgb,var(--sunken)_30%,transparent)] ${
                    selectedUserId === u.id ? "bg-[color:color-mix(in_srgb,var(--accent-soft)_45%,transparent)]" : ""
                  }`}
                >
                  <td className="px-4 py-2.5">
                    <button
                      type="button"
                      onClick={() => setSelectedUserId(u.id)}
                      aria-pressed={selectedUserId === u.id}
                      className="block w-full rounded-md text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                    >
                      <p className="font-medium text-[var(--ink)]">{u.full_name || "—"}</p>
                      <p className="text-[11px] text-[var(--muted)]">{u.email || u.id}</p>
                    </button>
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
          </FlipGroup>
        </table>
      </div>
    </div>
  );
}
