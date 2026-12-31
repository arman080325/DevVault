"use client";

import React, { useMemo } from "react";
import { PlayOnce } from "@/components/admin/admin-effects";
import type { TriageCardItem } from "./feedback-triage-deck";

interface FeedbackHurtMapProps {
  items: TriageCardItem[];
  onSelectFeedback: (id: string) => void;
}

interface Screen {
  route: string;
  label: string;
  subtitle: string;
  art: React.ReactNode;
}

const OTHER = "Other";

/** Simple drawings of the real screens, all on the same 250 × 144 frame. */
const SCREENS: Screen[] = [
  {
    route: "/",
    label: "Home",
    subtitle: "Vault landing & quick capture",
    art: (
      <>
        <rect x="52" y="14" width="150" height="9" rx="2" className="d" />
        <rect x="52" y="30" width="188" height="34" rx="4" />
        {[52, 117, 182].map((x) => (
          <rect key={x} x={x} y="72" width="58" height="60" rx="3" />
        ))}
      </>
    ),
  },
  {
    route: "/library",
    label: "Library",
    subtitle: "Saved links, search & filters",
    art: (
      <>
        <rect x="52" y="14" width="80" height="9" rx="2" className="d" />
        <rect x="52" y="30" width="188" height="12" rx="3" />
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <rect
            key={i}
            x={52 + (i % 3) * 65}
            y={50 + Math.floor(i / 3) * 44}
            width="58"
            height="38"
            rx="3"
          />
        ))}
      </>
    ),
  },
  {
    route: "/collections",
    label: "Collections",
    subtitle: "Curated folders & sharing",
    art: (
      <>
        <rect x="52" y="14" width="96" height="9" rx="2" className="d" />
        {[0, 1, 2, 3].map((i) => {
          const x = 52 + (i % 2) * 97;
          const y = 32 + Math.floor(i / 2) * 52;
          return (
            <React.Fragment key={i}>
              <rect x={x} y={y} width="91" height="46" rx="3" />
              <rect x={x} y={y} width="7" height="46" className="d" />
            </React.Fragment>
          );
        })}
      </>
    ),
  },
  {
    route: "/explore",
    label: "Explore",
    subtitle: "Discovery & recommendations",
    art: (
      <>
        <rect x="52" y="14" width="70" height="9" rx="2" className="d" />
        <rect x="52" y="32" width="120" height="100" rx="4" />
        {[32, 60, 88].map((y) => (
          <rect key={y} x="180" y={y} width="60" height="22" rx="3" />
        ))}
      </>
    ),
  },
  {
    route: "/settings",
    label: "Settings",
    subtitle: "Account, theme & preferences",
    art: (
      <>
        <rect x="52" y="14" width="74" height="9" rx="2" className="d" />
        <circle cx="68" cy="46" r="14" />
        {[34, 59, 84, 109].map((y) => (
          <rect key={y} x="92" y={y} width="148" height="17" rx="3" />
        ))}
      </>
    ),
  },
];

const OTHER_SCREEN: Screen = {
  route: OTHER,
  label: "Other",
  subtitle: "Unmapped or legacy route_context",
  art: (
    <>
      <rect x="52" y="14" width="60" height="9" rx="2" className="d" />
      <rect x="52" y="34" width="188" height="96" rx="4" />
    </>
  ),
};

const SEVERITIES = ["low", "medium", "high", "critical"];

const isOpen = (item: TriageCardItem) =>
  item.status === "new" || item.status === "triaged" || item.status === "in_progress";

/** Spreads pins out. The same report always gets the same place. */
function pinPosition(item: TriageCardItem, index: number): { left: string; top: string } {
  let hash = 7;
  for (const char of item.id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return {
    left: `${28 + ((index * 29 + (hash % 17)) % 62)}%`,
    top: `${26 + ((index * 23 + (hash % 13)) % 54)}%`,
  };
}

export function FeedbackHurtMap({ items, onSelectFeedback }: FeedbackHurtMapProps) {
  const buckets = useMemo(() => {
    const map = new Map<string, TriageCardItem[]>();
    for (const item of items) {
      const raw = (item.route_context || "").trim();
      const screen = SCREENS.find((s) =>
        s.route === "/" ? raw === "/" : raw === s.route || raw.startsWith(`${s.route}/`)
      );
      const key = screen?.route ?? OTHER;
      map.set(key, [...(map.get(key) ?? []), item]);
    }
    return map;
  }, [items]);

  const screens = buckets.has(OTHER) ? [...SCREENS, OTHER_SCREEN] : SCREENS;

  return (
    <PlayOnce className="space-y-4">
      <div className="v2-pains">
        {screens.map((screen) => {
          const list = buckets.get(screen.route) ?? [];
          const open = list
            .filter(isOpen)
            .sort((a, b) => SEVERITIES.indexOf(b.severity) - SEVERITIES.indexOf(a.severity));

          return (
            <div key={screen.route} className="v2-glass-card flex flex-col gap-3">
              <div className="v2-scr">
                <svg viewBox="0 0 250 144" aria-hidden="true">
                  <rect width="250" height="144" className="bg" />
                  <rect width="40" height="144" className="sb" />
                  {screen.art}
                </svg>
                {open.map((item, i) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`v2-pin ${item.severity}`}
                    style={{ ...pinPosition(item, i), ["--i" as string]: i }}
                    onClick={() => onSelectFeedback(item.id)}
                    title={`${item.severity}: ${item.title}`}
                    aria-label={`${item.severity}, ${item.title}`}
                  />
                ))}
              </div>
              <div>
                <p className="text-sm font-semibold text-[var(--ink)]">{screen.label}</p>
                <p className="font-mono text-[11px] text-[var(--muted)]">{screen.route}</p>
                <p className="mt-1 text-xs text-[var(--muted)]">
                  {list.length === 0
                    ? `${screen.subtitle}. No reports.`
                    : `${open.length} open, ${list.length} total`}
                </p>
              </div>

              {open.length > 0 && (
                <ul className="space-y-1.5">
                  {open.slice(0, 3).map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => onSelectFeedback(item.id)}
                        className="flex w-full items-center justify-between gap-2 rounded-lg border border-[var(--rule)] bg-[color:color-mix(in_srgb,var(--sunken)_50%,transparent)] px-2.5 py-1.5 text-left text-xs transition-colors hover:border-[color:color-mix(in_srgb,var(--accent)_40%,transparent)]"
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
      <p className="text-xs text-[var(--muted)]">
        Reports are pinned to the screen they were sent from. Bigger pins are more serious.
        The place inside a screen is only for spacing.
      </p>
    </PlayOnce>
  );
}
