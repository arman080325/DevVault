"use client";

import React, { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { ErrorNote, loadErrorText } from "@/components/admin/admin-page";
import { CountUp } from "@/components/admin/admin-effects";
import { FindingPicture } from "@/components/admin/finding-picture";
import { ProgressRing } from "@/components/admin/progress-ring";
import type { AdminOverviewData } from "@/lib/admin/queries";
import {
  BetaFunnelRiver,
  DailyBarChart,
  FeedbackFlowChart,
  GateChecklist,
  Sparkline,
} from "@/components/admin/admin-charts";

const OverviewReplay = dynamic(
  () => import("@/components/admin/overview-replay").then((m) => m.OverviewReplay),
  {
    ssr: false,
    loading: () => (
      <div className="v2-replay h-64 animate-pulse" aria-label="Loading replay" />
    ),
  }
);

export default function AdminOverviewPage() {
  const router = useRouter();
  const [range, setRange] = useState<7 | 30 | 90>(30);
  const [data, setData] = useState<AdminOverviewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    fetch(`/api/admin/overview?range=${range}`, {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (res) => {
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.message || "Failed to load overview metrics.");
        }
        return res.json() as Promise<AdminOverviewData>;
      })
      .then((json) => {
        if (active) setData(json);
      })
      .catch((err) => {
        if (active) setError(loadErrorText(err, "Failed to load overview."));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [range, attempt]);

  return (
    <div className="space-y-6">
      <div className="v2-head">
        <div>
          <h1>Overview</h1>
          <p>
            Live aggregates from DevVault. Counts only — vault titles, URLs, and notes are never fetched.
          </p>
        </div>
        <div className="v2-seg" role="group" aria-label="Time range">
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

      {loading && !data && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="v2-glass-card h-28 animate-pulse"
            />
          ))}
        </div>
      )}

      {data?.truncated && (
        <p role="status" className="text-xs text-[var(--warn)]">
          Some totals are partial: one scan reads at most 50,000 rows.
        </p>
      )}

      {data && (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div className="v2-glass-card">
              <p className="text-xs font-medium text-[var(--muted)]">Registered users</p>
              <p className="mt-1 font-mono text-2xl font-medium text-[var(--ink)]">
                <CountUp value={data.kpis.registeredUsers} />
              </p>
              <p className="mt-1 text-xs text-[var(--muted)]">
                {data.kpis.totalCollections} collections total
              </p>
            </div>
            <div className="v2-glass-card flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-medium text-[var(--muted)]">Active beta testers</p>
                <p className="mt-1 font-mono text-2xl font-medium text-[var(--ink)]">
                  <CountUp value={data.kpis.activeTesters} />
                </p>
                <p className="mt-1 text-xs text-[var(--muted)]">
                  {data.kpis.invitedTesters} awaiting activation
                </p>
              </div>
              {data.kpis.activeTesters + data.kpis.invitedTesters > 0 && (
                <ProgressRing
                  value={data.kpis.activeTesters}
                  max={data.kpis.activeTesters + data.kpis.invitedTesters}
                  label="Invited testers who joined"
                  caption="Joined"
                />
              )}
            </div>
            <div className="v2-glass-card">
              <p className="text-xs font-medium text-[var(--muted)]">
                Resources saved ({range}d)
              </p>
              <p className="mt-1 font-mono text-2xl font-medium text-[var(--ink)]">
                <CountUp value={data.kpis.resourcesInRange} />
              </p>
              <Sparkline points={data.dailyCaptures} />
            </div>
            <div className="v2-glass-card flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-medium text-[var(--muted)]">Open feedback</p>
                <p className="mt-1 font-mono text-2xl font-medium text-[var(--ink)]">
                  <CountUp value={data.kpis.openFeedback} />
                </p>
                <p className="mt-1 text-xs text-[var(--muted)]">
                  {data.kpis.criticalOpen} critical · {data.kpis.highOpen} high ·{" "}
                  {data.kpis.resolvedFeedback} closed
                </p>
              </div>
              {data.kpis.openFeedback + data.kpis.resolvedFeedback > 0 && (
                <ProgressRing
                  value={data.kpis.resolvedFeedback}
                  max={data.kpis.openFeedback + data.kpis.resolvedFeedback}
                  label="Feedback closed"
                  caption="Closed"
                />
              )}
            </div>
          </div>

          <OverviewReplay
            range={range}
            onRangeChange={setRange}
            historyStatus={data.historyStatus}
            history={data.history}
          />

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <section className="v2-glass-card">
              <div className="v2-sec-h">
                <div>
                  <h2>Needs you</h2>
                  <p>Live items requiring triage or follow-up</p>
                </div>
                <Link
                  href="/admin/feedback"
                  className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-ink)] hover:underline"
                >
                  Open queue <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
              {data.needsAttention.length === 0 ? (
                <p className="text-xs text-[var(--muted)]">
                  No urgent items right now.
                </p>
              ) : (
                <ul className="space-y-2">
                  {data.needsAttention.map((item) => (
                    <li key={item.id}>
                      <Link
                        href={item.href}
                        className="flex items-start justify-between gap-3 rounded-xl border border-[var(--rule)] bg-[color:color-mix(in_srgb,var(--sunken)_55%,transparent)] px-3 py-2.5 transition-colors hover:border-[color:color-mix(in_srgb,var(--accent)_40%,transparent)]"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-[var(--ink)]">
                            {item.label}
                          </p>
                          <p className="mt-0.5 text-[11px] text-[var(--muted)]">
                            {item.detail}
                          </p>
                        </div>
                        <span
                          className={`admin-badge shrink-0 ${
                            item.tone === "bad"
                              ? "admin-badge-bad"
                              : item.tone === "warn"
                                ? "admin-badge-warn"
                                : "admin-badge-info"
                          }`}
                        >
                          {item.tone === "bad" ? "urgent" : item.tone === "warn" ? "review" : "info"}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="v2-glass-card">
              <div className="v2-sec-h">
                <div>
                  <h2>What stands out</h2>
                  <p>Real signals computed from live DevVault counts</p>
                </div>
              </div>
              {data.whatStandsOut.length === 0 ? (
                <p className="text-xs text-[var(--muted)]">
                  No notable anomalies in the current {range}d window.
                </p>
              ) : (
                <ul className="v2-finds">
                  {data.whatStandsOut.map((finding) => (
                    <li key={finding.id}>
                      <button
                        type="button"
                        onClick={() => router.push(finding.href)}
                      >
                        <span aria-hidden="true">
                          <FindingPicture finding={finding} />
                        </span>
                        <span>
                          <b>{finding.title}</b>
                          <small>{finding.detail}</small>
                        </span>
                        <ArrowRight className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <section className="v2-glass-card">
            <div className="v2-sec-h">
              <div>
                <h2>Beta release readiness</h2>
              </div>
              <Link
                href="/admin/feedback"
                className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-ink)] hover:underline"
              >
                Triage feedback <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
            <GateChecklist gate={data.gate} />
          </section>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <section className="v2-glass-card">
              <h2 className="mb-3 text-sm font-semibold text-[var(--ink)]">
                Resources captured per day ({range}d)
              </h2>
              <DailyBarChart
                points={data.dailyCaptures}
                label={`Resources captured per day over ${range} days`}
              />
            </section>
            <section className="v2-glass-card">
              <h2 className="mb-3 text-sm font-semibold text-[var(--ink)]">
                Feedback opened vs. resolved ({range}d)
              </h2>
              <FeedbackFlowChart points={data.feedbackFlow} />
            </section>
          </div>

          <section className="v2-glass-card">
            <h2 className="mb-3 text-sm font-semibold text-[var(--ink)]">
              Beta tester funnel
            </h2>
            <BetaFunnelRiver funnel={data.funnel} />
          </section>

          {data.unavailableMetrics.length > 0 && (
            <section className="v2-glass-card">
              <p className="text-xs font-semibold text-[var(--ink)]">
                Not measured
              </p>
              <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs text-[var(--muted)]">
                {data.unavailableMetrics.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
