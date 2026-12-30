"use client";

import React, { useCallback, useEffect, useRef } from "react";
import { useVisibleLoop } from "@/components/admin/admin-effects";
import { useAdminMotion } from "@/components/admin/admin-motion-context";

export interface HeartbeatCheck {
  service: string;
  ok: boolean;
  duration_ms: number;
  created_at: string;
}

const WIDTH = 300;
const HEIGHT = 60;
const BASELINE = 34;
const MS_PER_PIXEL = 11;
const GAP = 14;
/** The moment drawn when motion is paused: one full, readable trace. */
const STILL_AT = 5200;

/** One heartbeat, as height over the part `p` (0 to 1) of its period. */
function beat(p: number): number {
  if (p < 0.1) return 0;
  if (p < 0.16) return -5 * Math.sin(((p - 0.1) / 0.06) * Math.PI);
  if (p < 0.2) return 0;
  if (p < 0.225) return 5 * ((p - 0.2) / 0.025);
  if (p < 0.25) return 5 - 26 * ((p - 0.225) / 0.025);
  if (p < 0.28) return -21 + 30 * ((p - 0.25) / 0.03);
  if (p < 0.3) return 9 - 9 * ((p - 0.28) / 0.02);
  if (p < 0.42) return -6 * Math.sin(((p - 0.3) / 0.12) * Math.PI);
  return 0;
}

/** A slower service beats slower. A failed last check beats weakly and unevenly. */
function EcgCanvas({ ok, latencyMs }: { ok: boolean; latencyMs: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const colorRef = useRef("");
  const { shouldPause } = useAdminMotion();

  const draw = useCallback(
    (now: number) => {
      const canvas = ref.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) return;
      if (!colorRef.current) colorRef.current = getComputedStyle(canvas).color;

      const period = ok ? 900 + Math.min(latencyMs, 1500) : 1700;
      const height = (at: number) => {
        const index = Math.floor(at / period);
        const p = (((at % period) + period) % period) / period;
        return ok ? beat(p) : beat(index % 3 === 1 ? (p + 0.78) % 1 : p) * 0.62;
      };

      const head = (now / MS_PER_PIXEL) % WIDTH;
      ctx.clearRect(0, 0, WIDTH, HEIGHT);
      ctx.strokeStyle = colorRef.current;
      ctx.fillStyle = colorRef.current;
      ctx.lineWidth = 3;
      ctx.lineJoin = "round";
      for (const [from, to] of [
        [0, head],
        [head + GAP, WIDTH],
      ]) {
        ctx.beginPath();
        for (let x = from; x <= to; x += 1.5) {
          const age = (head - x + (x > head ? WIDTH : 0)) * MS_PER_PIXEL;
          const y = BASELINE + height(now - age);
          if (x === from) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(head, BASELINE + height(now), 4.5, 0, Math.PI * 2);
      ctx.fill();
    },
    [ok, latencyMs]
  );

  useVisibleLoop(ref, draw, !shouldPause);

  useEffect(() => {
    const repaint = () => {
      colorRef.current = "";
      if (shouldPause) draw(STILL_AT);
    };
    repaint();
    const observer = new MutationObserver(repaint);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => observer.disconnect();
  }, [draw, shouldPause]);

  return (
    <canvas
      ref={ref}
      width={WIDTH}
      height={HEIGHT}
      className="v2-ecg"
      data-bad={!ok}
      aria-hidden="true"
    />
  );
}

/** One line per service, drawn from its recorded checks (newest first). */
export function HeartbeatLines({ checks }: { checks: HeartbeatCheck[] }) {
  const services = new Map<string, HeartbeatCheck[]>();
  for (const check of checks) {
    services.set(check.service, [...(services.get(check.service) ?? []), check]);
  }

  return (
    <ul className="divide-y divide-[var(--rule)]">
      {Array.from(services, ([service, list]) => {
        const latest = list[0];
        const average = Math.round(
          list.reduce((sum, check) => sum + check.duration_ms, 0) / list.length
        );
        const failed = list.filter((check) => !check.ok).length;
        return (
          <li key={service} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5">
            <div className="min-w-0 text-xs">
              <p className="text-sm font-medium capitalize text-[var(--ink)]">{service}</p>
              <p className="text-[var(--muted)]">
                {latest.ok ? "Answered" : "Failed"} in {latest.duration_ms} ms
              </p>
              <p className="text-[var(--muted)]">
                Average {average} ms over {list.length} {list.length === 1 ? "check" : "checks"}
                {failed > 0 && `, ${failed} failed`}
              </p>
            </div>
            <EcgCanvas ok={latest.ok} latencyMs={latest.duration_ms} />
          </li>
        );
      })}
    </ul>
  );
}
