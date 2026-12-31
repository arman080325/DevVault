"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import logo from "@/components/layout/logo-shapes.json";
import { useAdminMotion } from "@/components/admin/admin-motion-context";

export interface OrbitUserItem {
  id: string;
  full_name: string | null;
  email: string | null;
  created_at: string;
  updated_at: string;
  last_active_at: string | null;
  is_admin: boolean;
  beta_status: string | null;
  resource_count: number;
  collection_count: number;
}

interface UsersOrbitProps {
  users: OrbitUserItem[];
  selectedUserId: string | null;
  onSelectUser: (id: string) => void;
}

export const ORBIT_MIN_USERS = 5;
export const WIN_BACK_MIN_RESOURCES = 10;
export const WIN_BACK_INACTIVE_DAYS = 14;

export function daysSinceActivity(lastActiveAt: string | null, nowMs = Date.now()): number | null {
  if (!lastActiveAt) return null;
  const ts = new Date(lastActiveAt).getTime();
  if (!Number.isFinite(ts)) return null;
  return Math.max(0, Math.floor((nowMs - ts) / 86400000));
}

export function getWorthWinningBack(users: OrbitUserItem[], nowMs = Date.now()): OrbitUserItem[] {
  return users
    .filter((u) => {
      if (u.resource_count < WIN_BACK_MIN_RESOURCES) return false;
      const days = daysSinceActivity(u.last_active_at, nowMs);
      return days !== null && days > WIN_BACK_INACTIVE_DAYS;
    })
    .sort((a, b) => b.resource_count - a.resource_count);
}

/** Someone who has just joined is new, not gone: with no activity yet, they are placed by the day they joined. */
function daysAway(user: OrbitUserItem, nowMs: number): number | null {
  return daysSinceActivity(user.last_active_at ?? user.created_at, nowMs);
}

function orbitRadiusRatio(daysAway: number | null): number {
  const clamped = daysAway === null ? 45 : Math.min(daysAway, 45);
  return 0.13 + 0.87 * Math.sqrt(clamped / 45);
}

function formatActivityLabel(lastActiveAt: string | null, nowMs = Date.now()): string {
  if (!lastActiveAt) return "No activity yet";
  const ts = new Date(lastActiveAt).getTime();
  if (!Number.isFinite(ts)) return "No activity yet";
  const activityUtcDay = new Date(ts).toISOString().slice(0, 10);
  const todayUtcDay = new Date(nowMs).toISOString().slice(0, 10);
  if (activityUtcDay === todayUtcDay) return "Active today (UTC)";
  const actMidnight = Date.parse(`${activityUtcDay}T00:00:00.000Z`);
  const todayMidnight = Date.parse(`${todayUtcDay}T00:00:00.000Z`);
  const dayDiff = Math.max(1, Math.round((todayMidnight - actMidnight) / 86400000));
  if (dayDiff === 1) return "1 day ago";
  return `${dayDiff} days ago`;
}

export function UsersOrbit({ users, selectedUserId, onSelectUser }: UsersOrbitProps) {
  const { shouldPause } = useAdminMotion();
  const [viewMode, setViewMode] = useState<"orbit" | "chart">("orbit");
  const [animateEnter, setAnimateEnter] = useState(false);
  const enteredRef = useRef(false);

  useEffect(() => {
    if (!enteredRef.current && !shouldPause && users.length >= ORBIT_MIN_USERS) {
      enteredRef.current = true;
      setAnimateEnter(true);
    }
  }, [shouldPause, users.length]);

  const nowMs = useMemo(() => Date.now(), []);
  const winBackList = useMemo(() => getWorthWinningBack(users, nowMs), [users, nowMs]);
  const selectedUser = useMemo(
    () => users.find((u) => u.id === selectedUserId) ?? null,
    [users, selectedUserId]
  );

  const width = 760;
  const height = 400;
  const cx = width / 2;
  const cy = height / 2;
  const rx = 340;
  const ry = height / 2 - 16;
  const rings: Array<[number, string]> = [
    [4, "4 days"],
    [14, "14 days"],
    [45, "45 days"],
  ];

  const chartBuckets = useMemo(() => {
    let active4d = 0;
    let active14d = 0;
    let quiet45d = 0;
    let noActivity = 0;
    for (const u of users) {
      const d = daysSinceActivity(u.last_active_at, nowMs);
      if (d === null) noActivity++;
      else if (d <= 4) active4d++;
      else if (d <= 14) active14d++;
      else quiet45d++;
    }
    const max = Math.max(1, active4d, active14d, quiet45d, noActivity);
    return [
      { label: "Active <= 4d", count: active4d, pct: (active4d / max) * 100, color: "var(--s1)" },
      { label: "5-14d ago", count: active14d, pct: (active14d / max) * 100, color: "var(--s2)" },
      { label: "> 14d ago", count: quiet45d, pct: (quiet45d / max) * 100, color: "var(--s3)" },
      { label: "No activity yet", count: noActivity, pct: (noActivity / max) * 100, color: "var(--rule-strong)" },
    ];
  }, [users, nowMs]);

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
      <section className="v2-glass-card lg:col-span-2">
        <div className="v2-sec-h">
          <div>
            <h2>Who is here, who is drifting away</h2>
            <p>
              By each person&apos;s last activity, or the day they joined if they have none yet.
            </p>
          </div>
          <div className="v2-seg" role="group" aria-label="Users visualization mode">
            <button
              type="button"
              onClick={() => setViewMode("orbit")}
              aria-pressed={viewMode === "orbit"}
            >
              Orbit
            </button>
            <button
              type="button"
              onClick={() => setViewMode("chart")}
              aria-pressed={viewMode === "chart"}
            >
              Chart
            </button>
          </div>
        </div>

        <div className="v2-legend mb-3">
          <span>
            <i style={{ background: "var(--s1)", borderRadius: "50%" }} />
            Beta testers
          </span>
          <span>
            <i style={{ background: "var(--s2)", borderRadius: "50%" }} />
            Everyone else
          </span>
          <span>
            <i
              style={{
                background: "var(--s2)",
                border: "2px solid var(--ink)",
                borderRadius: "50%",
              }}
            />
            Keen ({WIN_BACK_MIN_RESOURCES}+ links), away {WIN_BACK_INACTIVE_DAYS}+ days
          </span>
        </div>

        {viewMode === "orbit" && users.length < ORBIT_MIN_USERS ? (
          <div className="rounded-xl border border-[var(--rule)] bg-[color:color-mix(in_srgb,var(--sunken)_55%,transparent)] p-4 text-xs">
            <p className="font-semibold text-[var(--ink)]">
              Orbit requires at least {ORBIT_MIN_USERS} users ({users.length} currently matched)
            </p>
            <p className="mt-1 text-[var(--muted)]">
              Showing conventional summary while fewer than {ORBIT_MIN_USERS} accounts match the current filter.
            </p>
            <div className="mt-3 space-y-2">
              {chartBuckets.map((b) => (
                <div key={b.label} className="flex items-center gap-3">
                  <span className="w-32 text-[var(--muted)]">{b.label}</span>
                  <div className="h-2.5 flex-1 overflow-hidden rounded bg-[var(--sunken)]">
                    <div
                      className="h-full rounded"
                      style={{ width: `${b.pct}%`, background: b.color }}
                    />
                  </div>
                  <span className="w-8 text-right font-mono">{b.count}</span>
                </div>
              ))}
            </div>
          </div>
        ) : viewMode === "chart" ? (
          <div className="space-y-3 py-2" role="region" aria-label="User activity distribution chart">
            {chartBuckets.map((b) => (
              <div key={b.label} className="flex items-center gap-3 text-xs">
                <span className="w-36 shrink-0 text-[var(--muted)]">{b.label}</span>
                <div className="h-3 flex-1 overflow-hidden rounded bg-[var(--sunken)]">
                  <div
                    className="h-full rounded transition-all duration-300"
                    style={{ width: `${b.pct}%`, background: b.color }}
                  />
                </div>
                <span className="w-10 text-right font-mono font-medium text-[var(--ink)]">
                  {b.count}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div className="w-full overflow-hidden">
            <svg
              viewBox={`0 0 ${width} ${height}`}
              className="h-auto w-full"
              role="img"
              aria-label="Users Orbit showing activity recency around DevVault"
            >
              {[...rings].reverse().map(([d]) => (
                <ellipse
                  key={d}
                  cx={cx}
                  cy={cy}
                  rx={rx * orbitRadiusRatio(d)}
                  ry={ry * orbitRadiusRatio(d)}
                  className={`v2-orb-r d${d}`}
                />
              ))}
              <g className="v2-orb-c" transform={`translate(${cx - 26} ${cy - 25}) scale(0.1)`}>
                <path d={logo.door + logo.opening} fillRule="evenodd" />
                {logo.hinges.map((hinge) => (
                  <rect key={hinge.y} {...hinge} rx={8} />
                ))}
              </g>
              <foreignObject x={0} y={0} width={width} height={height}>
                <div className="v2-orb-layer">
                  {users.map((u, idx) => {
                    const days = daysAway(u, nowMs);
                    const angle = idx * 2.399963;
                    const q = orbitRadiusRatio(days);
                    const x = cx + Math.cos(angle) * rx * q;
                    const y = cy + Math.sin(angle) * ry * q;
                    const isBeta = u.beta_status === "active" || u.beta_status === "invited";
                    const isLost =
                      u.resource_count >= WIN_BACK_MIN_RESOURCES &&
                      days !== null &&
                      days > WIN_BACK_INACTIVE_DAYS;
                    const r = 4 + Math.sqrt(u.resource_count) * 0.62;
                    const diameter = r * 2;
                    const hitSize = Math.max(20, Math.ceil(diameter + 8));
                    const label = u.full_name || u.email || "User";
                    const summary = `${label}: ${u.resource_count} links, ${formatActivityLabel(u.last_active_at)}`;
                    const isSelected = selectedUserId === u.id;
                    return (
                      <button
                        key={u.id}
                        type="button"
                        aria-label={summary}
                        aria-pressed={isSelected}
                        title={`${label}: ${u.resource_count} links · ${formatActivityLabel(u.last_active_at)}`}
                        onClick={() => onSelectUser(u.id)}
                        className={`v2-orb-btn ${isLost ? "lost" : ""} ${isSelected ? "selected" : ""}`}
                        style={{
                          left: `${x.toFixed(1)}px`,
                          top: `${y.toFixed(1)}px`,
                          width: `${hitSize}px`,
                          height: `${hitSize}px`,
                        }}
                      >
                        <span
                          aria-hidden="true"
                          className={`v2-orb-dot ${animateEnter && !shouldPause ? "enter" : ""}`}
                          style={
                            {
                              width: `${diameter.toFixed(1)}px`,
                              height: `${diameter.toFixed(1)}px`,
                              backgroundColor: isBeta ? "var(--s1)" : "var(--s2)",
                              "--dx": `${(cx - x).toFixed(0)}px`,
                              "--dy": `${(cy - y).toFixed(0)}px`,
                              "--i": idx % 30,
                            } as React.CSSProperties
                          }
                        />
                      </button>
                    );
                  })}
                </div>
              </foreignObject>
              {rings.map(([d, label]) => (
                <text
                  key={d}
                  x={cx}
                  y={cy - ry * orbitRadiusRatio(d) + (d === 45 ? 16 : -5)}
                  textAnchor="middle"
                  className="fill-[var(--ink)] text-[12px] font-semibold"
                >
                  {label}
                </text>
              ))}
            </svg>
            <p className="mt-2 text-xs text-[var(--muted)]">
              Center: active today. Further out: longer since their last activity. Larger dots saved more links.
            </p>
          </div>
        )}
      </section>

      <div className="space-y-4">
        <section className="v2-glass-card">
          <div className="v2-sec-h">
            <div>
              <h2>Worth winning back</h2>
              <p>
                {WIN_BACK_MIN_RESOURCES}+ links saved, last activity &gt; {WIN_BACK_INACTIVE_DAYS}d ago
              </p>
            </div>
          </div>
          {winBackList.length === 0 ? (
            <p className="text-xs text-[var(--muted)]">
              Nobody with {WIN_BACK_MIN_RESOURCES}+ links has gone quiet for {WIN_BACK_INACTIVE_DAYS}+ days.
            </p>
          ) : (
            <ul className="space-y-2">
              {winBackList.slice(0, 6).map((u) => (
                <li
                  key={u.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-[var(--rule)] bg-[color:color-mix(in_srgb,var(--sunken)_50%,transparent)] px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-[var(--ink)]">
                      {u.full_name || u.email || u.id}
                    </p>
                    <p className="text-[11px] text-[var(--muted)]">
                      {u.resource_count} links · {formatActivityLabel(u.last_active_at)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onSelectUser(u.id)}
                    className="v2-btn ghost shrink-0"
                  >
                    View
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {selectedUser && (
          <section className="v2-glass-card" aria-label="Selected user summary">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
              Selected account
            </h3>
            <p className="mt-1.5 text-sm font-semibold text-[var(--ink)]">
              {selectedUser.full_name || "Member"}
            </p>
            <p className="text-xs text-[var(--muted)]">{selectedUser.email || selectedUser.id}</p>
            <dl className="mt-3 grid grid-cols-2 gap-2 border-t border-[var(--rule)] pt-3 text-xs">
              <div>
                <dt className="text-[var(--muted)]">Resources</dt>
                <dd className="font-mono font-medium">{selectedUser.resource_count}</dd>
              </div>
              <div>
                <dt className="text-[var(--muted)]">Collections</dt>
                <dd className="font-mono font-medium">{selectedUser.collection_count}</dd>
              </div>
              <div className="col-span-2">
                <dt className="text-[var(--muted)]">Last activity</dt>
                <dd className="font-mono">{formatActivityLabel(selectedUser.last_active_at)}</dd>
              </div>
            </dl>
          </section>
        )}
      </div>
    </div>
  );
}
