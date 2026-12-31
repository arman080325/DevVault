"use client";

import React, { useRef } from "react";
import Link from "next/link";
import { motion, useInView } from "motion/react";
import { Check, AlertCircle, ChevronRight } from "lucide-react";
import { CountUp, PlayOnce } from "@/components/admin/admin-effects";
import { useAdminMotion } from "@/components/admin/admin-motion-context";
import type {
  DailySeriesPoint,
  DistributionItem,
  FeedbackDailyPoint,
  GateRequirement,
} from "@/lib/admin/queries";

/** Staggers a row of bars without letting a long row take longer than a short one. */
const barDelay = (index: number, total: number) =>
  Math.round(index * Math.min(45, 900 / Math.max(1, total)));

export function GateRing({
  gate,
  still = false,
}: {
  gate: GateRequirement[];
  still?: boolean;
}) {
  const { shouldPause } = useAdminMotion();
  const quiet = still || shouldPause;
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, { once: true });
  const n = Math.max(1, gate.length);
  const met = gate.filter((p) => p.ok).length;
  const r = 60;
  const step = 360 / n;
  const pt = (deg: number) => {
    const a = ((deg - 90) * Math.PI) / 180;
    return `${(75 + r * Math.cos(a)).toFixed(2)},${(75 + r * Math.sin(a)).toFixed(2)}`;
  };

  return (
    <div
      ref={ref}
      className="relative inline-flex h-[150px] w-[150px] shrink-0 items-center justify-center"
      role="img"
      aria-label={`${met} of ${gate.length} release requirements met`}
    >
      <svg viewBox="0 0 150 150" className="h-[150px] w-[150px]">
        {gate.map((p, i) => {
          const d = `M${pt(i * step + 5)}A${r},${r} 0 0 1 ${pt((i + 1) * step - 5)}`;
          return (
            <motion.path
              key={p.id}
              d={d}
              fill="none"
              strokeWidth={10}
              strokeLinecap="round"
              stroke={
                p.ok
                  ? "var(--good)"
                  : p.sourceAvailable
                    ? "var(--s1)"
                    : "var(--rule-strong)"
              }
              initial={quiet ? false : { pathLength: 0, opacity: 0.25 }}
              animate={quiet || seen ? { pathLength: 1, opacity: 1 } : undefined}
              transition={quiet ? { duration: 0 } : { duration: 0.45, delay: i * 0.08 }}
            >
              <title>{`${p.short}: ${p.ok ? "met" : p.value}`}</title>
            </motion.path>
          );
        })}
      </svg>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
        <span
          className="text-3xl font-medium tracking-tight"
          style={{ fontFamily: "var(--font-serif)" }}
        >
          {met}
        </span>
        <span className="text-xs text-[var(--muted)]">of {gate.length} met</span>
      </div>
    </div>
  );
}

export function GoalGauge({ req }: { req: GateRequirement }) {
  const clamped = Math.max(-1, Math.min(1, req.ratio));
  const at = 60 + clamped * 28;
  const left = Math.min(at, 60);
  const width = Math.abs(at - 60);
  return (
    <span className="hidden items-center gap-2 sm:flex" aria-hidden="true">
      <span className="relative h-2 w-28 overflow-hidden rounded-full bg-[var(--sunken)]">
        <span
          className="v2-hbar absolute top-0 bottom-0 rounded-full"
          style={{
            transformOrigin: at < 60 ? "right" : "left",
            left: `${left}%`,
            width: `${Math.max(4, width)}%`,
            background: req.ok
              ? "var(--good)"
              : req.sourceAvailable
                ? "var(--s1)"
                : "var(--rule-strong)",
          }}
        />
        <span
          className="absolute top-0 bottom-0 w-0.5 bg-[color:color-mix(in_srgb,var(--ink)_50%,transparent)]"
          style={{ left: "60%" }}
        />
      </span>
      <span className="w-12 text-right font-mono text-xs text-[var(--muted)]">
        {req.value}
      </span>
    </span>
  );
}

export function GateChecklist({
  gate,
  still = false,
}: {
  gate: GateRequirement[];
  still?: boolean;
}) {
  return (
    <div className="flex flex-col gap-5 md:flex-row md:items-center">
      <GateRing gate={gate} still={still} />
      <PlayOnce as="ul" className="min-w-0 flex-1 divide-y divide-[var(--rule)]">
        {gate.map((req) => (
          <li
            key={req.id}
            className="flex items-center justify-between gap-3 py-2.5 text-sm"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <span
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full"
                style={{
                  background: req.ok
                    ? "var(--good-bg)"
                    : req.sourceAvailable
                      ? "var(--bad-bg)"
                      : "var(--sunken)",
                  color: req.ok
                    ? "var(--good)"
                    : req.sourceAvailable
                      ? "var(--bad)"
                      : "var(--muted)",
                }}
              >
                {req.ok ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <AlertCircle className="h-3.5 w-3.5" />
                )}
              </span>
              <div className="min-w-0">
                <p className="truncate font-medium text-[var(--ink)]">{req.name}</p>
                <p className="text-xs text-[var(--muted)]">
                  {req.goal} · Current: {req.value}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-3">
              <GoalGauge req={req} />
              <Link
                href={req.href}
                className="inline-flex items-center gap-0.5 text-xs font-medium text-[var(--accent-ink)] hover:underline"
              >
                Open
                <ChevronRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </li>
        ))}
      </PlayOnce>
    </div>
  );
}

export function Sparkline({ points }: { points: DailySeriesPoint[] }) {
  if (points.length === 0) return null;
  const max = Math.max(1, ...points.map((p) => p.count));
  const step = points.length > 1 ? 100 / (points.length - 1) : 100;
  const coords = points.map((p, i) => {
    const x = (i * step).toFixed(2);
    const y = (30 - (p.count / max) * 26).toFixed(2);
    return `${x},${y}`;
  });
  const d = `M${coords.join("L")}`;

  return (
    <PlayOnce>
      <svg
        viewBox="0 0 100 32"
        preserveAspectRatio="none"
        className="mt-2 h-8 w-full"
        aria-hidden="true"
      >
        <path d={`${d}L100,32L0,32Z`} fill="var(--s1)" opacity={0.12} />
        {/* Wiped, not dashed: dashes mis-measure a line that is stretched to fit. */}
        <path
          className="v2-line"
          d={d}
          fill="none"
          stroke="var(--s1)"
          strokeWidth={2}
          vectorEffect="non-scaling-stroke"
          strokeLinejoin="round"
        />
      </svg>
    </PlayOnce>
  );
}

export function DailyBarChart({
  points,
  label,
  tone = "var(--s1)",
}: {
  points: DailySeriesPoint[];
  label: string;
  tone?: string;
}) {
  const max = Math.max(1, ...points.map((p) => p.count));
  return (
    <div role="img" aria-label={label} className="w-full">
      <PlayOnce className="flex h-36 items-end gap-[2px] border-b border-[var(--rule)] pb-1">
        {points.map((p, i) => {
          const h = Math.max(p.count > 0 ? 6 : 2, (p.count / max) * 100);
          return (
            <div
              key={p.date}
              title={`${p.date}: ${p.count}`}
              className="v2-bar group relative flex-1 rounded-t-sm transition-opacity hover:opacity-80"
              style={{
                ["--d" as string]: barDelay(i, points.length),
                height: `${h}%`,
                background: p.count > 0 ? tone : "var(--rule)",
                opacity: p.count > 0 ? 0.9 : 0.45,
              }}
            />
          );
        })}
      </PlayOnce>
      <div className="mt-1.5 flex justify-between font-mono text-[11px] text-[var(--muted)]">
        <span>{points[0]?.date || ""}</span>
        <span>Peak: {max}</span>
        <span>{points[points.length - 1]?.date || ""}</span>
      </div>
    </div>
  );
}

export function FeedbackFlowChart({ points }: { points: FeedbackDailyPoint[] }) {
  const max = Math.max(1, ...points.flatMap((p) => [p.opened, p.resolved]));
  return (
    <div role="img" aria-label="Daily feedback opened versus resolved" className="w-full">
      <PlayOnce className="flex h-36 items-end gap-1 border-b border-[var(--rule)] pb-1">
        {points.map((p, i) => (
          <div
            key={p.date}
            title={`${p.date}: ${p.opened} opened, ${p.resolved} resolved`}
            className="flex flex-1 items-end justify-center gap-[1px] h-full"
          >
            <div
              className="v2-bar w-1/2 rounded-t-sm"
              style={{
                ["--d" as string]: barDelay(i, points.length),
                height: `${Math.max(p.opened > 0 ? 6 : 1, (p.opened / max) * 100)}%`,
                background: p.opened > 0 ? "var(--s1)" : "var(--rule)",
                opacity: p.opened > 0 ? 0.9 : 0.35,
              }}
            />
            <div
              className="v2-bar w-1/2 rounded-t-sm"
              style={{
                ["--d" as string]: barDelay(i, points.length),
                height: `${Math.max(p.resolved > 0 ? 6 : 1, (p.resolved / max) * 100)}%`,
                background: p.resolved > 0 ? "var(--s2)" : "var(--rule)",
                opacity: p.resolved > 0 ? 0.9 : 0.25,
              }}
            />
          </div>
        ))}
      </PlayOnce>
      <div className="mt-2 flex items-center justify-between text-xs text-[var(--muted)]">
        <span className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-[var(--s1)]" /> Opened
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-[var(--s2)]" /> Resolved
          </span>
        </span>
        <span className="font-mono text-[11px]">Peak: {max}</span>
      </div>
    </div>
  );
}

export function DistributionBars({
  items,
  tone = "var(--s2)",
}: {
  items: DistributionItem[];
  tone?: string;
}) {
  const max = Math.max(1, ...items.map((i) => i.count));
  const total = Math.max(1, items.reduce((s, i) => s + i.count, 0));
  if (items.length === 0) {
    return (
      <p className="py-4 text-xs text-[var(--muted)]">No data recorded yet.</p>
    );
  }
  return (
    <PlayOnce as="ul" className="space-y-2.5">
      {items.map((item, i) => (
        <li key={item.label} className="space-y-1">
          <div className="flex items-center justify-between text-xs">
            <span className="truncate font-medium text-[var(--ink)]">{item.label}</span>
            <span className="shrink-0 font-mono text-[var(--muted)]">
              {item.count} ({Math.round((item.count / total) * 100)}%)
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--sunken)]">
            <div
              className="v2-hbar h-full rounded-full"
              style={{
                ["--d" as string]: barDelay(i, items.length),
                width: `${Math.max(2, (item.count / max) * 100)}%`,
                background: tone,
              }}
            />
          </div>
        </li>
      ))}
    </PlayOnce>
  );
}

export function BetaFunnelRiver({
  funnel,
  still = false,
}: {
  funnel: {
    invited: number;
    activated: number;
    savedOne: number;
    savedTen: number;
    sentFeedback: number;
  };
  still?: boolean;
}) {
  const { shouldPause } = useAdminMotion();
  const quiet = still || shouldPause;
  const stages = [
    { label: "Invited", count: funnel.invited, tone: "var(--s1)" },
    { label: "Activated", count: funnel.activated, tone: "var(--s1)" },
    { label: "Saved 1+ link", count: funnel.savedOne, tone: "var(--s2)" },
    { label: "Saved 10+ links", count: funnel.savedTen, tone: "var(--s2)" },
    { label: "Sent feedback", count: funnel.sentFeedback, tone: "var(--s3)" },
  ];
  const max = Math.max(1, funnel.invited, funnel.activated);

  return (
    <PlayOnce className="space-y-3" role="img" aria-label="Beta tester retention funnel">
      <svg viewBox="0 0 500 56" className="h-14 w-full" aria-hidden="true">
        {stages.map((s, i) => {
          const w = 96;
          const x = i * 101;
          const h = Math.max(8, (s.count / max) * 44);
          const y = (52 - h) / 2;
          return (
            <rect
              key={s.label}
              className="v2-stage"
              style={{ ["--i" as string]: i }}
              x={x}
              y={y}
              width={w}
              height={h}
              rx={4}
              fill={s.tone}
              opacity={1 - i * 0.12}
            />
          );
        })}
        <path
          d="M0,26H500"
          fill="none"
          stroke="var(--raised)"
          strokeWidth={3}
          strokeLinecap="round"
          className={quiet ? undefined : "admin-flow-dash"}
          opacity={0.45}
          style={{ ["--gap" as string]: "22px", ["--dur" as string]: "1.4s" }}
        />
      </svg>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {stages.map((s) => (
          <div
            key={s.label}
            className="rounded-md border border-[var(--rule)] bg-[color:color-mix(in_srgb,var(--sunken)_50%,transparent)] px-2.5 py-2"
          >
            <div className="font-mono text-base font-medium text-[var(--ink)]">
              <CountUp value={s.count} />
            </div>
            <div className="text-[11px] text-[var(--muted)]">{s.label}</div>
          </div>
        ))}
      </div>
    </PlayOnce>
  );
}
