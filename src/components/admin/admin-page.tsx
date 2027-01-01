"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, RotateCcw } from "lucide-react";
import { PlayOnce } from "@/components/admin/admin-effects";
import { ProgressRing } from "@/components/admin/progress-ring";
import type { TelemetryStatus } from "@/lib/admin/telemetry";

/** What to say when a request failed. The browser's own words ("Failed to fetch") help nobody. */
export function loadErrorText(err: unknown, fallback: string): string {
  if (err instanceof TypeError) {
    return navigator.onLine ? "DevVault did not answer. Try again in a moment." : "You are offline.";
  }
  return err instanceof Error ? err.message : fallback;
}

/** Sends one change. Never throws, so a lost connection is reported like any other failure. */
export async function sendChange(
  url: string,
  method: "POST" | "PATCH",
  body: Record<string, unknown>,
  fallback: string
): Promise<{ ok: true; json: { notice?: string } | null } | { ok: false; message: string }> {
  try {
    const res = await fetch(url, {
      method,
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => null);
    return res.ok ? { ok: true, json } : { ok: false, message: json?.message || fallback };
  } catch {
    const why = navigator.onLine ? "DevVault did not answer" : "You are offline";
    return { ok: false, message: `${why}, so the change may not be saved. Reload to check.` };
  }
}

export function ErrorNote({ message, onRetry }: { message: string | null; onRetry: () => void }) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-3 rounded-lg border border-[color:color-mix(in_srgb,var(--bad)_30%,transparent)] bg-[var(--bad-bg)] px-3 py-2 text-[13px] text-[var(--bad)]"
    >
      <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="flex-1">{message}</span>
      <button type="button" onClick={onRetry} className="admin-btn text-[13px]">
        <RotateCcw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" /> Reload
      </button>
    </div>
  );
}

/** Loads one admin route. A reload keeps the old data on screen until the new answer is in. */
export function useAdminData<T>(url: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);

  const reload = useCallback(async () => {
    const id = ++request.current;
    setError(null);
    try {
      const res = await fetch(url, { credentials: "same-origin", cache: "no-store" });
      const json = await res.json().catch(() => null);
      if (id !== request.current) return;
      if (!res.ok || !json) {
        setError(json?.message || "This page could not be loaded.");
        return;
      }
      setData(json as T);
    } catch (err) {
      if (id !== request.current) return;
      setError(loadErrorText(err, "This page could not be loaded."));
    }
  }, [url]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { data, error, reload };
}

export function PageHead({
  title,
  children,
  tools,
}: {
  title: string;
  children: React.ReactNode;
  tools?: React.ReactNode;
}) {
  return (
    <div className="v2-head">
      <div>
        <h1>{title}</h1>
        <p>{children}</p>
      </div>
      {tools}
    </div>
  );
}

export function LoadState({
  error,
  loading,
  onRetry,
}: {
  error: string | null;
  loading: boolean;
  onRetry: () => void;
}) {
  if (error) {
    return <ErrorNote message={error} onRetry={onRetry} />;
  }
  if (!loading) return null;
  return (
    <div role="status" className="space-y-4">
      <span className="sr-only">Loading…</span>
      <div className="v2-glass-card h-24 animate-pulse" />
      <div className="v2-glass-card h-64 animate-pulse" />
    </div>
  );
}

/** Says why a page has no numbers, or only some of them. Nothing when all is well. */
export function SourceNote({
  status,
  truncated,
  migration,
  what,
}: {
  status: TelemetryStatus;
  truncated: boolean;
  migration: string;
  what: string;
}) {
  if (status === "ready" && !truncated) return null;
  return (
    <p
      role={status === "error" ? "alert" : "status"}
      className={`rounded-lg border px-4 py-3 text-[13px] ${
        status === "error"
          ? "border-[color:color-mix(in_srgb,var(--bad)_30%,transparent)] bg-[var(--bad-bg)] text-[var(--bad)]"
          : "border-[color:color-mix(in_srgb,var(--warn)_30%,transparent)] bg-[var(--warn-bg)] text-[var(--warn)]"
      }`}
    >
      {status === "migration_pending" ? (
        <>
          {what} are not stored yet. Apply <code className="font-mono">{migration}</code> to the database to start.
        </>
      ) : status === "error" ? (
        <>{what} could not be read from the database, so no totals are shown.</>
      ) : (
        <>Totals are partial: one scan reads at most 50,000 rows.</>
      )}
    </p>
  );
}

export function Section({
  title,
  sub,
  tools,
  children,
}: {
  title: string;
  sub?: React.ReactNode;
  tools?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="v2-glass-card min-w-0">
      <div className="v2-panel-head">
        <div>
          <h2>{title}</h2>
          {sub && <p>{sub}</p>}
        </div>
        {tools}
      </div>
      {children}
    </section>
  );
}

export function Figures({
  items,
}: {
  /** With `of`, the figure is the share of that total and is drawn as a ring. */
  items: Array<
    | { label: string; value: React.ReactNode; note: string; of?: undefined }
    | { label: string; value: number; of: number; tone?: string; note: string }
  >;
}) {
  return (
    <dl className="v2-figs">
      {items.map((item) => (
        <div key={item.label} className={item.of === undefined ? undefined : "share"}>
          <dt>{item.label}</dt>
          <dd>
            {item.of === undefined ? (
              item.value
            ) : (
              <ProgressRing value={item.value} max={item.of} label={item.label} tone={item.tone} />
            )}
          </dd>
          <small>{item.note}</small>
        </div>
      ))}
    </dl>
  );
}

export function Meter({
  value,
  max,
  label,
  tone = "var(--s2)",
}: {
  value: number;
  max: number;
  label: string;
  tone?: string;
}) {
  return (
    <span className="v2-meter">
      <span aria-hidden="true">
        <i style={{ width: `${max > 0 ? Math.min(100, (value / max) * 100) : 0}%`, background: tone }} />
      </span>
      {label}
    </span>
  );
}

export function DataTable({
  caption,
  head,
  children,
}: {
  caption: string;
  head: Array<{ label: string; number?: boolean }>;
  children: React.ReactNode;
}) {
  return (
    <PlayOnce className="v2-table" role="region" aria-label={caption} tabIndex={0}>
      <table>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {head.map(({ label, number }) => (
              <th key={label} scope="col" className={number ? "n" : undefined}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </PlayOnce>
  );
}
