"use client";

import React from "react";
import { useAdminMotion } from "@/components/admin/admin-motion-context";
import type { LookupReport } from "@/lib/admin/lookups";

const W = 940;
const H = 312;
const BOX_W = 168;
const BOX_H = 52;
const COLS = [0, 257, 514, W - BOX_W];

interface Box {
  id: string;
  title: string;
  detail: string;
  x: number;
  y: number;
  tone?: "good" | "warn" | "bad";
}

const STROKE = { good: "var(--good)", warn: "var(--warn)", bad: "var(--bad)" };

/** Where a link goes. Closer dots mean more traffic, and a path nobody used has none. */
export function LookupFlow({ report }: { report: LookupReport }) {
  const { shouldPause } = useAdminMotion();
  const middle = (H - BOX_H) / 2;
  const failed = report.finished - report.found;

  const boxes: Box[] = [
    { id: "in", title: "Link pasted", detail: `${report.finished + report.refused} in ${report.days} days`, x: COLS[0], y: middle },
    { id: "safe", title: "Safety check", detail: `${report.refused} refused`, x: COLS[1], y: middle },
    ...report.providers.map((p, i): Box => ({
      id: p.id,
      title: p.name,
      detail: p.lookups === 0 ? "Not used" : `${((p.found / p.lookups) * 100).toFixed(1)}% found`,
      x: COLS[2],
      y: i * ((H - BOX_H) / 3),
      tone: p.lookups === 0 ? undefined : (p.found / p.lookups) * 100 >= report.goalPct ? undefined : "warn",
    })),
    { id: "ok", title: "Title found", detail: `${report.found} links`, x: COLS[3], y: 52, tone: "good" },
    { id: "no", title: "Saved without one", detail: `${failed} links`, x: COLS[3], y: H - BOX_H - 52, tone: "bad" },
  ];
  const at = (id: string) => boxes.find((b) => b.id === id) as Box;
  const edges = [
    { from: "in", to: "safe", count: report.finished + report.refused, tone: "var(--s2)" },
    ...report.providers.flatMap((p) => [
      { from: "safe", to: p.id, count: p.lookups, tone: "var(--s2)" },
      { from: p.id, to: "ok", count: p.found, tone: "var(--s2)" },
      { from: p.id, to: "no", count: p.lookups - p.found, tone: "var(--s1)" },
    ]),
  ];
  const most = Math.max(1, ...edges.map((e) => e.count));

  return (
    <svg
      viewBox={`-2 -2 ${W + 4} ${H + 4}`}
      className="v2-lookup-flow"
      role="img"
      aria-label={`${report.finished} lookups: ${report.found} found a title, ${failed} did not. ${report.refused} links were refused.`}
    >
      {edges.map(({ from, to, count, tone }) => {
        const a = at(from);
        const b = at(to);
        const x1 = a.x + BOX_W;
        const y1 = a.y + BOX_H / 2;
        const y2 = b.y + BOX_H / 2;
        const mid = (x1 + b.x) / 2;
        const d = `M${x1},${y1}C${mid},${y1} ${mid},${y2} ${b.x},${y2}`;
        const busy = count / most;
        return (
          <g key={`${from}-${to}`} fill="none" strokeLinecap="round">
            <path d={d} stroke="var(--rule)" strokeWidth={count > 0 ? 2 + busy * 6 : 1.5} strokeDasharray={count > 0 ? undefined : "2 6"} />
            {count > 0 && (
              <path
                d={d}
                stroke={tone}
                strokeWidth={4}
                className={shouldPause ? undefined : "admin-flow-dash"}
                strokeDasharray={shouldPause ? `0 ${48 - busy * 32}` : undefined}
                style={{ ["--gap" as string]: `${48 - busy * 32}px`, ["--dur" as string]: "1.3s" }}
              />
            )}
          </g>
        );
      })}
      {boxes.map((b) => (
        <g key={b.id}>
          <rect x={b.x} y={b.y} width={BOX_W} height={BOX_H} rx={9} fill="var(--raised)" stroke={b.tone ? STROKE[b.tone] : "var(--rule-strong)"} strokeWidth={b.tone ? 1.6 : 1} />
          <text x={b.x + 14} y={b.y + 22} className="t">{b.title}</text>
          <text x={b.x + 14} y={b.y + 40} className="d">{b.detail}</text>
        </g>
      ))}
    </svg>
  );
}
