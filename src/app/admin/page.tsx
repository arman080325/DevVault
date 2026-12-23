"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { AlertCircle, ArrowRight } from "lucide-react";
import type { AdminOverviewData } from "@/lib/admin/queries";
import {
  BetaFunnelRiver,
  DailyBarChart,
  FeedbackFlowChart,
  GateChecklist,
  Sparkline,
} from "@/components/admin/admin-charts";

export default function AdminOverviewPage() {
  const [range, setRange] = useState<7 | 30 | 90>(30);
  const [data, setData] = useState<AdminOverviewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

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
        if (active) setError(err instanceof Error ? err.message : "Failed to load overview.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [range]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1
            className="text-3xl font-medium tracking-tight text-[var(--ink)]"
            style={{ fontFamily: "var(--font-serif)" }}
          >
            Overview
          </h1>
          <p className="mt-1 text-sm text-[var(--muted)]">
            Live aggregates from DevVault. Counts only — vault titles, URLs, and notes are never fetched.
          </p>
        </div>
        <div className="inline-flex rounded-lg border border-[var(--rule)] bg-[var(--surface)] p-1 text-xs">
          {([7, 30, 90] as const).map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => setRange(d)}
              aria-pressed={range === d}
              className={`rounded-md px-3 py-1.5 font-medium transition-colors ${
                range === d
                  ? "bg-[var(--accent)] text-[var(--on-accent)]"
                  : "text-[var(--muted)] hover:text-[var(--ink)]"
              }`}
            >
              {d}d
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-[var(--bad)]/30 bg-[var(--bad-bg)] px-4 py-3 text-sm text-[var(--bad)]"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading && !data && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-28 animate-pulse rounded-xl border border-[var(--rule)] bg-[var(--surface)]"
            />
          ))}
        </div>
      )}

      {data && (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-[var(--rule)] bg-[var(--surface)] p-4">
              <p className="text-xs font-medium text-[var(--muted)]">Registered users</p>
              <p className="mt-1 font-mono text-2xl font-medium text-[var(--ink)]">
                {data.kpis.registeredUsers}
              </p>
              <p className="mt-1 text-xs text-[var(--muted)]">
                {data.kpis.totalCollections} collections total
              </p>
            </div>
            <div className="rounded-xl border border-[var(--rule)] bg-[var(--surface)] p-4">
              <p className="text-xs font-medium text-[var(--muted)]">Active beta testers</p>
              <p className="mt-1 font-mono text-2xl font-medium text-[var(--ink)]">
                {data.kpis.activeTesters}
              </p>
              <p className="mt-1 text-xs text-[var(--muted)]">
                {data.kpis.invitedTesters} awaiting activation
              </p>
            </div>
            <div className="rounded-xl border border-[var(--rule)] bg-[var(--surface)] p-4">
              <p className="text-xs font-medium text-[var(--muted)]">
                Resources saved ({range}d)
              </p>
              <p className="mt-1 font-mono text-2xl font-medium text-[var(--ink)]">
                {data.kpis.resourcesInRange}
              </p>
              <Sparkline points={data.dailyCaptures} />
            </div>
            <div className="rounded-xl border border-[var(--rule)] bg-[var(--surface)] p-4">
              <p className="text-xs font-medium text-[var(--muted)]">Open feedback</p>
              <p className="mt-1 font-mono text-2xl font-medium text-[var(--ink)]">
                {data.kpis.openFeedback}
              </p>
              <p className="mt-1 text-xs text-[var(--muted)]">
                {data.kpis.criticalOpen} critical · {data.kpis.highOpen} high ·{" "}
                {data.kpis.resolvedFeedback} closed
              </p>
            </div>
          </div>

          <section className="rounded-xl border border-[var(--rule)] bg-[var(--surface)] p-5">
            <div className="mb-4 flex items-center justify-between gap-2">
              <h2
                className="text-xl font-medium text-[var(--ink)]"
                style={{ fontFamily: "var(--font-serif)" }}
              >
                Beta release readiness
              </h2>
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
            <section className="rounded-xl border border-[var(--rule)] bg-[var(--surface)] p-5">
              <h2 className="mb-3 text-sm font-semibold text-[var(--ink)]">
                Resources captured per day ({range}d)
              </h2>
              <DailyBarChart
                points={data.dailyCaptures}
                label={`Resources captured per day over ${range} days`}
              />
            </section>
            <section className="rounded-xl border border-[var(--rule)] bg-[var(--surface)] p-5">
              <h2 className="mb-3 text-sm font-semibold text-[var(--ink)]">
                Feedback opened vs. resolved ({range}d)
              </h2>
              <FeedbackFlowChart points={data.feedbackFlow} />
            </section>
          </div>

          <section className="rounded-xl border border-[var(--rule)] bg-[var(--surface)] p-5">
            <h2 className="mb-3 text-sm font-semibold text-[var(--ink)]">
              Beta tester funnel
            </h2>
            <BetaFunnelRiver funnel={data.funnel} />
          </section>

          {data.unavailableMetrics.length > 0 && (
            <section className="rounded-xl border border-[var(--rule)] bg-[var(--sunken)]/50 p-4">
              <p className="text-xs font-semibold text-[var(--ink)]">
                Metrics not yet instrumented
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

