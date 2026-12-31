import "server-only";
import { NextRequest } from "next/server";
import { type AdminGuardDependencies } from "@/lib/auth/admin-guard";
import { adminRoute } from "@/lib/admin/http";
import { MIN_VISITS_FOR_SPEED, SPEED_GOALS, type SpeedMetricId } from "@/lib/admin/speed-goals";
import {
  readTelemetry,
  summarizeVitals,
  type TelemetryStatus,
  type VitalRow,
} from "@/lib/admin/telemetry";

const WINDOW_DAYS = 30;

const SCREEN_NAMES: Record<string, string> = {
  "/": "Vault",
  "/library": "Library",
  "/collections": "Collections",
  "/explore": "Explore",
  "/settings": "Settings",
  "/how-it-works": "How it works",
};

export interface SpeedScreen {
  route: string;
  name: string;
  device: "phone" | "desktop";
  visits: number;
  /** Null while a metric has too few visits behind it. */
  metrics: Record<SpeedMetricId, number | null>;
}

export interface SpeedReport {
  status: TelemetryStatus;
  truncated: boolean;
  days: number;
  minVisits: number;
  screens: SpeedScreen[];
}

export async function handleAdminSpeed(req: NextRequest, deps: AdminGuardDependencies = {}) {
  return adminRoute(req, deps, "Unable to load page speed.", async (auth) => {
    const { status, items, truncated } = await readTelemetry<VitalRow>(
      auth.adminSupabase,
      "page_vitals",
      "route, device, metric, value",
      WINDOW_DAYS
    );
    const screens = new Map<string, SpeedScreen>();
    for (const row of summarizeVitals(items)) {
      const goal = SPEED_GOALS.find((g) => g.id === row.metric);
      if (!goal) continue;
      const key = `${row.device}|${row.route}`;
      const screen = screens.get(key) ?? {
        route: row.route,
        name: SCREEN_NAMES[row.route] ?? row.route,
        device: row.device,
        visits: 0,
        metrics: { FCP: null, LCP: null, INP: null, CLS: null },
      };
      // Every visit reports at most one value of each kind, so the most common one counts visits.
      screen.visits = Math.max(screen.visits, row.samples);
      if (row.samples >= MIN_VISITS_FOR_SPEED) screen.metrics[goal.id] = row.p75;
      screens.set(key, screen);
    }
    const report: SpeedReport = {
      status,
      truncated,
      days: WINDOW_DAYS,
      minVisits: MIN_VISITS_FOR_SPEED,
      screens: [...screens.values()].sort((a, b) => b.visits - a.visits),
    };
    return report;
  });
}
