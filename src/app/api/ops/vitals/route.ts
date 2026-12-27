import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isMissingRelationError } from "@/lib/admin/queries";
import { createAdminSupabase } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_ROUTES = [
  "/",
  "/library",
  "/collections",
  "/explore",
  "/settings",
  "/how-it-works",
] as const;

const VitalsSchema = z.object({
  route: z.enum(ALLOWED_ROUTES),
  device: z.enum(["phone", "desktop"]),
  metric: z.enum(["FCP", "LCP", "INP", "CLS"]),
  value: z.number().finite().min(0).max(60000),
});

const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 30;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(clientKey: string): boolean {
  const now = Date.now();
  const cur = rateBuckets.get(clientKey);
  if (!cur || now >= cur.resetAt) {
    rateBuckets.set(clientKey, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return true;
  }
  if (cur.count >= RATE_MAX) return false;
  cur.count++;
  return true;
}

export async function POST(req: NextRequest) {
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  if (!checkRateLimit(forwarded)) {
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
    adminSupabase = createAdminSupabase();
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
    const { error } = await adminSupabase.from("page_vitals").insert({
      route: parsed.data.route,
      device: parsed.data.device,
      metric: parsed.data.metric,
      value: parsed.data.value,
    });
    if (error) {
      if (isMissingRelationError(error)) {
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
