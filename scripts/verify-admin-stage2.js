/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * DevVault — Admin Console V2 Stage 2 Verification Suite
 *
 * Tests:
 *  1. Static SQL migration security & bounds (admin_history)
 *  2. parseAdminHistoryPayload & migration_pending graceful fallback
 *  3. fetchAllPages 1,000-row pagination protection
 *  4. Users Orbit threshold & Worth winning back (activity_events.created_at)
 *  5. Library Insights UTC hourly heatmap, UTC calendar & empty-data behavior
 *  6. OverviewReplay performance & reduced-motion contracts
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const jitiFactory = require("jiti");

const serverOnlyPath = require.resolve("server-only");
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} };

const ROOT = path.resolve(__dirname, "..");
const jiti = jitiFactory(__filename, {
  alias: { "@": path.join(ROOT, "src") },
});

const queries = jiti(path.join(ROOT, "src/lib/admin/queries.ts"));

function read(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function makeMockSupabase(tables, rpcHandler) {
  return {
    rpc(name, args) {
      if (rpcHandler) return Promise.resolve(rpcHandler(name, args));
      return Promise.resolve({
        data: null,
        error: { code: "42883", message: `function public.${name}(integer) does not exist` },
      });
    },
    from(table) {
      const state = {
        filters: [],
        rangeFrom: 0,
        rangeTo: 999,
        head: false,
        countMode: null,
      };
      const builder = {
        select(_cols, opts) {
          if (opts?.head) state.head = true;
          if (opts?.count) state.countMode = opts.count;
          return builder;
        },
        eq(col, val) {
          state.filters.push((r) => r[col] === val);
          return builder;
        },
        order() {
          return builder;
        },
        limit() {
          return builder;
        },
        range(from, to) {
          state.rangeFrom = from;
          state.rangeTo = to;
          return builder;
        },
        then(resolve, reject) {
          try {
            let rows = [...(tables[table] || [])];
            for (const fn of state.filters) rows = rows.filter(fn);
            if (state.head) {
              return resolve({ data: null, count: rows.length, error: null });
            }
            const sliced = rows.slice(state.rangeFrom, state.rangeTo + 1);
            return resolve({ data: sliced, count: rows.length, error: null });
          } catch (err) {
            return reject ? reject(err) : resolve({ data: null, error: err });
          }
        },
      };
      return builder;
    },
  };
}

async function run() {
  console.log("\nDevVault Admin Console V2 — Stage 2 Verification Suite\n");

  // [1] Migration security & bounds
  const sql = read("supabase/migrations/20261227000000_create_admin_history_rpc.sql");
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.admin_history\(p_days integer\)/);
  assert.match(sql, /p_days < 1 OR p_days > 90/);
  assert.match(sql, /ERRCODE = '22023'/);
  assert.match(sql, /SECURITY INVOKER/);
  assert.match(sql, /SET search_path = ''/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.admin_history\(integer\) FROM PUBLIC/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.admin_history\(integer\) FROM anon/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.admin_history\(integer\) FROM authenticated/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.admin_history\(integer\) TO service_role/);
  assert.ok(!/personal_notes|original_url|normalized_url/i.test(sql), "must never select private resource columns");
  console.log("  ✓ [1] admin_history SQL migration enforces bounds, security invoker, search_path, and grants");

  // [2] parseAdminHistoryPayload & migration_pending fallback
  assert.equal(queries.parseAdminHistoryPayload(null), null);
  assert.equal(queries.parseAdminHistoryPayload({ rangeDays: "30" }), null);
  const validPayload = queries.parseAdminHistoryPayload({
    rangeDays: 7,
    startDate: "2026-12-21",
    endDate: "2026-12-27",
    days: [
      {
        date: "2026-12-27",
        links: 2,
        activeSavers: 1,
        joined: 0,
        reports: 1,
        openReports: 1,
        slices: [{ platform: "GITHUB", category: "Frontend", status: "To explore", count: 2 }],
      },
    ],
    platforms: [{ label: "GITHUB", count: 2 }],
    categories: [{ label: "Frontend", count: 2 }],
    events: [],
  });
  assert.ok(validPayload && validPayload.days.length === 1);

  const mockPending = makeMockSupabase({
    profiles: [],
    resources: [],
    collections: [],
    beta_testers: [],
    beta_feedback: [],
  });
  const overviewPending = await queries.getAdminOverview(mockPending, 30);
  assert.equal(overviewPending.historyStatus, "migration_pending");
  assert.equal(overviewPending.history, null);

  const mockErrorRpc = makeMockSupabase(
    {
      profiles: [],
      resources: [],
      collections: [],
      beta_testers: [],
      beta_feedback: [],
    },
    () => ({ data: null, error: { code: "57014", message: "statement timeout" } })
  );
  const overviewErr = await queries.getAdminOverview(mockErrorRpc, 30);
  assert.equal(overviewErr.historyStatus, "error", "RPC timeout must report error, not migration_pending");
  assert.equal(overviewErr.history, null);
  // Saving hours describe people, so they are sent only with at least 5 savers behind them.
  const eveningFinding = async (savers) => {
    const todayAt20 = new Date();
    todayAt20.setUTCDate(todayAt20.getUTCDate() - 2);
    todayAt20.setUTCHours(20, 0, 0, 0);
    const overview = await queries.getAdminOverview(
      makeMockSupabase({
        profiles: [],
        resources: Array.from({ length: 20 }, (_, i) => ({
          id: `r${i}`,
          user_id: `u${i % savers}`,
          created_at: todayAt20.toISOString(),
        })),
        collections: [],
        beta_testers: [],
        beta_feedback: [],
      }),
      30
    );
    return overview.whatStandsOut.find((f) => f.id === "evening-utc");
  };
  const fourSavers = await eveningFinding(4);
  assert.equal(fourSavers, undefined, "4 savers: neither the share nor the hourly counts may leave the server");
  const fiveSavers = await eveningFinding(5);
  assert.ok(fiveSavers, "the evening finding must exist for this data");
  assert.equal(fiveSavers.hours.length, 24);
  assert.equal(fiveSavers.hours[20], 20);

  console.log("  ✓ [2] parseAdminHistoryPayload validates JSONB and distinguishes migration_pending vs error");

  // [3] fetchAllPages 1,000-row pagination protection & truncation metadata
  const bigRows = Array.from({ length: 2500 }, (_, i) => ({ id: i }));
  const { items: allPaged, truncated: notTruncated } = await queries.fetchAllPages(async (from, to) => ({
    data: bigRows.slice(from, to + 1),
    error: null,
  }));
  assert.equal(allPaged.length, 2500, "must fetch all pages past 1,000 rows");
  assert.equal(notTruncated, false);

  // Exact 50,000 rows must NOT be marked truncated (1-row probe returns empty)
  const exact50k = Array.from({ length: 50000 }, (_, i) => ({ id: i }));
  const { items: exactRows, truncated: exactTruncated } = await queries.fetchAllPages(async (from, to) => ({
    data: exact50k.slice(from, to + 1),
    error: null,
  }));
  assert.equal(exactRows.length, 50000);
  assert.equal(exactTruncated, false, "exact 50,000 rows must not be flagged as truncated");

  // 50,001 rows MUST be marked truncated (1-row probe returns 1 row)
  const over50k = Array.from({ length: 50001 }, (_, i) => ({ id: i }));
  const { items: capRows, truncated: isTruncated } = await queries.fetchAllPages(async (from, to) => ({
    data: over50k.slice(from, to + 1),
    error: null,
  }));
  assert.equal(capRows.length, 50000);
  assert.equal(isTruncated, true, "must flag truncated when >50,000 rows exist");
  console.log("  ✓ [3] fetchAllPages paginates cleanly past 1,000-row cap and reports truncation");

  // [4] listAdminUsers real activity_events & Worth winning back threshold
  const oldActivityIso = new Date(Date.now() - 20 * 86400 * 1000).toISOString();
  const recentActivityIso = new Date(Date.now() - 2 * 86400 * 1000).toISOString();
  const nowIso = new Date().toISOString();
  const usersDb = makeMockSupabase({
    profiles: [
      { id: "u1", full_name: "Drifting Keen", email: "u1@example.test", role_title: null, created_at: oldActivityIso, updated_at: nowIso },
      { id: "u2", full_name: "Active Keen", email: "u2@example.test", role_title: null, created_at: oldActivityIso, updated_at: oldActivityIso },
      { id: "u3", full_name: "No Activity", email: "u3@example.test", role_title: null, created_at: oldActivityIso, updated_at: oldActivityIso },
    ],
    user_roles: [],
    beta_testers: [],
    resources: [
      ...Array.from({ length: 12 }, () => ({ user_id: "u1" })),
      ...Array.from({ length: 12 }, () => ({ user_id: "u2" })),
      ...Array.from({ length: 12 }, () => ({ user_id: "u3" })),
    ],
    collections: [],
    activity_events: [
      { user_id: "u1", created_at: oldActivityIso },
      { user_id: "u2", created_at: recentActivityIso },
    ],
  });
  const { items: usersList, truncated: usersTruncated } = await queries.listAdminUsers(usersDb, {});
  assert.equal(usersTruncated, false);
  const u1 = usersList.find((u) => u.id === "u1");
  const u2 = usersList.find((u) => u.id === "u2");
  const u3 = usersList.find((u) => u.id === "u3");
  assert.equal(u1.last_active_at, oldActivityIso, "must use activity_events.created_at, not profiles.updated_at");
  assert.equal(u2.last_active_at, recentActivityIso);
  assert.equal(u3.last_active_at, null);

  const overflowActivityDb = makeMockSupabase({
    profiles: [{ id: "u1", full_name: "U1", email: "u1@example.test", role_title: null, created_at: oldActivityIso, updated_at: nowIso }],
    user_roles: [],
    beta_testers: [],
    resources: [],
    collections: [],
    activity_events: Array.from({ length: 50001 }, () => ({ user_id: "u1", created_at: oldActivityIso })),
  });
  const overflowUsersRes = await queries.listAdminUsers(overflowActivityDb, {});
  assert.equal(overflowUsersRes.truncated, true, "listAdminUsers must report truncated: true when activity_events overflows 50,000 rows");
  console.log("  ✓ [4] listAdminUsers computes last_active_at from activity_events.created_at and propagates truncated");

  // [5] UTC Insights heatmap, calendar & empty-data behavior (date-independent fixture)
  const recentUtc = new Date(Date.now() - 2 * 86400 * 1000);
  recentUtc.setUTCHours(19, 30, 0, 0);
  const expectedMonZeroDay = (recentUtc.getUTCDay() + 6) % 7;
  const utcSample = recentUtc.toISOString();
  const insightsDb = makeMockSupabase({
    resources: Array.from({ length: 5 }, (_, i) => ({
      user_id: `saver-${i}`, platform: "GITHUB", category: "Frontend", status: "To explore", created_at: utcSample,
    })),
    collections: [],
  });
  const insights = await queries.getAdminInsights(insightsDb, 30);
  assert.equal(insights.utcHeatmap.length, 7);
  assert.equal(insights.utcHeatmap[0].length, 24);
  assert.equal(insights.utcCalendar.length, 77);
  assert.equal(insights.patternsShown, true);
  assert.equal(insights.utcHeatmap[expectedMonZeroDay][19], 5);
  assert.equal(insights.eveningPctUtc, 100);

  // Hours and days made by fewer than 5 people never leave the server.
  const fewPeople = await queries.getAdminInsights(
    makeMockSupabase({
      resources: Array.from({ length: 40 }, (_, i) => ({
        user_id: `saver-${i % 4}`, platform: "GITHUB", category: "Frontend", status: "To explore", created_at: utcSample,
      })),
      collections: [],
    }),
    30
  );
  assert.equal(fewPeople.patternsShown, false);
  assert.equal(fewPeople.resourcesInRange, 40, "plain totals stay");
  assert.ok(fewPeople.utcHeatmap.flat().every((n) => n === 0));
  assert.ok(fewPeople.utcCalendar.every((d) => d.count === 0));
  assert.equal(fewPeople.busiestUtcSlot, null);
  assert.equal(fewPeople.eveningPctUtc, 0);

  const emptyDb = makeMockSupabase({ resources: [], collections: [] });
  const emptyInsights = await queries.getAdminInsights(emptyDb, 30);
  assert.equal(emptyInsights.totalResources, 0);
  assert.equal(emptyInsights.busiestUtcSlot, null);
  assert.equal(emptyInsights.eveningPctUtc, 0);
  console.log("  ✓ [5] getAdminInsights computes 7x24 UTC heatmap, 77-day calendar, and empty state");

  // [6] OverviewReplay & UsersOrbit component contracts
  const replaySrc = read("src/components/admin/overview-replay.tsx");
  assert.match(replaySrc, /Math\.min\(2,\s*window\.devicePixelRatio/);
  assert.match(replaySrc, /document\.hidden/);
  assert.match(replaySrc, /IntersectionObserver/);
  assert.match(replaySrc, /useAdminMotion/);
  assert.match(replaySrc, /ArrowLeft/);
  assert.match(replaySrc, /ArrowRight/);

  const orbitSrc = read("src/components/admin/users-orbit.tsx");
  assert.match(orbitSrc, /ORBIT_MIN_USERS\s*=\s*5/);
  assert.match(orbitSrc, /WIN_BACK_MIN_RESOURCES\s*=\s*10/);
  assert.match(orbitSrc, /WIN_BACK_INACTIVE_DAYS\s*=\s*14/);
  console.log("  ✓ [6] OverviewReplay & UsersOrbit enforce performance, DPR, pause, and threshold contracts");

  console.log("\nSummary: 6 passed, 0 failed\n");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
