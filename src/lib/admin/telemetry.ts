import "server-only";
import { type SupabaseClient } from "@supabase/supabase-js";
import { fetchAllPages, isMissingRelationError } from "@/lib/admin/queries";
import { type Database } from "@/lib/supabase/types";

export type TelemetryStatus = "ready" | "migration_pending" | "error";
type TelemetryTable = "email_events" | "page_vitals" | "metadata_events";

/** Reads recent telemetry rows, and tells a table that does not exist from a failed query. */
export async function readTelemetry<T>(
  adminSupabase: SupabaseClient<Database>,
  table: TelemetryTable,
  columns: string,
  days: number
): Promise<{ status: TelemetryStatus; items: T[]; truncated: boolean }> {
  const since = new Date(Date.now() - days * 86400 * 1000).toISOString();
  let status: TelemetryStatus = "ready";
  try {
    const { items, truncated } = await fetchAllPages<T>(async (from, to) => {
      const res = await adminSupabase
        .from(table)
        .select(columns)
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to);
      if (res.error) {
        status = isMissingRelationError(res.error) ? "migration_pending" : "error";
      }
      return res as unknown as { data: T[] | null; error: unknown };
    });
    return { status, items, truncated };
  } catch {
    return { status: status === "ready" ? "error" : status, items: [], truncated: false };
  }
}

/** The value that this share of the samples does not exceed (nearest rank). */
export function percentile(values: number[], share: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)];
}

export interface VitalRow {
  route: string;
  device: string;
  metric: string;
  value: number;
}

export function summarizeVitals(rows: VitalRow[]) {
  const grouped = new Map<string, number[]>();
  for (const row of rows) {
    const key = `${row.route}|${row.device}|${row.metric}`;
    const values = grouped.get(key);
    if (values) values.push(row.value);
    else grouped.set(key, [row.value]);
  }
  return [...grouped].map(([key, values]) => {
    const [route, device, metric] = key.split("|");
    return {
      route,
      device: device === "phone" ? ("phone" as const) : ("desktop" as const),
      metric,
      p75: Number((percentile(values, 0.75) as number).toFixed(2)),
      samples: values.length,
    };
  });
}
