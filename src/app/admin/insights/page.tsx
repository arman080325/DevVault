"use client";

import React, { useEffect, useState } from "react";
import type { AdminInsightsData } from "@/lib/admin/queries";
import { ErrorNote, loadErrorText } from "@/components/admin/admin-page";
import { CountUp } from "@/components/admin/admin-effects";
import { DailyBarChart, DistributionBars } from "@/components/admin/admin-charts";
import { LibraryHoursCalendar } from "@/components/admin/library-hours-calendar";

export default function AdminInsightsPage() {
  const [range, setRange] = useState<7 | 30 | 90>(30);
  const [data, setData] = useState<AdminInsightsData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setError(null);
    fetch(`/api/admin/insights?range=${range}`, {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (res) => {
        if (!res.ok) throw new Error("Unable to load library insights.");
        return res.json() as Promise<AdminInsightsData>;
      })
      .then((json) => {
        if (active) setData(json);
      })
      .catch((err) => {
        if (active) setError(loadErrorText(err, "Failed to load."));
      });
    return () => {
      active = false;
    };
  }, [range, attempt]);

  return (
    <div className="space-y-6">
      <div className="v2-head">
        <div>
          <h1>Library insights</h1>
          <p>
            Aggregate platform, category, and status totals across vaults. All times UTC — no individual links or notes are exposed.
          </p>
        </div>
        <div className="v2-seg" role="group" aria-label="Insights range">
          {([7, 30, 90] as const).map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => setRange(d)}
              aria-pressed={range === d}
            >
              {d}d
            </button>
          ))}
        </div>
      </div>

      <ErrorNote message={error} onRetry={() => setAttempt((n) => n + 1)} />

      {!data && !error && (
        <p role="status" className="text-xs text-[var(--muted)]">Loading insights…</p>
      )}

      {data?.truncated && (
        <div role="status" className="rounded-lg border border-[color:color-mix(in_srgb,var(--warn)_35%,transparent)] bg-[var(--warn-bg)] px-3 py-2 text-xs text-[var(--ink)]">
          Scan limit reached (50,000 resource rows). Insights totals reflect the scanned prefix only.
        </div>
      )}

      {data && (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="v2-glass-card">
              <p className="text-xs text-[var(--muted)]">Total resources</p>
              <p className="mt-1 font-mono text-2xl font-medium"><CountUp value={data.totalResources} /></p>
            </div>
            <div className="v2-glass-card">
              <p className="text-xs text-[var(--muted)]">Saved in last {range}d</p>
              <p className="mt-1 font-mono text-2xl font-medium"><CountUp value={data.resourcesInRange} /></p>
            </div>
            <div className="v2-glass-card">
              <p className="text-xs text-[var(--muted)]">Total collections</p>
              <p className="mt-1 font-mono text-2xl font-medium"><CountUp value={data.totalCollections} /></p>
            </div>
          </div>

          <LibraryHoursCalendar
            shown={data.patternsShown}
            rangeDays={range}
            utcHeatmap={data.utcHeatmap}
            utcCalendar={data.utcCalendar}
            eveningPctUtc={data.eveningPctUtc}
            busiestUtcSlot={data.busiestUtcSlot}
          />

          <section className="v2-glass-card">
            <h2 className="mb-3 text-sm font-semibold">Daily captures ({range}d)</h2>
            <DailyBarChart
              points={data.dailyCaptures}
              label={`Daily captures over ${range} days`}
              tone="var(--s2)"
            />
          </section>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <section className="v2-glass-card">
              <h2 className="mb-3 text-sm font-semibold">By platform</h2>
              <DistributionBars items={data.byPlatform} tone="var(--s1)" />
            </section>
            <section className="v2-glass-card">
              <h2 className="mb-3 text-sm font-semibold">By category</h2>
              <DistributionBars items={data.byCategory} tone="var(--s2)" />
            </section>
            <section className="v2-glass-card">
              <h2 className="mb-3 text-sm font-semibold">By status</h2>
              <DistributionBars items={data.byStatus} tone="var(--s3)" />
            </section>
          </div>

          {data.monthlyCaptures.length > 0 && (
            <section className="v2-glass-card">
              <h2 className="mb-3 text-sm font-semibold">Monthly activity</h2>
              <DailyBarChart
                points={data.monthlyCaptures.map((m) => ({
                  date: m.month,
                  count: m.count,
                }))}
                label="Monthly resource captures"
                tone="var(--s3)"
              />
            </section>
          )}
        </>
      )}
    </div>
  );
}
