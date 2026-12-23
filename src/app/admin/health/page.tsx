"use client";

import React, { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, XCircle } from "lucide-react";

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
}

export default function AdminHealthPage() {
  const [data, setData] = useState<HealthPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/admin/health", { credentials: "same-origin", cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error("Unable to probe system health.");
        return res.json() as Promise<HealthPayload>;
      })
      .then((json) => {
        if (active) setData(json);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "Health check failed.");
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h1
          className="text-3xl font-medium tracking-tight text-[var(--ink)]"
          style={{ fontFamily: "var(--font-serif)" }}
        >
          System health
        </h1>
        <p className="mt-1 text-sm text-[var(--muted)]">
          Live server connectivity and environment-key presence only. Secret values, lengths, and suffixes are never returned.
        </p>
      </div>

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-[var(--bad)]/30 bg-[var(--bad-bg)] px-3 py-2 text-xs text-[var(--bad)]">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {data && (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-[var(--rule)] bg-[var(--surface)] p-4">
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
            <div className="rounded-xl border border-[var(--rule)] bg-[var(--surface)] p-4">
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
            <div className="rounded-xl border border-[var(--rule)] bg-[var(--surface)] p-4">
              <p className="text-xs text-[var(--muted)]">Email provider</p>
              <p className="mt-1 text-sm font-semibold">
                {data.services.emailProvider === "configured"
                  ? "Configured"
                  : "Not configured"}
              </p>
            </div>
            <div className="rounded-xl border border-[var(--rule)] bg-[var(--surface)] p-4">
              <p className="text-xs text-[var(--muted)]">Deployment</p>
              <p className="mt-1 font-mono text-xs font-medium text-[var(--ink)]">
                {data.deployment.environment} · {data.deployment.commitSha || "local"}
              </p>
              <p className="mt-0.5 font-mono text-[11px] text-[var(--muted)]">
                Node {data.deployment.nodeVersion}
              </p>
            </div>
          </div>

          <section className="overflow-hidden rounded-xl border border-[var(--rule)] bg-[var(--surface)]">
            <div className="border-b border-[var(--rule)] px-4 py-3">
              <h2 className="text-sm font-semibold">Environment keys (presence only)</h2>
            </div>
            <ul className="divide-y divide-[var(--rule)]">
              {data.envKeys.map((k) => (
                <li
                  key={k.name}
                  className="flex items-center justify-between px-4 py-2.5 text-xs"
                >
                  <code className="font-mono text-[var(--ink)]">{k.name}</code>
                  <span
                    className={`admin-badge ${
                      k.status === "set" ? "admin-badge-good" : "admin-badge-warn"
                    }`}
                  >
                    {k.status}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}

