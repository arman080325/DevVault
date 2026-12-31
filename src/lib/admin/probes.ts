import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { type SupabaseClient } from "@supabase/supabase-js";
import { NO_STORE_HEADERS } from "@/lib/admin/http";
import { isMissingRelationError } from "@/lib/admin/queries";
import { type TelemetryStatus } from "@/lib/admin/telemetry";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { type Database } from "@/lib/supabase/types";

export const TELEMETRY_KEEP_DAYS = 90;

export interface ProbeResult {
  database: "ok" | "error";
  storage: "ok" | "error";
  storageBucketPrivate: boolean | null;
  /** Whether the two results were saved as heartbeats. */
  recorded: TelemetryStatus;
}

/** Times one small request to the database and one to storage, and saves both as heartbeats. */
export async function probeServices(
  adminSupabase: SupabaseClient<Database>
): Promise<ProbeResult> {
  let database: ProbeResult["database"] = "error";
  const dbStart = Date.now();
  try {
    const { error } = await adminSupabase
      .from("profiles")
      .select("id", { count: "exact", head: true });
    if (!error) database = "ok";
  } catch {
    database = "error";
  }
  const dbMs = Math.max(0, Date.now() - dbStart);

  let storage: ProbeResult["storage"] = "error";
  let storageBucketPrivate: boolean | null = null;
  const storageStart = Date.now();
  try {
    const { data, error } = await adminSupabase.storage.getBucket("feedback-attachments");
    if (!error && data) {
      storage = "ok";
      storageBucketPrivate = data.public === false;
    }
  } catch {
    storage = "error";
  }
  const storageMs = Math.max(0, Date.now() - storageStart);

  let recorded: TelemetryStatus = "ready";
  try {
    const { error } = await adminSupabase.from("service_checks").insert([
      { service: "database", ok: database === "ok", duration_ms: dbMs },
      { service: "storage", ok: storage === "ok", duration_ms: storageMs },
    ]);
    if (error) recorded = isMissingRelationError(error) ? "migration_pending" : "error";
  } catch {
    recorded = "error";
  }
  return { database, storage, storageBucketPrivate, recorded };
}

function secretsMatch(given: string, expected: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/**
 * Called once a day by Vercel Cron, which sends CRON_SECRET as a bearer token.
 * Without that secret in the environment the route stays closed.
 */
export async function handleHeartbeat(
  req: NextRequest,
  deps: {
    cronSecret?: string | null;
    getAdminSupabase?: () => SupabaseClient<Database> | null;
  } = {}
) {
  const reply = (body: object, status: number) =>
    NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

  const secret = (deps.cronSecret === undefined ? process.env.CRON_SECRET : deps.cronSecret)?.trim();
  if (!secret) {
    return reply({ error: "Service Unavailable", code: "CRON_NOT_CONFIGURED" }, 503);
  }
  if (!secretsMatch(req.headers.get("authorization") ?? "", `Bearer ${secret}`)) {
    return reply({ error: "Unauthorized", code: "UNAUTHORIZED" }, 401);
  }

  const adminSupabase = (deps.getAdminSupabase ?? (() => createAdminSupabase()))();
  if (!adminSupabase) {
    return reply({ error: "Service Unavailable", code: "SERVER_NOT_CONFIGURED" }, 503);
  }

  const probe = await probeServices(adminSupabase);
  let pruned = false;
  try {
    const { error } = await adminSupabase.rpc("prune_admin_telemetry", {
      p_keep_days: TELEMETRY_KEEP_DAYS,
    });
    pruned = !error;
  } catch {
    pruned = false;
  }

  const ok =
    probe.database === "ok" && probe.storage === "ok" && probe.recorded === "ready" && pruned;
  // A failing status is what makes the run show up as failed in Vercel.
  return reply(
    { ok, database: probe.database, storage: probe.storage, recorded: probe.recorded, pruned },
    ok ? 200 : 503
  );
}
