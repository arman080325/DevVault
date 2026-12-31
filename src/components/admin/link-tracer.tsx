"use client";

import React, { useRef, useState } from "react";
import { Ban, Check, Clock, ImageIcon } from "lucide-react";
import { useAdminMotion } from "@/components/admin/admin-motion-context";
import { Section } from "@/components/admin/admin-page";
import type { LookupTrace } from "@/lib/admin/lookups";

const LIMIT_MS = 8000;

const STEPS = [
  { id: "check", name: "Check the address", detail: "Only http and https. Private addresses are refused" },
  { id: "cache", name: "Look in the cache", detail: "Kept by each server while it runs" },
  { id: "reader", name: "Choose the reader", detail: "GitHub, YouTube, Instagram or any website" },
  { id: "fetch", name: "Fetch the page", detail: "At most 5 redirects and 1 MB" },
  { id: "read", name: "Read the title and picture", detail: "Cleaned before use" },
  { id: "send", name: "Send it back", detail: "Time between your browser and the server" },
] as const;

const EXAMPLES = [
  { url: "https://github.com/vercel/next.js", name: "GitHub" },
  { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", name: "YouTube" },
  { url: "https://www.instagram.com/reel/abc", name: "Instagram" },
  { url: "http://192.168.1.4/admin", name: "Private address" },
];

const duration = (ms: number) =>
  ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : ms < 1 ? "<1 ms" : `${Math.round(ms)} ms`;

interface Run extends LookupTrace {
  id: number;
  url: string;
  sendMs: number;
}

/** Looks up a real link through the app's own code and plays back how long each step took. */
export function LinkTracer() {
  const { shouldPause } = useAdminMotion();
  const [url, setUrl] = useState("");
  const [run, setRun] = useState<Run | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);

  const follow = async (raw: string) => {
    const typed = raw.trim();
    if (!typed) {
      setError("Paste a link first.");
      return;
    }
    const link = /^[a-z][a-z0-9+.-]*:/i.test(typed) ? typed : `https://${typed}`;
    const id = ++request.current;
    setUrl(link);
    setBusy(true);
    setError(null);
    const startedAt = performance.now();
    try {
      const res = await fetch("/api/admin/metadata", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: link }),
      });
      const json = await res.json().catch(() => null);
      if (id !== request.current) return;
      if (!res.ok || !json?.steps) {
        setRun(null);
        setError(json?.message || "The lookup did not go through.");
        return;
      }
      const trace = json as LookupTrace;
      setRun({ ...trace, id, url: link, sendMs: Math.max(0, performance.now() - startedAt - trace.totalMs) });
    } catch {
      if (id !== request.current) return;
      setRun(null);
      setError(navigator.onLine ? "The lookup did not go through." : "You are offline.");
    } finally {
      if (id === request.current) setBusy(false);
    }
  };

  let at = 0;
  const rows = STEPS.map((step) => {
    const known =
      step.id === "send"
        ? run && { state: "done" as const, ms: run.sendMs }
        : run?.steps.find((s) => s.id === step.id);
    const start = at;
    const shown = known && known.state !== "skipped" ? known : null;
    if (shown) at += shown.ms;
    return { ...step, start, shown, skipped: known?.state === "skipped" };
  });
  const host = (() => {
    try {
      return run ? new URL(run.url).hostname.replace(/^www\./, "") : "";
    } catch {
      return "";
    }
  })();

  return (
    <Section title="Follow one link" sub="A real lookup, right now. The bar is the 8 second limit. Nothing is saved or counted">
      <form
        className="v2-trace-f"
        onSubmit={(e) => {
          e.preventDefault();
          void follow(url);
        }}
      >
        <input
          type="text"
          inputMode="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://github.com/vercel/next.js"
          aria-label="Link to follow"
          maxLength={2048}
        />
        <button type="submit" disabled={busy} className="v2-btn solid tall">
          {busy ? "Looking up…" : "Look up"}
        </button>
      </form>
      <div className="v2-picks" role="group" aria-label="Examples">
        {EXAMPLES.map((ex) => (
          <button key={ex.name} type="button" disabled={busy} aria-pressed={run?.url === ex.url} onClick={() => void follow(ex.url)}>
            {ex.name}
          </button>
        ))}
      </div>

      <div key={run?.id ?? "idle"} className={`v2-trace${run && !shouldPause ? " go" : ""}`} aria-busy={busy}>
        <ol>
          {rows.map((row, i) => {
            const failed = row.shown?.state === "failed";
            return (
              <li key={row.id} className={failed ? "bad" : row.shown ? "ok" : "off"} style={{ ["--i" as string]: i }}>
                <span className="ic">
                  {failed ? <Ban className="h-4 w-4" aria-hidden="true" /> : row.shown ? <Check className="h-4 w-4" aria-hidden="true" /> : <Clock className="h-4 w-4" aria-hidden="true" />}
                </span>
                <span>
                  <b>{row.name}{failed && <span className="sr-only"> (stopped here)</span>}</b>
                  <small>{row.skipped ? "Not needed: the answer was in the cache" : row.detail}</small>
                </span>
                <span className="lane" aria-hidden="true">
                  {row.shown && (
                    <i
                      style={{
                        left: `${Math.min(99, (row.start / LIMIT_MS) * 100)}%`,
                        width: `${Math.max(0.6, Math.min(100 - Math.min(99, (row.start / LIMIT_MS) * 100), (row.shown.ms / LIMIT_MS) * 100))}%`,
                      }}
                    />
                  )}
                </span>
                <em>{row.shown ? duration(row.shown.ms) : ""}</em>
              </li>
            );
          })}
        </ol>
        <div aria-live="polite">
          {error ? (
            <div className="v2-got no"><b>{error}</b></div>
          ) : !run ? (
            <p className="text-[13px] text-[var(--muted)]">{busy ? "Looking it up…" : "Pick an example or paste a link."}</p>
          ) : run.error ? (
            <div className="v2-got no">
              <b>{run.error.message}</b>
              <code>{run.error.code}</code>
            </div>
          ) : (
            <div className="v2-got">
              {run.result?.image ? (
                // eslint-disable-next-line @next/next/no-img-element -- any site's picture, as in the app
                <img src={run.result.image} alt="" referrerPolicy="no-referrer" />
              ) : (
                <ImageIcon className="h-6 w-6 text-[var(--muted)]" aria-hidden="true" />
              )}
              <span>
                <b>{run.result?.title || host}</b>
                <small>
                  {host}, {run.fromCache ? "from the cache" : `read as ${run.provider ?? "a website"}`} in {duration(run.totalMs + run.sendMs)}
                </small>
              </span>
              <span className={`admin-badge ${run.result?.outcome === "found" ? "admin-badge-good" : "admin-badge-warn"}`}>
                {run.result?.outcome !== "found" ? "Nothing to read" : run.result.image ? "Title and picture found" : "Title found, no picture"}
              </span>
            </div>
          )}
        </div>
      </div>
    </Section>
  );
}
