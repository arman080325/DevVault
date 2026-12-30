"use client";

import React, { useMemo } from "react";
import type { TriageCardItem } from "./feedback-triage-deck";

interface FeedbackHurtMapProps {
  items: TriageCardItem[];
  onSelectFeedback: (id: string) => void;
}

interface RouteSurface {
  route: string;
  label: string;
  subtitle: string;
  pinLeft: string;
  pinTop: string;
}

const KNOWN_SURFACES: RouteSurface[] = [
  {
    route: "/",
    label: "Home",
    subtitle: "Vault landing & quick capture",
    pinLeft: "50%",
    pinTop: "48%",
  },
  {
    route: "/library",
    label: "Library",
    subtitle: "Saved links, search & filters",
    pinLeft: "68%",
    pinTop: "36%",
  },
  {
    route: "/collections",
    label: "Collections",
    subtitle: "Curated folders & sharing",
    pinLeft: "42%",
    pinTop: "58%",
  },
  {
    route: "/explore",
    label: "Explore",
    subtitle: "Discovery & recommendations",
    pinLeft: "60%",
    pinTop: "52%",
  },
  {
    route: "/settings",
    label: "Settings",
    subtitle: "Account, theme & preferences",
    pinLeft: "36%",
    pinTop: "64%",
  },
];

function severityRank(severity: string): number {
  if (severity === "critical") return 4;
  if (severity === "high") return 3;
  if (severity === "medium") return 2;
  return 1;
}

export function FeedbackHurtMap({ items, onSelectFeedback }: FeedbackHurtMapProps) {
  const buckets = useMemo(() => {
    const knownSet = new Set(KNOWN_SURFACES.map((s) => s.route));
    const map = new Map<string, TriageCardItem[]>();
    for (const s of KNOWN_SURFACES) map.set(s.route, []);
    map.set("Other", []);

    for (const item of items) {
      const raw = (item.route_context || "").trim();
      const matched = KNOWN_SURFACES.find((s) =>
        s.route === "/" ? raw === "/" : raw === s.route || raw.startsWith(`${s.route}/`)
      );
      const key = matched ? matched.route : knownSet.has(raw) ? raw : "Other";
      const list = map.get(key) ?? [];
      list.push(item);
      map.set(key, list);
    }
    return map;
  }, [items]);

  const surfaces: RouteSurface[] = [
    ...KNOWN_SURFACES,
    {
      route: "Other",
      label: "Other",
      subtitle: "Unmapped or legacy route_context",
      pinLeft: "50%",
      pinTop: "50%",
    },
  ];

  return (
    <div className="space-y-4">
      <div className="v2-pains">
        {surfaces.map((surface) => {
          const list = buckets.get(surface.route) ?? [];
          const openList = list.filter(
            (x) => x.status === "new" || x.status === "triaged" || x.status === "in_progress"
          );
          const activeList = openList.length > 0 ? openList : list;
          const topItem = [...activeList].sort(
            (a, b) => severityRank(b.severity) - severityRank(a.severity)
          )[0];
          const topSev = topItem?.severity || "low";
          const pinClass =
            topSev === "critical"
              ? "critical"
              : topSev === "high"
                ? "high"
                : topSev === "medium"
                  ? "medium"
                  : "";

          return (
            <div key={surface.route} className="v2-glass-card flex flex-col justify-between gap-3">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-[var(--ink)]">{surface.label}</p>
                    <p className="font-mono text-[11px] text-[var(--muted)]">{surface.route}</p>
                  </div>
                  <span className="admin-badge">
                    {openList.length} open / {list.length} total
                  </span>
                </div>

                <div className="v2-scr mt-3">
                  <div className="h-2 w-1/3 rounded bg-[var(--rule)]" />
                  <div className="mt-2 grid grid-cols-3 gap-1.5">
                    <div className="h-8 rounded bg-[var(--sunken)]" />
                    <div className="h-8 rounded bg-[var(--sunken)]" />
                    <div className="h-8 rounded bg-[var(--sunken)]" />
                  </div>
                  {list.length > 0 && (
                    <span
                      className={`v2-pin ${pinClass}`}
                      style={{ left: surface.pinLeft, top: surface.pinTop }}
                      title={`${list.length} report(s) — highest: ${topSev}`}
                    >
                      {list.length}
                    </span>
                  )}
                </div>
              </div>

              {list.length === 0 ? (
                <p className="text-xs text-[var(--muted)]">{surface.subtitle} — no reports</p>
              ) : (
                <ul className="space-y-1.5">
                  {activeList.slice(0, 3).map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => onSelectFeedback(item.id)}
                        className="flex w-full items-center justify-between gap-2 rounded-lg border border-[var(--rule)] bg-[var(--sunken)]/50 px-2.5 py-1.5 text-left text-xs transition-colors hover:border-[var(--accent)]/40"
                      >
                        <span className="truncate font-medium text-[var(--ink)]">
                          {item.title}
                        </span>
                        <span className="shrink-0 font-mono text-[10px] text-[var(--muted)]">
                          {item.severity}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
