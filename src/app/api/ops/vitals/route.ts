import { NextRequest, NextResponse } from "next/server";
import { isMissingRelationError } from "@/lib/admin/queries";
import {
  checkVitalsRateLimit,
  resolveTrustedClientIp,
  VitalsSchema,
} from "@/lib/admin/vitals";
import { createAdminSupabase } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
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
