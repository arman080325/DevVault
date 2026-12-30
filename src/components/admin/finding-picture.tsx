import React from "react";
import type { AdminOverviewData } from "@/lib/admin/queries";

type Finding = AdminOverviewData["whatStandsOut"][number];

/** A small drawing of the fact beside it. The text carries the same numbers. */
export function FindingPicture({ finding }: { finding: Finding }) {
  if (finding.hours) {
    const max = Math.max(1, ...finding.hours);
    return (
      <span className="v2-mini">
        {finding.hours.map((count, hour) => (
          <i
            key={hour}
            className={hour >= 18 ? "hot" : undefined}
            style={{ height: `${Math.max(4, (count / max) * 100)}%` }}
          />
        ))}
      </span>
    );
  }

  if (finding.goal) {
    return (
      <span className="v2-goal">
        <u style={{ width: `${finding.goal.pct}%` }} />
        <s style={{ left: `${finding.goal.target}%` }} />
      </span>
    );
  }

  return (
    <span className="v2-dots">
      {Array.from({ length: finding.totalDots }, (_, i) => (
        <i key={i} className={i < finding.hotDots ? "hot" : undefined} />
      ))}
    </span>
  );
}
