"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Play, RotateCcw } from "lucide-react";
import { useAdminMotion } from "@/components/admin/admin-motion-context";
import { Section } from "@/components/admin/admin-page";
import { formatSpeed, SPEED_GOALS } from "@/lib/admin/speed-goals";
import type { SpeedScreen } from "@/lib/admin/speed";

const LCP_GOAL = SPEED_GOALS[1].goal;
const MIN_SCALE_MS = 4500;

/** Every screen loads at its real speed, so a slow page feels slow. */
export function SpeedRace({ screens }: { screens: SpeedScreen[] }) {
  const { shouldPause } = useAdminMotion();
  const rootRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef(0);
  const pausedRef = useRef(shouldPause);
  pausedRef.current = shouldPause;
  const [played, setPlayed] = useState(false);

  const rows = screens.flatMap((s) =>
    s.metrics.LCP === null
      ? []
      : [{ route: s.route, name: s.name, lcp: s.metrics.LCP, fcp: Math.min(s.metrics.FCP ?? s.metrics.LCP, s.metrics.LCP) }]
  );
  const slowest = Math.max(0, ...rows.map((r) => r.lcp));
  const scale = Math.max(MIN_SCALE_MS, Math.ceil(slowest / 500) * 500);
  const pct = (ms: number) => `${(ms / scale) * 100}%`;
  const tickEvery = Math.max(1000, Math.ceil(scale / 6000) * 1000);
  const ticks = Array.from({ length: Math.floor(scale / tickEvery) + 1 }, (_, i) => i * tickEvery);

  const paint = useCallback(
    (time: number) => {
      rootRef.current?.querySelectorAll<HTMLElement>("[data-lcp]").forEach((row) => {
        const lcp = Number(row.dataset.lcp);
        const fcp = Number(row.dataset.fcp);
        const [blank, loading] = row.querySelectorAll<HTMLElement>("u");
        blank.style.width = `${(Math.min(time, fcp) / scale) * 100}%`;
        loading.style.width = `${(Math.max(0, Math.min(time, lcp) - fcp) / scale) * 100}%`;
        row.dataset.s = time >= lcp ? "2" : time >= fcp ? "1" : "0";
        const label = row.querySelector("em");
        if (label) label.textContent = formatSpeed("LCP", Math.min(time, lcp));
      });
    },
    [scale]
  );

  const run = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    if (pausedRef.current) {
      paint(Infinity);
      setPlayed(true);
      return;
    }
    const startedAt = performance.now();
    const frame = (now: number) => {
      const time = pausedRef.current ? Infinity : now - startedAt;
      paint(Math.max(0, time));
      if (time < slowest) {
        rafRef.current = requestAnimationFrame(frame);
      } else {
        setPlayed(true);
      }
    };
    rafRef.current = requestAnimationFrame(frame);
  }, [paint, slowest]);

  // Plays by itself once it is on screen, and again for the other device.
  const key = rows.map((r) => `${r.route}:${r.fcp}:${r.lcp}`).join("|");
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    setPlayed(false);
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      run();
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(rafRef.current);
      paint(Infinity);
    };
  }, [key, run, paint]);

  if (rows.length === 0) return null;

  return (
    <Section
      title="How long people wait"
      sub="Plays in real time"
      tools={
        <button type="button" onClick={run} className="v2-btn solid">
          {played ? <RotateCcw className="h-4 w-4" aria-hidden="true" /> : <Play className="h-4 w-4" aria-hidden="true" />}
          {played ? "Run again" : "Run it"}
        </button>
      }
    >
      <p className="v2-legend mb-3">
        <span><i style={{ background: "var(--rule-strong)" }} />Blank screen</span>
        <span><i style={{ background: "var(--s1)" }} />Something shows, still loading</span>
      </p>
      <div className="v2-race" ref={rootRef}>
        <div className="v2-race-x" aria-hidden="true">
          <span />
          <span />
          <p>
            {ticks.map((ms) => (
              <small key={ms} style={{ left: pct(ms) }}>{ms / 1000} s</small>
            ))}
            <b style={{ left: pct(LCP_GOAL) }}>Goal</b>
          </p>
          <span />
        </div>
        {rows.map((row) => (
          <div
            key={row.route}
            className={`v2-race-l${row.lcp > LCP_GOAL ? " slow" : ""}`}
            data-lcp={row.lcp}
            data-fcp={row.fcp}
            data-s="2"
          >
            <b>{row.name}</b>
            <span className="v2-pg" aria-hidden="true"><i /><i /><i /><i /></span>
            <p aria-hidden="true">
              <u className="w" style={{ width: pct(row.fcp) }} />
              <u className="p" style={{ left: pct(row.fcp), width: pct(row.lcp - row.fcp) }} />
              <s style={{ left: pct(LCP_GOAL) }} />
            </p>
            <em aria-hidden="true">{formatSpeed("LCP", row.lcp)}</em>
            <span className="sr-only">
              First paint after {formatSpeed("FCP", row.fcp)}, main content after {formatSpeed("LCP", row.lcp)}.
            </span>
          </div>
        ))}
      </div>
    </Section>
  );
}
