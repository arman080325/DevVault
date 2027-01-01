"use client";

import React, { useRef } from "react";
import { useInView } from "motion/react";
import { CountUp } from "@/components/admin/admin-effects";
import { useAdminMotion } from "@/components/admin/admin-motion-context";

/** A whole percentage that never says 100% or 0% unless it is exactly that. Null when there is nothing to measure. */
export function wholePercent(value: number, max: number): number | null {
  if (!(max > 0)) return null;
  if (value <= 0) return 0;
  if (value >= max) return 100;
  return Math.min(99, Math.max(1, Math.round((value / max) * 100)));
}

/** Space between the two arcs, as a share of the circle. Their rounded ends take up most of it. */
const GAP = 5;

/** A share of a total, drawn as a ring that fills when it comes into view. */
export function ProgressRing({
  value,
  max,
  label,
  caption,
  tone = "var(--accent)",
}: {
  value: number;
  max: number;
  /** What the share is, for screen readers and on hover. */
  label: string;
  caption?: string;
  tone?: string;
}) {
  const { shouldPause } = useAdminMotion();
  const ref = useRef<HTMLSpanElement>(null);
  const seen = useInView(ref, { once: true });
  const percent = wholePercent(value, max);
  const filled = percent !== null && (shouldPause || seen) ? percent : 0;
  const rest = filled === 0 ? 100 : Math.max(0, 100 - filled - 2 * GAP);
  const text = percent === null ? `${label}: none yet` : `${label}: ${percent}% (${value} of ${max})`;

  return (
    <span ref={ref} className="v2-ring" role="img" aria-label={text} title={text}>
      <span>
        <svg viewBox="0 0 100 100" aria-hidden="true">
          <circle
            className="rest"
            cx="50"
            cy="50"
            r="45"
            pathLength={100}
            strokeDasharray={`${rest} 100`}
            strokeDashoffset={filled === 0 ? 0 : -(filled + GAP)}
            opacity={rest > 0 ? 1 : 0}
          />
          <circle
            className="fill"
            cx="50"
            cy="50"
            r="45"
            pathLength={100}
            stroke={tone}
            strokeDasharray={`${filled} 100`}
            // Rounded ends would close the last few percent, so 99% would look finished.
            strokeLinecap={filled > 95 && filled < 100 ? "butt" : "round"}
            opacity={filled > 0 ? 1 : 0}
          />
        </svg>
        <b>{percent === null ? "–" : <CountUp value={percent} suffix="%" />}</b>
      </span>
      {caption && <small>{caption}</small>}
    </span>
  );
}
