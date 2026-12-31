"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, CheckCircle2, XCircle } from "lucide-react";
import { ErrorNote, loadErrorText } from "@/components/admin/admin-page";
import { CountUp, PlayOnce } from "@/components/admin/admin-effects";
import { HeartbeatLines } from "@/components/admin/heartbeat-line";
import { Stage4Panels, type Stage4Payload } from "@/components/admin/stage4-panels";
import { formatSpeed, MIN_VISITS_FOR_SPEED, SPEED_GOALS } from "@/lib/admin/speed-goals";

const LCP_GOAL = SPEED_GOALS[1];

interface HealthPayload {
  checkedAt: string;
  services: {
    database: "ok" | "error";
    storage: "ok" | "error";
    storageBucketPrivate: boolean | null;
    emailProvider: "configured" | "not_configured";
  };
  deployment: {
    environment: string;
    commitSha: string | null;
    nodeVersion: string;
  };
  envKeys: Array<{ name: string; status: "set" | "missing" }>;
  stage3?: {
    emailEvents: {
      status: "ready" | "migration_pending" | "error";
      counts: {
        accepted: number;
        delivered: number;
        bounced: number;
        complained: number;
        failed: number;
      };
      truncated?: boolean;
    };
    heartbeats: {
      status: "ready" | "migration_pending" | "error";
      recent: Array<{
        service: string;
        ok: boolean;
        duration_ms: number;
        created_at: string;
      }>;
    };
    pageVitals: {
      status: "ready" | "migration_pending" | "error";
      summary: Array<{
        route: string;
        device: "phone" | "desktop";
        metric: string;
        p75: number;
        samples: number;
      }>;
      truncated?: boolean;
    };
  };
  stage4?: Stage4Payload;
}

export default function AdminHealthPage() {
  const [data, setData] = useState<HealthPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadHealth = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/health", { credentials: "same-origin", cache: "no-store" });
      if (!res.ok) throw new Error("Unable to probe system health.");
      const json = (await res.json()) as HealthPayload;
      setData(json);
      setError(null);
    } catch (err) {
      setError(loadErrorText(err, "Health check failed."));
    }
  }, []);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  const slowest = (data?.stage3?.pageVitals.summary ?? [])
    .filter((v) => v.metric === "LCP" && v.samples >= MIN_VISITS_FOR_SPEED)
    .sort((a, b) => b.p75 - a.p75)
    .slice(0, 6);

  return (
    <div className="space-y-6">
      <div className="v2-head">
        <div>
          <h1>System health</h1>
          <p>
            Whether the database, storage and email answer right now, and how close DevVault is to its limits.
          </p>
        </div>
      </div>

      <ErrorNote message={error} onRetry={loadHealth} />

      {!data && !error && (
        <p role="status" className="text-xs text-[var(--muted)]">Checking the services…</p>
      )}

      {data && (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="v2-glass-card">
              <p className="text-xs text-[var(--muted)]">Database</p>
              <p className="mt-1 flex items-center gap-1.5 text-sm font-semibold">
                {data.services.database === "ok" ? (
                  <>
                    <CheckCircle2 className="h-4 w-4 text-[var(--good)]" /> Healthy
                  </>
                ) : (
                  <>
                    <XCircle className="h-4 w-4 text-[var(--bad)]" /> Error
                  </>
                )}
              </p>
            </div>
            <div className="v2-glass-card">
              <p className="text-xs text-[var(--muted)]">Private Storage</p>
              <p className="mt-1 flex items-center gap-1.5 text-sm font-semibold">
                {data.services.storage === "ok" ? (
                  <>
                    <CheckCircle2 className="h-4 w-4 text-[var(--good)]" />{" "}
                    {data.services.storageBucketPrivate ? "Private OK" : "Check visibility"}
                  </>
                ) : (
                  <>
                    <XCircle className="h-4 w-4 text-[var(--bad)]" /> Error
                  </>
                )}
              </p>
            </div>
            <div className="v2-glass-card">
              <p className="text-xs text-[var(--muted)]">Email provider</p>
              <p className="mt-1 text-sm font-semibold">
                {data.services.emailProvider === "configured"
                  ? "Configured"
                  : "Not configured"}
              </p>
            </div>
            <div className="v2-glass-card">
              <p className="text-xs text-[var(--muted)]">Deployment</p>
              <p className="mt-1 font-mono text-xs font-medium text-[var(--ink)]">
                {data.deployment.environment} · {data.deployment.commitSha || "local"}
              </p>
              <p className="mt-0.5 font-mono text-[11px] text-[var(--muted)]">
                Node {data.deployment.nodeVersion}
              </p>
            </div>
          </div>

          {data.stage3 && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              <section className="v2-glass-card">
                <div className="v2-sec-h">
                  <div>
                    <h2>Email delivery (30d)</h2>
                    <p>Reported by Resend. <Link href="/admin/emails" className="font-medium text-[var(--accent-ink)] hover:underline">Open Emails</Link></p>
                  </div>
                  <span
                    className={`admin-badge ${
                      data.stage3.emailEvents.status === "ready"
                        ? "admin-badge-good"
                        : data.stage3.emailEvents.status === "error"
                          ? "admin-badge-bad"
                          : "admin-badge-warn"
                    }`}
                  >
                    {data.stage3.emailEvents.status === "ready"
                      ? "live"
                      : data.stage3.emailEvents.status === "error"
                        ? "error"
                        : "migration pending"}
                  </span>
                </div>
                {data.stage3.emailEvents.status === "error" ? (
                  <p className="text-xs text-[var(--bad)]">
                    Unable to query <code className="font-mono">email_events</code> due to a database error.
                  </p>
                ) : data.stage3.emailEvents.status === "migration_pending" ? (
                  <p className="text-xs text-[var(--muted)]">
                    Apply <code className="font-mono">20261227010000_create_admin_stage3_telemetry.sql</code> to persist <code className="font-mono">email_events</code>.
                  </p>
                ) : (
                  <>
                    <dl className="grid grid-cols-2 gap-2 text-xs">
                      <div>
                        <dt className="text-[var(--muted)]">Delivered</dt>
                        <dd className="font-mono font-medium"><CountUp value={data.stage3.emailEvents.counts.delivered} /></dd>
                      </div>
                      <div>
                        <dt className="text-[var(--muted)]">Accepted</dt>
                        <dd className="font-mono font-medium"><CountUp value={data.stage3.emailEvents.counts.accepted} /></dd>
                      </div>
                      <div>
                        <dt className="text-[var(--muted)]">Bounced</dt>
                        <dd className="font-mono font-medium"><CountUp value={data.stage3.emailEvents.counts.bounced} /></dd>
                      </div>
                      <div>
                        <dt className="text-[var(--muted)]">Failed / Complained</dt>
                        <dd className="font-mono font-medium">
                          <CountUp
                            value={
                              data.stage3.emailEvents.counts.failed +
                              data.stage3.emailEvents.counts.complained
                            }
                          />
                        </dd>
                      </div>
                    </dl>
                    {data.stage3.emailEvents.truncated && (
                      <p className="mt-2 text-[11px] text-[var(--warn)]">
                        Counts truncated at 50,000 events (scan limit reached).
                      </p>
                    )}
                  </>
                )}
              </section>

              <section className="v2-glass-card">
                <div className="v2-sec-h">
                  <div>
                    <h2>Service heartbeats</h2>
                    <p>
                      {data.envKeys.some((k) => k.name === "CRON_SECRET" && k.status === "set")
                        ? "Checked once a day, and when this page opens"
                        : "Checked only when this page opens: CRON_SECRET is not set"}
                    </p>
                  </div>
                  <span
                    className={`admin-badge ${
                      data.stage3.heartbeats.status === "ready"
                        ? "admin-badge-good"
                        : data.stage3.heartbeats.status === "error"
                          ? "admin-badge-bad"
                          : "admin-badge-warn"
                    }`}
                  >
                    {data.stage3.heartbeats.status === "ready"
                      ? "live"
                      : data.stage3.heartbeats.status === "error"
                        ? "error"
                        : "migration pending"}
                  </span>
                </div>
                {data.stage3.heartbeats.status === "error" ? (
                  <p className="text-xs text-[var(--bad)]">
                    Unable to record or query <code className="font-mono">service_checks</code> due to a database error.
                  </p>
                ) : data.stage3.heartbeats.status === "migration_pending" ? (
                  <p className="text-xs text-[var(--muted)]">
                    Apply Stage 3 telemetry migration to store <code className="font-mono">service_checks</code> history.
                  </p>
                ) : data.stage3.heartbeats.recent.length === 0 ? (
                  <p className="text-xs text-[var(--muted)]">No heartbeats recorded yet.</p>
                ) : (
                  <HeartbeatLines checks={data.stage3.heartbeats.recent} />
                )}
              </section>

              <section className="v2-glass-card">
                <div className="v2-sec-h">
                  <div>
                    <h2>Page speed (p75, 30d)</h2>
                    <p>From real visits. <Link href="/admin/speed" className="font-medium text-[var(--accent-ink)] hover:underline">Open Page speed</Link></p>
                  </div>
                  <span
                    className={`admin-badge ${
                      data.stage3.pageVitals.status === "ready"
                        ? "admin-badge-good"
                        : data.stage3.pageVitals.status === "error"
                          ? "admin-badge-bad"
                          : "admin-badge-warn"
                    }`}
                  >
                    {data.stage3.pageVitals.status === "ready"
                      ? "live"
                      : data.stage3.pageVitals.status === "error"
                        ? "error"
                        : "migration pending"}
                  </span>
                </div>
                {data.stage3.pageVitals.status === "error" ? (
                  <p className="text-xs text-[var(--bad)]">
                    Unable to query <code className="font-mono">page_vitals</code> due to a database error.
                  </p>
                ) : data.stage3.pageVitals.status === "migration_pending" ? (
                  <p className="text-xs text-[var(--muted)]">
                    Apply Stage 3 telemetry migration to collect <code className="font-mono">page_vitals</code> via <code className="font-mono">/api/ops/vitals</code>.
                  </p>
                ) : data.stage3.pageVitals.summary.length === 0 ? (
                  <p className="text-xs text-[var(--muted)]">No visits measured yet.</p>
                ) : slowest.length === 0 ? (
                  <p className="text-xs text-[var(--muted)]">
                    No screen has {MIN_VISITS_FOR_SPEED} measured visits yet, so no speed is shown.
                  </p>
                ) : (
                  <>
                    <ul className="space-y-1.5 text-xs">
                      {slowest.map((v) => (
                        <li key={`${v.route}-${v.device}-${v.metric}`} className="flex items-center justify-between">
                          <span className="font-mono text-[var(--ink)]">
                            {v.route} ({v.device === "phone" ? "phones" : "computers"})
                          </span>
                          <span className={v.p75 > LCP_GOAL.goal ? "font-semibold text-[var(--bad)]" : "text-[var(--muted)]"}>
                            {LCP_GOAL.name} {formatSpeed("LCP", v.p75)}
                          </span>
                        </li>
                      ))}
                    </ul>
                    {data.stage3.pageVitals.truncated && (
                      <p className="mt-2 text-[11px] text-[var(--warn)]">
                        Summary truncated at 50,000 samples (scan limit reached).
                      </p>
                    )}
                  </>
                )}
              </section>
            </div>
          )}

          {data.stage4 && (
            <PlayOnce>
              <Stage4Panels stage4={data.stage4} onRefresh={() => void loadHealth()} show="limits" />
            </PlayOnce>
          )}

          <Link
            href="/admin/backups"
            className="v2-glass-card flex items-center justify-between gap-3 text-[13px] font-medium"
          >
            Backups, Turn Back Time and environment keys
            <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
          </Link>
        </>
      )}
    </div>
  );
}
