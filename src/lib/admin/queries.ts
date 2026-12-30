/**
 * DevVault — Server-Only Admin Aggregate & Directory Queries
 *
 * PRIVACY RULE:
 *   Never select or return private vault content (resource titles, URLs,
 *   descriptions, or personal notes). Only aggregate counts and operational
 *   metadata are exposed to the Admin Console.
 */

import "server-only";
import { type SupabaseClient } from "@supabase/supabase-js";
import { type Database } from "@/lib/supabase/types";

export const FEEDBACK_STORAGE_BUCKET = "feedback-attachments";

export interface DailySeriesPoint {
  date: string;
  count: number;
}

export interface FeedbackDailyPoint {
  date: string;
  opened: number;
  resolved: number;
}

export interface DistributionItem {
  label: string;
  count: number;
}

export interface GateRequirement {
  id: string;
  name: string;
  short: string;
  ok: boolean;
  value: string;
  goal: string;
  ratio: number; // -1..1 relative to goal line
  href: string;
  sourceAvailable: boolean;
}

export interface AdminHistorySlice {
  platform: string;
  category: string;
  status: string;
  count: number;
}

export interface AdminHistoryDay {
  date: string;
  links: number;
  activeSavers: number;
  joined: number;
  reports: number;
  openReports: number;
  slices: AdminHistorySlice[];
}

export interface AdminHistoryEvent {
  date: string;
  kind: "announcement" | "incident";
  title: string;
  href: string;
  weight: number;
}

export interface AdminHistoryData {
  rangeDays: number;
  startDate: string;
  endDate: string;
  days: AdminHistoryDay[];
  platforms: DistributionItem[];
  categories: DistributionItem[];
  events: AdminHistoryEvent[];
  openReportsCoverageStart?: string | null;
  openReportsPartial?: boolean;
}

export interface AdminOverviewData {
  rangeDays: 7 | 30 | 90;
  kpis: {
    registeredUsers: number;
    activeTesters: number;
    invitedTesters: number;
    totalResources: number;
    totalCollections: number;
    openFeedback: number;
    criticalOpen: number;
    highOpen: number;
    resolvedFeedback: number;
    resourcesInRange: number;
  };
  dailyCaptures: DailySeriesPoint[];
  feedbackFlow: FeedbackDailyPoint[];
  gate: GateRequirement[];
  needsAttention: Array<{
    id: string;
    label: string;
    detail: string;
    tone: "bad" | "warn" | "info";
    href: string;
  }>;
  funnel: {
    invited: number;
    activated: number;
    savedOne: number;
    savedTen: number;
    sentFeedback: number;
  };
  whatStandsOut: Array<{
    id: string;
    title: string;
    detail: string;
    href: string;
    totalDots: number;
    hotDots: number;
    /** Links per UTC hour, sent only when enough people are behind them. */
    hours?: number[];
    /** How far a share is from its goal, both in percent. */
    goal?: { pct: number; target: number };
  }>;
  historyStatus: "ready" | "migration_pending" | "error";
  history: AdminHistoryData | null;
  unavailableMetrics: string[];
}

export interface AdminInsightsData {
  rangeDays: 7 | 30 | 90;
  totalResources: number;
  totalCollections: number;
  resourcesInRange: number;
  truncated?: boolean;
  byPlatform: DistributionItem[];
  byCategory: DistributionItem[];
  byStatus: DistributionItem[];
  dailyCaptures: DailySeriesPoint[];
  monthlyCaptures: Array<{ month: string; count: number }>;
  utcHeatmap: number[][]; // 7 (Mon..Sun) x 24 (00..23 UTC)
  utcCalendar: DailySeriesPoint[]; // 77 UTC days (11 weeks)
  eveningPctUtc: number;
  busiestUtcSlot: { dayIndex: number; hour: number; count: number } | null;
}

const PAGE_SIZE = 1000;
const MAX_ADMIN_SCAN_PAGES = 50;

export async function fetchAllPages<T>(
  fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>
): Promise<{ items: T[]; truncated: boolean }> {
  const items: T[] = [];
  for (let page = 0; page < MAX_ADMIN_SCAN_PAGES; page++) {
    const from = page * PAGE_SIZE;
    const to = from + PAGE_SIZE - 1;
    const { data, error } = await fetchPage(from, to);
    if (error) {
      throw new Error("Failed to query paginated admin dataset.");
    }
    const rows = data || [];
    items.push(...rows);
    if (rows.length < PAGE_SIZE) {
      return { items, truncated: false };
    }
  }
  // Probe 1 row past the scan cap to distinguish exact 50,000-row dataset from overflow
  const overflowOffset = MAX_ADMIN_SCAN_PAGES * PAGE_SIZE;
  const { data: probeData, error: probeError } = await fetchPage(overflowOffset, overflowOffset);
  if (probeError) {
    throw new Error("Failed to verify paginated admin dataset completeness.");
  }
  return { items, truncated: (probeData || []).length > 0 };
}

export function isMissingFunctionError(
  error: { code?: string; message?: string } | null | undefined
): boolean {
  if (!error) return false;
  if (error.code === "42P01" || error.code === "PGRST205") return false;
  if (error.code === "42883" || error.code === "PGRST202") return true;
  const msg = error.message || "";
  if (/relation\s+.*\s+does not exist/i.test(msg)) return false;
  return /could not find the function|function\s+.*\s+does not exist/i.test(msg);
}

export function parseAdminHistoryPayload(raw: unknown): AdminHistoryData | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.rangeDays !== "number" ||
    typeof obj.startDate !== "string" ||
    typeof obj.endDate !== "string" ||
    !Array.isArray(obj.days) ||
    !Array.isArray(obj.platforms) ||
    !Array.isArray(obj.categories) ||
    !Array.isArray(obj.events)
  ) {
    return null;
  }
  const days: AdminHistoryDay[] = [];
  for (const d of obj.days) {
    if (!d || typeof d !== "object") return null;
    const row = d as Record<string, unknown>;
    if (typeof row.date !== "string" || typeof row.links !== "number") return null;
    const slices: AdminHistorySlice[] = Array.isArray(row.slices)
      ? row.slices
          .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
          .map((s) => ({
            platform: typeof s.platform === "string" ? s.platform : "WEBSITE",
            category: typeof s.category === "string" ? s.category : "General",
            status: typeof s.status === "string" ? s.status : "To explore",
            count: typeof s.count === "number" ? s.count : 0,
          }))
      : [];
    days.push({
      date: row.date,
      links: row.links,
      activeSavers: typeof row.activeSavers === "number" ? row.activeSavers : 0,
      joined: typeof row.joined === "number" ? row.joined : 0,
      reports: typeof row.reports === "number" ? row.reports : 0,
      openReports: typeof row.openReports === "number" ? row.openReports : 0,
      slices,
    });
  }
  const mapDist = (arr: unknown[]): DistributionItem[] =>
    arr
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
      .map((x) => ({
        label: typeof x.label === "string" ? x.label : "Other",
        count: typeof x.count === "number" ? x.count : 0,
      }));
  const events: AdminHistoryEvent[] = obj.events
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
    .map((x) => ({
      date: typeof x.date === "string" ? x.date : "",
      kind: x.kind === "incident" ? "incident" : "announcement",
      title: typeof x.title === "string" ? x.title : "",
      href: typeof x.href === "string" ? x.href : "/admin/operations",
      weight: typeof x.weight === "number" ? x.weight : 1,
    }));

  return {
    rangeDays: obj.rangeDays,
    startDate: obj.startDate,
    endDate: obj.endDate,
    days,
    platforms: mapDist(obj.platforms),
    categories: mapDist(obj.categories),
    events,
    openReportsCoverageStart:
      typeof obj.openReportsCoverageStart === "string" ? obj.openReportsCoverageStart : null,
    openReportsPartial: typeof obj.openReportsPartial === "boolean" ? obj.openReportsPartial : false,
  };
}

function buildDateBuckets(rangeDays: number): string[] {
  const days: string[] = [];
  const now = new Date();
  for (let i = rangeDays - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    days.push(d.toISOString().slice(0, 10));
  }
  return days;
}

function tallyBy(rows: Array<string | null | undefined>): DistributionItem[] {
  const map = new Map<string, number>();
  for (const val of rows) {
    const key = (val || "Other").trim() || "Other";
    map.set(key, (map.get(key) || 0) + 1);
  }
  return Array.from(map.entries())
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count);
}

export async function getAdminOverview(
  adminSupabase: SupabaseClient<Database>,
  rangeDays: 7 | 30 | 90
): Promise<AdminOverviewData> {
  const sinceIso = new Date(Date.now() - rangeDays * 86400 * 1000).toISOString();
  const buckets = buildDateBuckets(rangeDays);

  const [profilesRes, resourcesRes, collectionsRes, testersRes, feedbackRes, historyRes] =
    await Promise.all([
      adminSupabase.from("profiles").select("id, created_at"),
      adminSupabase.from("resources").select("user_id, created_at"),
      adminSupabase.from("collections").select("id", { count: "exact", head: true }),
      adminSupabase.from("beta_testers").select("id, user_id, status, invited_at, activated_at"),
      adminSupabase
        .from("beta_feedback")
        .select("id, user_id, status, severity, category, route_context, created_at, resolved_at"),
      adminSupabase.rpc("admin_history", { p_days: rangeDays }),
    ]);

  let historyStatus: "ready" | "migration_pending" | "error" = "error";
  let history: AdminHistoryData | null = null;
  if (historyRes.error) {
    historyStatus = isMissingFunctionError(historyRes.error)
      ? "migration_pending"
      : "error";
  } else if (historyRes.data) {
    const parsed = parseAdminHistoryPayload(historyRes.data);
    if (parsed) {
      historyStatus = "ready";
      history = parsed;
    } else {
      historyStatus = "error";
    }
  }

  if (
    profilesRes.error ||
    resourcesRes.error ||
    collectionsRes.error ||
    testersRes.error ||
    feedbackRes.error
  ) {
    throw new Error("Failed to load overview metrics.");
  }

  const profiles = profilesRes.data || [];
  const resources = resourcesRes.data || [];
  const testers = testersRes.data || [];
  const feedback = feedbackRes.data || [];

  const resourceCountByUser = new Map<string, number>();
  const captureMap = new Map<string, number>();
  let resourcesInRange = 0;

  for (const r of resources) {
    resourceCountByUser.set(r.user_id, (resourceCountByUser.get(r.user_id) || 0) + 1);
    const day = r.created_at.slice(0, 10);
    captureMap.set(day, (captureMap.get(day) || 0) + 1);
    if (r.created_at >= sinceIso) resourcesInRange++;
  }

  const openRows = feedback.filter(
    (f) => f.status !== "resolved" && f.status !== "wont_fix"
  );
  const criticalOpen = openRows.filter((f) => f.severity === "critical").length;
  const highOpen = openRows.filter((f) => f.severity === "high").length;
  const resolvedFeedback = feedback.length - openRows.length;

  const fbOpenMap = new Map<string, number>();
  const fbResMap = new Map<string, number>();
  const feedbackUsers = new Set<string>();
  for (const f of feedback) {
    feedbackUsers.add(f.user_id);
    const createdDay = f.created_at.slice(0, 10);
    fbOpenMap.set(createdDay, (fbOpenMap.get(createdDay) || 0) + 1);
    if (f.resolved_at) {
      const resDay = f.resolved_at.slice(0, 10);
      fbResMap.set(resDay, (fbResMap.get(resDay) || 0) + 1);
    }
  }

  const activeTesterRows = testers.filter((t) => t.status === "active");
  const invitedTesterRows = testers.filter((t) => t.status === "invited");
  const savedOne = activeTesterRows.filter(
    (t) => t.user_id && (resourceCountByUser.get(t.user_id) || 0) >= 1
  ).length;
  const savedTen = activeTesterRows.filter(
    (t) => t.user_id && (resourceCountByUser.get(t.user_id) || 0) >= 10
  ).length;
  const sentFeedback = activeTesterRows.filter(
    (t) => t.user_id && feedbackUsers.has(t.user_id)
  ).length;

  const engagedPct =
    activeTesterRows.length > 0
      ? Math.round((savedTen / activeTesterRows.length) * 100)
      : 0;

  const gate: GateRequirement[] = [
    {
      id: "critical",
      name: "No critical reports open",
      short: "Critical reports",
      ok: criticalOpen === 0,
      value: String(criticalOpen),
      goal: "Goal: 0",
      ratio: criticalOpen === 0 ? 0.6 : -Math.min(1, criticalOpen / 3),
      href: "/admin/feedback?severity=critical",
      sourceAvailable: true,
    },
    {
      id: "high",
      name: "Two or fewer high reports open",
      short: "High reports",
      ok: highOpen <= 2,
      value: String(highOpen),
      goal: "Goal: ≤ 2",
      ratio: highOpen <= 2 ? 0.5 : -Math.min(1, (highOpen - 2) / 4),
      href: "/admin/feedback?severity=high",
      sourceAvailable: true,
    },
    {
      id: "testers",
      name: "At least 10 active beta testers",
      short: "Active testers",
      ok: activeTesterRows.length >= 10,
      value: String(activeTesterRows.length),
      goal: "Goal: ≥ 10",
      ratio:
        activeTesterRows.length >= 10
          ? 0.6
          : Math.max(-1, (activeTesterRows.length - 10) / 10),
      href: "/admin/testers",
      sourceAvailable: true,
    },
    {
      id: "engaged",
      name: "70% of testers saved 10+ links",
      short: "Saved 10 links",
      ok: engagedPct >= 70,
      value: `${engagedPct}%`,
      goal: "Goal: ≥ 70%",
      ratio: engagedPct >= 70 ? 0.6 : Math.max(-1, (engagedPct - 70) / 70),
      href: "/admin/testers",
      sourceAvailable: true,
    },
    {
      id: "telemetry",
      name: "Link lookup success rate (telemetry)",
      short: "Link lookups",
      ok: false,
      value: "N/A",
      goal: "Requires telemetry_events",
      ratio: -0.2,
      href: "/admin/insights",
      sourceAvailable: false,
    },
  ];

  const needsAttention: AdminOverviewData["needsAttention"] = [];
  if (criticalOpen > 0) {
    needsAttention.push({
      id: "crit-fb",
      label: `${criticalOpen} critical feedback report${criticalOpen === 1 ? "" : "s"} open`,
      detail: "Needs immediate triage in Feedback",
      tone: "bad",
      href: "/admin/feedback?severity=critical",
    });
  }
  if (highOpen > 0) {
    needsAttention.push({
      id: "high-fb",
      label: `${highOpen} high-severity report${highOpen === 1 ? "" : "s"} open`,
      detail: "Review severity and assign next step",
      tone: "warn",
      href: "/admin/feedback?severity=high",
    });
  }
  if (invitedTesterRows.length > 0) {
    needsAttention.push({
      id: "pending-inv",
      label: `${invitedTesterRows.length} invited tester${invitedTesterRows.length === 1 ? "" : "s"} awaiting activation`,
      detail: "Resend invitation sent or ready to resend from Beta testers",
      tone: "info",
      href: "/admin/testers?status=invited",
    });
  }

  const whatStandsOut: AdminOverviewData["whatStandsOut"] = [];
  if (openRows.length > 0) {
    const routeCounts = new Map<string, number>();
    for (const r of openRows) {
      const route = (r.route_context || "").trim() || "Other";
      routeCounts.set(route, (routeCounts.get(route) || 0) + 1);
    }
    const topRoute = Array.from(routeCounts.entries()).sort((a, b) => b[1] - a[1])[0];
    if (topRoute) {
      whatStandsOut.push({
        id: "top-hurt-route",
        title: `${topRoute[0]} has ${topRoute[1]} of ${openRows.length} open reports`,
        detail: "Open Feedback → Where it hurts to inspect by screen.",
        href: "/admin/feedback",
        totalDots: Math.min(24, Math.max(1, openRows.length)),
        hotDots: Math.min(24, Math.max(1, topRoute[1])),
      });
    }
  }
  const staleInvites = testers.filter(
    (t) => t.status === "invited" && Date.now() - new Date(t.invited_at).getTime() > 7 * 86400 * 1000
  );
  if (staleInvites.length > 0) {
    whatStandsOut.push({
      id: "stale-invites",
      title: `${staleInvites.length} invite${staleInvites.length === 1 ? "" : "s"} unanswered over 7 days`,
      detail: "Send a reminder or revoke unused beta spots.",
      href: "/admin/testers?status=invited",
      totalDots: Math.min(24, Math.max(1, testers.length)),
      hotDots: Math.min(24, staleInvites.length),
    });
  }
  if (activeTesterRows.length > 0) {
    const underTen = activeTesterRows.length - savedTen;
    if (underTen > 0) {
      whatStandsOut.push({
        id: "testers-under-ten",
        title: `${underTen} of ${activeTesterRows.length} active testers have under 10 links`,
        detail: "70% reaching 10 links is a version 1 release requirement.",
        href: "/admin/testers",
        totalDots: Math.min(24, activeTesterRows.length),
        hotDots: Math.min(24, underTen),
        goal: { pct: engagedPct, target: 70 },
      });
    }
  }
  if (resourcesInRange > 0) {
    const hours = Array<number>(24).fill(0);
    const savers = new Set<string>();
    for (const r of resources) {
      const createdMs = new Date(r.created_at).getTime();
      if (createdMs < Date.now() - rangeDays * 86400 * 1000) continue;
      hours[new Date(createdMs).getUTCHours()]++;
      savers.add(r.user_id);
    }
    const eveningCount = hours.slice(18).reduce((sum, count) => sum + count, 0);
    const evePct = Math.round((eveningCount / resourcesInRange) * 100);
    whatStandsOut.push({
      id: "evening-utc",
      title: `${evePct}% of links in the last ${rangeDays} days were saved after 18:00 UTC`,
      detail: "Based on resources.created_at in UTC.",
      href: "/admin/insights",
      totalDots: 20,
      hotDots: Math.max(1, Math.round((evePct / 100) * 20)),
      // An hourly pattern from a handful of people would describe those people.
      ...(savers.size >= 5 ? { hours } : {}),
    });
  }

  return {
    rangeDays,
    kpis: {
      registeredUsers: profiles.length,
      activeTesters: activeTesterRows.length,
      invitedTesters: invitedTesterRows.length,
      totalResources: resources.length,
      totalCollections: collectionsRes.count ?? 0,
      openFeedback: openRows.length,
      criticalOpen,
      highOpen,
      resolvedFeedback,
      resourcesInRange,
    },
    dailyCaptures: buckets.map((date) => ({
      date,
      count: captureMap.get(date) || 0,
    })),
    feedbackFlow: buckets.map((date) => ({
      date,
      opened: fbOpenMap.get(date) || 0,
      resolved: fbResMap.get(date) || 0,
    })),
    gate,
    needsAttention,
    funnel: {
      invited: testers.length,
      activated: activeTesterRows.length,
      savedOne,
      savedTen,
      sentFeedback,
    },
    whatStandsOut,
    historyStatus,
    history,
    unavailableMetrics: [
      "Persistent link-metadata lookup success rate (awaiting Stage 3 metadata events)",
      "Browser-side offline dead-letter / sync-conflict counts",
      "Persistent email delivery & bounce totals (awaiting Stage 3 email_events)",
    ],
  };
}

export async function getAdminInsights(
  adminSupabase: SupabaseClient<Database>,
  rangeDays: 7 | 30 | 90
): Promise<AdminInsightsData> {
  const sinceIso = new Date(Date.now() - rangeDays * 86400 * 1000).toISOString();
  const buckets = buildDateBuckets(rangeDays);
  const calendarBuckets = buildDateBuckets(77);

  const [rowsResult, collectionsRes] = await Promise.all([
    fetchAllPages<{ platform: string; category: string; status: string; created_at: string }>(
      (from, to) =>
        adminSupabase
          .from("resources")
          .select("platform, category, status, created_at")
          .order("created_at", { ascending: false })
          .range(from, to)
    ),
    adminSupabase.from("collections").select("id", { count: "exact", head: true }),
  ]);

  if (collectionsRes.error) {
    throw new Error("Failed to load library insights.");
  }
  const rows = rowsResult.items;

  const captureMap = new Map<string, number>();
  const monthlyMap = new Map<string, number>();
  const utcHeatmap = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  let resourcesInRange = 0;
  let eveningCountUtc = 0;

  for (const r of rows) {
    const dt = new Date(r.created_at);
    const day = dt.toISOString().slice(0, 10);
    const month = day.slice(0, 7);
    captureMap.set(day, (captureMap.get(day) || 0) + 1);
    monthlyMap.set(month, (monthlyMap.get(month) || 0) + 1);
    if (r.created_at >= sinceIso) {
      resourcesInRange++;
      const monIndex = (dt.getUTCDay() + 6) % 7; // 0 = Mon .. 6 = Sun
      const hourUtc = dt.getUTCHours();
      utcHeatmap[monIndex][hourUtc]++;
      if (hourUtc >= 18) eveningCountUtc++;
    }
  }

  let busiestUtcSlot: AdminInsightsData["busiestUtcSlot"] = null;
  for (let d = 0; d < 7; d++) {
    for (let h = 0; h < 24; h++) {
      const cnt = utcHeatmap[d][h];
      if (cnt > 0 && (!busiestUtcSlot || cnt > busiestUtcSlot.count)) {
        busiestUtcSlot = { dayIndex: d, hour: h, count: cnt };
      }
    }
  }

  const monthlyCaptures = Array.from(monthlyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-12)
    .map(([month, count]) => ({ month, count }));

  return {
    rangeDays,
    totalResources: rows.length,
    totalCollections: collectionsRes.count ?? 0,
    resourcesInRange,
    truncated: rowsResult.truncated,
    byPlatform: tallyBy(rows.map((r) => r.platform)),
    byCategory: tallyBy(rows.map((r) => r.category)),
    byStatus: tallyBy(rows.map((r) => r.status)),
    dailyCaptures: buckets.map((date) => ({
      date,
      count: captureMap.get(date) || 0,
    })),
    monthlyCaptures,
    utcHeatmap,
    utcCalendar: calendarBuckets.map((date) => ({
      date,
      count: captureMap.get(date) || 0,
    })),
    eveningPctUtc: resourcesInRange > 0 ? Math.round((eveningCountUtc / resourcesInRange) * 100) : 0,
    busiestUtcSlot,
  };
}

export async function listAdminFeedback(
  adminSupabase: SupabaseClient<Database>,
  filters: { status?: string; severity?: string; category?: string; q?: string }
) {
  let query = adminSupabase
    .from("beta_feedback")
    .select(
      "id, user_id, beta_tester_id, category, severity, title, description, status, app_version, route_context, viewport, browser_info, is_online, sync_status, admin_notes, triaged_by, triaged_at, resolved_at, created_at, updated_at"
    )
    .order("created_at", { ascending: false })
    .limit(200);

  if (filters.status && filters.status !== "all") {
    if (filters.status === "open") {
      query = query.in("status", ["new", "triaged", "in_progress"]);
    } else {
      query = query.eq("status", filters.status as Database["public"]["Tables"]["beta_feedback"]["Row"]["status"]);
    }
  }
  if (filters.severity) {
    query = query.eq("severity", filters.severity as Database["public"]["Tables"]["beta_feedback"]["Row"]["severity"]);
  }
  if (filters.category) {
    query = query.eq("category", filters.category as Database["public"]["Tables"]["beta_feedback"]["Row"]["category"]);
  }

  const [fbRes, attachRes, profilesRes] = await Promise.all([
    query,
    adminSupabase.from("beta_feedback_attachments").select("id, feedback_id"),
    adminSupabase.from("profiles").select("id, full_name, email"),
  ]);

  if (fbRes.error || attachRes.error || profilesRes.error) {
    throw new Error("Failed to load feedback reports.");
  }

  const attachCounts = new Map<string, number>();
  for (const a of attachRes.data || []) {
    attachCounts.set(a.feedback_id, (attachCounts.get(a.feedback_id) || 0) + 1);
  }
  const profileMap = new Map<string, { fullName: string | null; email: string | null }>();
  for (const p of profilesRes.data || []) {
    profileMap.set(p.id, { fullName: p.full_name, email: p.email });
  }

  const needle = (filters.q || "").trim().toLowerCase();
  return (fbRes.data || [])
    .map((row) => {
      const prof = profileMap.get(row.user_id);
      return {
        ...row,
        reporter_name: prof?.fullName || prof?.email?.split("@")[0] || "User",
        reporter_email: prof?.email || null,
        attachment_count: attachCounts.get(row.id) || 0,
      };
    })
    .filter((row) => {
      if (!needle) return true;
      return (
        row.title.toLowerCase().includes(needle) ||
        row.description.toLowerCase().includes(needle) ||
        (row.reporter_email || "").toLowerCase().includes(needle) ||
        row.reporter_name.toLowerCase().includes(needle)
      );
    });
}

export async function getAdminFeedbackDetail(
  adminSupabase: SupabaseClient<Database>,
  feedbackId: string
) {
  const [fbRes, attachRes] = await Promise.all([
    adminSupabase
      .from("beta_feedback")
      .select("*")
      .eq("id", feedbackId)
      .maybeSingle(),
    adminSupabase
      .from("beta_feedback_attachments")
      .select("id, feedback_id, storage_path, file_name, mime_type, size_bytes, created_at")
      .eq("feedback_id", feedbackId)
      .order("created_at", { ascending: true }),
  ]);

  if (fbRes.error || attachRes.error) {
    throw new Error("Failed to load feedback detail.");
  }
  if (!fbRes.data) {
    return null;
  }

  const profRes = await adminSupabase
    .from("profiles")
    .select("id, full_name, email")
    .eq("id", fbRes.data.user_id)
    .maybeSingle();

  // Issue short-lived (120s) signed URLs strictly server-side; never persist them.
  const attachments = await Promise.all(
    (attachRes.data || []).map(async (att) => {
      let signedUrl: string | null = null;
      try {
        const { data } = await adminSupabase.storage
          .from(FEEDBACK_STORAGE_BUCKET)
          .createSignedUrl(att.storage_path, 120);
        signedUrl = data?.signedUrl || null;
      } catch {
        signedUrl = null;
      }
      return {
        id: att.id,
        file_name: att.file_name,
        mime_type: att.mime_type,
        size_bytes: att.size_bytes,
        created_at: att.created_at,
        signed_url: signedUrl,
      };
    })
  );

  // Replies table may not exist in production until Phase 4.2 migration runs; fail gracefully.
  let replies: Array<{
    id: string;
    author_id: string | null;
    body: string;
    created_at: string;
  }> = [];
  try {
    const repliesRes = await adminSupabase
      .from("beta_feedback_replies")
      .select("id, author_id, body, created_at")
      .eq("feedback_id", feedbackId)
      .order("created_at", { ascending: true });
    if (!repliesRes.error && repliesRes.data) {
      replies = repliesRes.data;
    }
  } catch {
    replies = [];
  }

  const [rolesRes, candidatesRes] = await Promise.all([
    adminSupabase.from("user_roles").select("user_id, role").eq("role", "admin"),
    adminSupabase
      .from("beta_feedback")
      .select("id, title, status")
      .neq("id", feedbackId)
      .order("created_at", { ascending: false })
      .limit(50),
  ]);

  let admins: Array<{ id: string; name: string }> = [];
  if (!rolesRes.error && rolesRes.data && rolesRes.data.length > 0) {
    const adminIds = rolesRes.data.map((r) => r.user_id);
    const adminProfiles = await adminSupabase
      .from("profiles")
      .select("id, full_name, email")
      .in("id", adminIds);
    const pMap = new Map(
      (adminProfiles.data || []).map((p) => [
        p.id,
        p.full_name || p.email?.split("@")[0] || p.id.slice(0, 8),
      ])
    );
    admins = adminIds.map((id) => ({ id, name: pMap.get(id) || id.slice(0, 8) }));
  }

  return {
    feedback: {
      ...fbRes.data,
      reporter_name:
        profRes.data?.full_name || profRes.data?.email?.split("@")[0] || "User",
      reporter_email: profRes.data?.email || null,
    },
    attachments,
    replies,
    admins,
    duplicate_candidates: candidatesRes.data || [],
  };
}

export async function listAdminTesters(
  adminSupabase: SupabaseClient<Database>,
  filters: { status?: string; q?: string }
) {
  let query = adminSupabase
    .from("beta_testers")
    .select("*")
    .order("invited_at", { ascending: false });

  if (filters.status && filters.status !== "all") {
    query = query.eq("status", filters.status as Database["public"]["Tables"]["beta_testers"]["Row"]["status"]);
  }

  const [testersRes, resourcesRes, fbRes] = await Promise.all([
    query,
    adminSupabase.from("resources").select("user_id"),
    adminSupabase.from("beta_feedback").select("user_id"),
  ]);

  if (testersRes.error || resourcesRes.error || fbRes.error) {
    throw new Error("Failed to load beta testers.");
  }

  const resCounts = new Map<string, number>();
  for (const r of resourcesRes.data || []) {
    resCounts.set(r.user_id, (resCounts.get(r.user_id) || 0) + 1);
  }
  const fbCounts = new Map<string, number>();
  for (const f of fbRes.data || []) {
    fbCounts.set(f.user_id, (fbCounts.get(f.user_id) || 0) + 1);
  }

  const needle = (filters.q || "").trim().toLowerCase();
  return (testersRes.data || [])
    .map((t) => ({
      ...t,
      cohort: (t as { cohort?: string | null }).cohort ?? null,
      resource_count: t.user_id ? resCounts.get(t.user_id) || 0 : 0,
      feedback_count: t.user_id ? fbCounts.get(t.user_id) || 0 : 0,
    }))
    .filter((t) => {
      if (!needle) return true;
      return (
        t.email.toLowerCase().includes(needle) ||
        (t.cohort || "").toLowerCase().includes(needle) ||
        (t.notes || "").toLowerCase().includes(needle)
      );
    });
}

export async function listAdminUsers(
  adminSupabase: SupabaseClient<Database>,
  filters: { role?: string; q?: string }
) {
  const [profilesRes, rolesRes, testersRes, resourceRowsRes, collectionRowsRes, activityRowsRes] =
    await Promise.all([
      fetchAllPages<{
        id: string;
        full_name: string | null;
        email: string | null;
        role_title: string | null;
        created_at: string;
        updated_at: string;
      }>((from, to) =>
        adminSupabase
          .from("profiles")
          .select("id, full_name, email, role_title, created_at, updated_at")
          .order("created_at", { ascending: false })
          .range(from, to)
      ),
      adminSupabase.from("user_roles").select("user_id, role, created_at"),
      adminSupabase.from("beta_testers").select("user_id, normalized_email, status"),
      fetchAllPages<{ user_id: string }>((from, to) =>
        adminSupabase.from("resources").select("user_id").range(from, to)
      ),
      fetchAllPages<{ user_id: string }>((from, to) =>
        adminSupabase.from("collections").select("user_id").range(from, to)
      ),
      fetchAllPages<{ user_id: string; created_at: string }>((from, to) =>
        adminSupabase
          .from("activity_events")
          .select("user_id, created_at")
          .order("created_at", { ascending: false })
          .range(from, to)
      ),
    ]);

  if (rolesRes.error || testersRes.error) {
    throw new Error("Failed to load users.");
  }

  const profiles = profilesRes.items;
  const resourceRows = resourceRowsRes.items;
  const collectionRows = collectionRowsRes.items;
  const activityRows = activityRowsRes.items;
  const truncated =
    profilesRes.truncated ||
    resourceRowsRes.truncated ||
    collectionRowsRes.truncated ||
    activityRowsRes.truncated;

  const adminSet = new Set(
    (rolesRes.data || []).filter((r) => r.role === "admin").map((r) => r.user_id)
  );
  const testerByUserId = new Map<string, string>();
  const testerByEmail = new Map<string, string>();
  for (const t of testersRes.data || []) {
    if (t.user_id) testerByUserId.set(t.user_id, t.status);
    testerByEmail.set(t.normalized_email, t.status);
  }
  const resCounts = new Map<string, number>();
  for (const r of resourceRows) {
    resCounts.set(r.user_id, (resCounts.get(r.user_id) || 0) + 1);
  }
  const colCounts = new Map<string, number>();
  for (const c of collectionRows) {
    colCounts.set(c.user_id, (colCounts.get(c.user_id) || 0) + 1);
  }
  const lastActiveByUser = new Map<string, string>();
  for (const ev of activityRows) {
    const prev = lastActiveByUser.get(ev.user_id);
    if (!prev || ev.created_at > prev) {
      lastActiveByUser.set(ev.user_id, ev.created_at);
    }
  }

  const needle = (filters.q || "").trim().toLowerCase();
  const items = profiles
    .map((p) => {
      const normalized = (p.email || "").trim().toLowerCase();
      return {
        id: p.id,
        full_name: p.full_name,
        email: p.email,
        created_at: p.created_at,
        updated_at: p.updated_at,
        last_active_at: lastActiveByUser.get(p.id) || null,
        is_admin: adminSet.has(p.id),
        beta_status:
          testerByUserId.get(p.id) ||
          (normalized ? testerByEmail.get(normalized) : null) ||
          null,
        resource_count: resCounts.get(p.id) || 0,
        collection_count: colCounts.get(p.id) || 0,
      };
    })
    .filter((u) => {
      if (filters.role === "admin" && !u.is_admin) return false;
      if (filters.role === "beta" && u.beta_status !== "active") return false;
      if (!needle) return true;
      return (
        (u.full_name || "").toLowerCase().includes(needle) ||
        (u.email || "").toLowerCase().includes(needle) ||
        u.id.toLowerCase().includes(needle)
      );
    });
  return { items, truncated };
}

export function isMissingRelationError(
  error: { code?: string; message?: string } | null | undefined
): boolean {
  if (!error) return false;
  if (error.code === "42P01" || error.code === "PGRST205") return true;
  const msg = error.message || "";
  return /does not exist|could not find the table/i.test(msg);
}

export async function listAdminAuditLog(
  adminSupabase: SupabaseClient<Database>,
  filters: { area?: string; q?: string }
) {
  let query = adminSupabase
    .from("admin_audit_log")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(200);

  if (filters.area && filters.area !== "all") {
    query = query.eq("area", filters.area as Database["public"]["Tables"]["admin_audit_log"]["Row"]["area"]);
  }

  const { data, error } = await query;
  if (error) {
    if (isMissingRelationError(error)) {
      return { entries: [], migrationPending: true };
    }
    throw new Error("Failed to query admin_audit_log.");
  }

  const needle = (filters.q || "").trim().toLowerCase();
  const entries = (data || []).filter((e) => {
    if (!needle) return true;
    return (
      e.actor_name.toLowerCase().includes(needle) ||
      e.action.toLowerCase().includes(needle) ||
      (e.target_id || "").toLowerCase().includes(needle)
    );
  });

  return { entries, migrationPending: false };
}
