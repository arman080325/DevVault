import "server-only";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { type AdminGuardDependencies } from "@/lib/auth/admin-guard";
import { adminRoute, NO_STORE_HEADERS } from "@/lib/admin/http";
import { LOOKUP_GOAL_PCT, LOOKUP_WINDOW_DAYS } from "@/lib/admin/queries";
import { percentile, readTelemetry, type TelemetryStatus } from "@/lib/admin/telemetry";
import {
  MetadataError,
  metadataExtractor,
  metadataRateLimiter,
  validateUrlStructure,
} from "@/lib/metadata";
import {
  isCachedLookup,
  lookupOutcome,
  type LookupProvider,
  lookupProvider,
} from "@/lib/metadata/usage-log";

interface LookupRow {
  provider: LookupProvider | null;
  outcome: "found" | "empty" | "failed" | "refused" | "limited";
  error_code: string | null;
  duration_ms: number;
  from_cache: boolean;
}

/** `keys`: any one group of names that must all be set. Empty when the reader needs no key. */
const PROVIDERS: Array<{ id: LookupProvider; name: string; keys: string[][] }> = [
  { id: "github", name: "GitHub", keys: [["GITHUB_TOKEN"]] },
  { id: "youtube", name: "YouTube", keys: [["YOUTUBE_API_KEY"]] },
  {
    id: "instagram",
    name: "Instagram",
    keys: [["META_APP_TOKEN"], ["INSTAGRAM_APP_TOKEN"], ["INSTAGRAM_APP_ID", "INSTAGRAM_APP_SECRET"]],
  },
  { id: "website", name: "Any other site", keys: [] },
];

const REASONS: Record<string, string> = {
  TIMEOUT: "The site took too long to answer",
  NETWORK_ERROR: "The site could not be reached",
  HTTP_ERROR: "The site answered with an error",
  CONTENT_TYPE_REJECTED: "The link is a file, not a page",
  SIZE_LIMIT_EXCEEDED: "The page is too big",
  REDIRECT_LIMIT_EXCEEDED: "The link redirects too many times",
  PARSING_ERROR: "The page could not be read",
  PROVIDER_ERROR: "The provider's own service failed",
  INVALID_URL: "The address is not a web page",
  SSRF_DETECTED: "The address is private, so it was refused",
  INTERNAL_ERROR: "Something failed in DevVault",
  EMPTY: "The page has no title or picture to read",
};

export interface LookupReport {
  status: TelemetryStatus;
  truncated: boolean;
  days: number;
  goalPct: number;
  /** Lookups that ended with an answer. Refused links and rate limits are counted apart. */
  finished: number;
  found: number;
  fromCache: number;
  refused: number;
  limited: number;
  providers: Array<{
    id: LookupProvider;
    name: string;
    lookups: number;
    found: number;
    fromCache: number;
    slowest5Ms: number | null;
    key: "set" | "missing" | "not_needed";
  }>;
  reasons: Array<{ code: string; label: string; count: number; refused: boolean }>;
}

function keyStatus(groups: string[][]): "set" | "missing" | "not_needed" {
  if (groups.length === 0) return "not_needed";
  const has = (name: string) => Boolean((process.env[name] || "").trim());
  return groups.some((group) => group.every(has)) ? "set" : "missing";
}

export async function handleAdminLookups(req: NextRequest, deps: AdminGuardDependencies = {}) {
  return adminRoute(req, deps, "Unable to load link lookups.", async (auth) => {
    const { status, items, truncated } = await readTelemetry<LookupRow>(
      auth.adminSupabase,
      "metadata_events",
      "provider, outcome, error_code, duration_ms, from_cache",
      LOOKUP_WINDOW_DAYS
    );
    const finished = items.filter((r) => r.outcome !== "refused" && r.outcome !== "limited");

    const reasonCounts = new Map<string, number>();
    for (const row of items) {
      if (row.outcome === "found" || row.outcome === "limited") continue;
      const code = row.outcome === "empty" ? "EMPTY" : row.error_code ?? "INTERNAL_ERROR";
      reasonCounts.set(code, (reasonCounts.get(code) ?? 0) + 1);
    }

    const report: LookupReport = {
      status,
      truncated,
      days: LOOKUP_WINDOW_DAYS,
      goalPct: LOOKUP_GOAL_PCT,
      finished: finished.length,
      found: finished.filter((r) => r.outcome === "found").length,
      fromCache: finished.filter((r) => r.from_cache).length,
      refused: items.filter((r) => r.outcome === "refused").length,
      limited: items.filter((r) => r.outcome === "limited").length,
      providers: PROVIDERS.map(({ id, name, keys }) => {
        const rows = finished.filter((r) => r.provider === id);
        return {
          id,
          name,
          lookups: rows.length,
          found: rows.filter((r) => r.outcome === "found").length,
          fromCache: rows.filter((r) => r.from_cache).length,
          // Answers from the cache take no time, so they would hide how slow the site is.
          slowest5Ms: percentile(
            rows.filter((r) => !r.from_cache).map((r) => r.duration_ms),
            0.95
          ),
          key: keyStatus(keys),
        };
      }),
      reasons: [...reasonCounts]
        .map(([code, count]) => ({
          code,
          label: REASONS[code] ?? code,
          count,
          refused: code === "INVALID_URL" || code === "SSRF_DETECTED",
        }))
        .sort((a, b) => b.count - a.count),
    };
    return report;
  });
}

const TraceSchema = z.object({ url: z.string().trim().min(1).max(2048) }).strict();

export type TraceStepId = "check" | "cache" | "reader" | "fetch" | "read";

export interface LookupTrace {
  steps: Array<{ id: TraceStepId; state: "done" | "failed" | "skipped"; ms: number }>;
  totalMs: number;
  provider: string | null;
  fromCache: boolean;
  result: {
    title: string | null;
    description: string | null;
    image: string | null;
    site: string | null;
    outcome: "found" | "empty";
  } | null;
  error: { code: string; message: string } | null;
}

/** Runs one real lookup through the same code as the app, and times its steps. */
export async function traceLookup(url: string, signal?: AbortSignal): Promise<LookupTrace> {
  const started = performance.now();
  const steps: LookupTrace["steps"] = [];
  let mark = started;
  const step = (id: TraceStepId, state: "done" | "failed" | "skipped" = "done", ms?: number) => {
    const now = performance.now();
    steps.push({ id, state, ms: Math.max(0, ms ?? now - mark) });
    mark = now;
  };
  const finish = (rest: Omit<LookupTrace, "steps" | "totalMs">): LookupTrace => ({
    steps,
    totalMs: performance.now() - started,
    ...rest,
  });
  const describe = (err: unknown) =>
    err instanceof MetadataError
      ? { code: err.code as string, message: err.message }
      : { code: "INTERNAL_ERROR", message: "An unexpected error occurred while looking up this link." };

  try {
    validateUrlStructure(url);
    step("check");
  } catch (err) {
    step("check", "failed");
    return finish({ provider: null, fromCache: false, result: null, error: describe(err) });
  }

  const fromCache = isCachedLookup(url);
  step("cache");
  const provider = lookupProvider(url);
  const providerName = PROVIDERS.find((p) => p.id === provider)?.name ?? null;
  step("reader", fromCache ? "skipped" : "done");

  let readMs = 0;
  const extractStart = performance.now();
  try {
    const metadata = await metadataExtractor.extract(url, {
      signal,
      onPageRead: (ms) => {
        readMs += ms;
      },
    });
    const spent = performance.now() - extractStart;
    step("fetch", fromCache ? "skipped" : "done", fromCache ? 0 : spent - readMs);
    step("read", fromCache ? "skipped" : "done", readMs);
    return finish({
      provider: providerName,
      fromCache,
      result: {
        title: metadata.title ?? null,
        description: metadata.description ?? null,
        image: metadata.image ?? null,
        site: metadata.siteName ?? null,
        outcome: lookupOutcome(metadata),
      },
      error: null,
    });
  } catch (err) {
    const error = describe(err);
    const spent = performance.now() - extractStart;
    if (error.code === "PARSING_ERROR") {
      step("fetch", "done", spent - readMs);
      step("read", "failed", readMs);
    } else {
      step("fetch", "failed", spent);
    }
    return finish({ provider: providerName, fromCache, result: null, error });
  }
}

export async function handleAdminLookupTrace(req: NextRequest, deps: AdminGuardDependencies = {}) {
  return adminRoute(req, deps, "Unable to follow this link.", async (auth) => {
    const refuse = (status: number, code: string, message: string) =>
      NextResponse.json({ error: "Request Failed", code, message }, { status, headers: NO_STORE_HEADERS });

    // The same limit as in the app, counted for this administrator.
    const limit = await metadataRateLimiter.check(auth.user.id);
    if (limit.limited) {
      return refuse(429, "RATE_LIMIT_EXCEEDED", "Too many lookups in a minute. Try again shortly.");
    }
    const parsed = TraceSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return refuse(400, "VALIDATION_ERROR", "Enter a link of at most 2,048 characters.");
    return traceLookup(parsed.data.url, req.signal);
  });
}
