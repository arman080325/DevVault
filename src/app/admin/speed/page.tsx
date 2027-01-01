"use client";

import React, { useState } from "react";
import { Ban, Check, Gauge } from "lucide-react";
import {
  DataTable,
  LoadState,
  Meter,
  PageHead,
  Section,
  SourceNote,
  useAdminData,
} from "@/components/admin/admin-page";
import { ProgressRing } from "@/components/admin/progress-ring";
import { SpeedRace } from "@/components/admin/speed-race";
import type { SpeedReport } from "@/lib/admin/speed";
import { formatSpeed, SPEED_GOALS } from "@/lib/admin/speed-goals";

type Device = "phone" | "desktop";

export default function AdminSpeedPage() {
  const { data, error, reload } = useAdminData<SpeedReport>("/api/admin/speed");
  const [picked, setPicked] = useState<Device | null>(null);

  const screens = data?.screens ?? [];
  // Opens on the device that has visits, until somebody chooses.
  const device = picked ?? (screens.some((s) => s.device === "phone") ? "phone" : "desktop");
  const mine = screens.filter((s) => s.device === device);
  const visits = mine.reduce((sum, s) => sum + s.visits, 0);
  const share = (n: number) => (visits > 0 ? Math.round((n / visits) * 100) : 0);

  const measured = mine.filter((s) => SPEED_GOALS.some((g) => s.metrics[g.id] !== null));
  const misses = measured
    .flatMap((screen) => {
      const goal = SPEED_GOALS.find((g) => (screen.metrics[g.id] ?? 0) > g.goal);
      return goal ? [{ screen, goal, value: screen.metrics[goal.id] as number }] : [];
    })
    .sort((a, b) => b.screen.visits - a.screen.visits);

  const title =
    measured.length === 0
      ? "Page speed"
      : misses.length === 0
        ? "Every measured screen is fast enough"
        : `${misses.length} ${misses.length === 1 ? "screen misses" : "screens miss"} a speed goal`;

  return (
    <div className="space-y-5">
      <PageHead
        title={title}
        tools={
          <div className="v2-seg" role="group" aria-label="Device">
            {(["phone", "desktop"] as const).map((d) => (
              <button key={d} type="button" aria-pressed={device === d} onClick={() => setPicked(d)}>
                {d === "phone" ? "Phones" : "Computers"}
              </button>
            ))}
          </div>
        }
      >
        What three out of four visits get {device === "phone" ? "on phones" : "on computers"}, over the last{" "}
        {data?.days ?? 30} days. No account is stored with a visit.
      </PageHead>

      <LoadState error={error} loading={!data} onRetry={reload} />

      {data && (
        <>
          <SourceNote
            status={data.status}
            truncated={data.truncated}
            migration="20261227010000_create_admin_stage3_telemetry.sql"
            what="Page visits"
          />

          {data.status === "ready" && mine.length === 0 && (
            <Section title="No visits yet">
              <p className="text-[13px] text-[var(--muted)]">
                Nobody has opened DevVault {device === "phone" ? "on a phone" : "on a computer"} in the last {data.days} days.
              </p>
            </Section>
          )}

          <SpeedRace screens={mine} />

          {mine.length > 0 && (
            <Section
              title="Against the goals"
              sub="Goals: something shows within 1.8 s, main content within 2.5 s, a tap is answered within 200 ms, and the layout moves by less than 0.1"
              tools={
                measured.length > 0 ? (
                  <ProgressRing
                    value={measured.length - misses.length}
                    max={measured.length}
                    label="Screens that meet every goal"
                    caption="Fast enough"
                  />
                ) : undefined
              }
            >
              <DataTable
                caption="Speed of each screen against the goals"
                head={[
                  { label: "Screen" },
                  { label: "Share of visits" },
                  ...SPEED_GOALS.map((g) => ({ label: g.name })),
                ]}
              >
                {mine.map((s) => (
                  <tr key={s.route}>
                    <th scope="row">{s.name}</th>
                    <td>
                      <Meter value={s.visits} max={visits} label={`${share(s.visits)}% (${s.visits})`} />
                    </td>
                    {SPEED_GOALS.map((g) => {
                      const value = s.metrics[g.id];
                      if (value === null) {
                        return (
                          <td key={g.id} className="text-[var(--muted)]">
                            Under {data.minVisits} visits
                          </td>
                        );
                      }
                      const ok = value <= g.goal;
                      return (
                        <td key={g.id}>
                          <span className={`v2-vit${ok ? "" : " no"}`}>
                            {ok ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Ban className="h-3.5 w-3.5" aria-hidden="true" />}
                            {formatSpeed(g.id, value)}
                            <span className="sr-only">{ok ? ", meets the goal" : ", misses the goal"}</span>
                          </span>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </DataTable>
              <p className="mt-3 text-[13px] text-[var(--muted)]">
                A value shows once {data.minVisits} visits are behind it. One person&apos;s connection should not decide it.
              </p>
            </Section>
          )}

          {misses.length > 0 && (
            <Section title="What to fix first" sub="Slow screens that many people open">
              <ol className="v2-rows">
                {misses.map(({ screen, goal, value }) => (
                  <li key={screen.route}>
                    <Gauge className="h-5 w-5 shrink-0 text-[var(--bad)]" aria-hidden="true" />
                    <span>
                      <b>{screen.name}: {goal.tip.charAt(0).toLowerCase() + goal.tip.slice(1)}</b>
                      <small>
                        {goal.name}: {formatSpeed(goal.id, value)}, goal {formatSpeed(goal.id, goal.goal)}. {share(screen.visits)}% of these visits open it.
                      </small>
                    </span>
                  </li>
                ))}
              </ol>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
