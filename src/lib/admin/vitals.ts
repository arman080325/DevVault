import "server-only";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isMissingFunctionError, isMissingRelationError } from "@/lib/admin/queries";
import { createAdminSupabase } from "@/lib/supabase/admin";

export const ALLOWED_VITALS_ROUTES = [
  "/",
  "/library",
  "/collections",
  "/explore",
  "/settings",
  "/how-it-works",
] as const;

export const VitalsSchema = z
  .object({
    route: z.enum(ALLOWED_VITALS_ROUTES),
    device: z.enum(["phone", "desktop"]),
    metric: z.enum(["FCP", "LCP", "INP", "CLS"]),
    value: z.number().finite().min(0).max(60000),
    sampleKey: z
      .string()
      .trim()
      .min(8)
      .max(128)
      .regex(/^[a-zA-Z0-9:_-]+$/)
      .optional(),
  })
  .superRefine((data, ctx) => {
    if (data.metric === "CLS" && data.value > 25) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["value"],
        message: "CLS value must be <= 25.",
      });
    }
  });

const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 30;
const MAX_RATE_BUCKETS = 2000;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function resolveTrustedClientIp(req: NextRequest): string {
  const vercelIp = req.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim();
  if (vercelIp) return vercelIp;
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || "local";
}

export function checkVitalsRateLimit(clientKey: string): boolean {
  const now = Date.now();
  const cur = rateBuckets.get(clientKey);
  if (!cur || now >= cur.resetAt) {
    if (rateBuckets.size >= MAX_RATE_BUCKETS) {
      for (const [k, v] of rateBuckets.entries()) {
        if (now >= v.resetAt) rateBuckets.delete(k);
        if (rateBuckets.size < MAX_RATE_BUCKETS) break;
      }
      if (rateBuckets.size >= MAX_RATE_BUCKETS) {
        const oldestKey = rateBuckets.keys().next().value;
        if (oldestKey !== undefined) rateBuckets.delete(oldestKey);
      }
    }
    rateBuckets.set(clientKey, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return true;
  }
  if (cur.count >= RATE_MAX) return false;
  cur.count++;
  return true;
}

export function resetVitalsRateLimitForTests(): void {
  rateBuckets.clear();
}

export function getVitalsRateBucketCountForTests(): number {
  return rateBuckets.size;
}

export async function handleVitalsPost(
  req: NextRequest,
  deps: { getAdminSupabase?: () => ReturnType<typeof createAdminSupabase> } = {}
) {
  const clientIp = resolveTrustedClientIp(req);
  if (!checkVitalsRateLimit(clientIp)) {
    return NextResponse.json(
      { error: "Too Many Requests", code: "RATE_LIMITED" },
      { status: 429, headers: { "Cache-Control": "no-store" } }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Bad Request", code: "INVALID_JSON" },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const parsed = VitalsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Bad Request", code: "VALIDATION_ERROR" },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  let adminSupabase: ReturnType<typeof createAdminSupabase> = null;
  try {
    adminSupabase = (deps.getAdminSupabase ?? (() => createAdminSupabase()))();
  } catch {
    adminSupabase = null;
  }
  if (!adminSupabase) {
    return NextResponse.json(
      { ok: false, migrationPending: true },
      { status: 202, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const { error } = parsed.data.sampleKey
      ? await adminSupabase.rpc("upsert_page_vital", {
          p_route: parsed.data.route,
          p_device: parsed.data.device,
          p_metric: parsed.data.metric,
          p_value: parsed.data.value,
          p_sample_key: parsed.data.sampleKey,
        })
      : await adminSupabase.from("page_vitals").insert({
          route: parsed.data.route,
          device: parsed.data.device,
          metric: parsed.data.metric,
          value: parsed.data.value,
        });
    if (error) {
      if (isMissingRelationError(error) || isMissingFunctionError(error)) {
        return NextResponse.json(
          { ok: false, migrationPending: true },
          { status: 202, headers: { "Cache-Control": "no-store" } }
        );
      }
      return NextResponse.json(
        { error: "Internal Server Error", code: "VITALS_INSERT_FAILED" },
        { status: 500, headers: { "Cache-Control": "no-store" } }
      );
    }
    return NextResponse.json(
      { ok: true },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return NextResponse.json(
      { error: "Internal Server Error", code: "VITALS_INSERT_FAILED" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
