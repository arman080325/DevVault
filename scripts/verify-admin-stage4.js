/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * DevVault — Admin Console V2 Stage 4 Verification Suite
 *
 * Tests:
 *  1. getStage4Overview unconfigured vs configured quotas & backup metadata
 *  2. savePlanLimits optimistic concurrency (409 STALE_RECORD) & mandatory audit log
 *  3. previewTurnBackTime validation (future / >90d rejected), counts-only privacy, audit log
 *  4. handleAdminHealth & handleAdminOperationsPost Stage 4 auth (401/403) & 503 audit failure
 */

const assert = require("node:assert/strict");
const path = require("node:path");
const { NextRequest } = require("next/server");
const jitiFactory = require("jiti");

const serverOnlyPath = require.resolve("server-only");
require.cache[serverOnlyPath] = {
  id: serverOnlyPath,
  filename: serverOnlyPath,
  loaded: true,
  exports: {},
};

const ROOT = path.resolve(__dirname, "..");
const jiti = jitiFactory(__filename, {
  alias: { "@": path.join(ROOT, "src") },
});

const stage4 = jiti(path.join(ROOT, "src/lib/admin/stage4.ts"));
const ops = jiti(path.join(ROOT, "src/lib/admin/operations.ts"));

function createMockSupabase(opts = {}) {
  const auditInserts = [];
  const settingsUpserts = [];
  const counts = {
    profiles: opts.profilesCount ?? 12,
    resources: opts.resourcesCount ?? 140,
    admin_audit_log: opts.auditCount ?? 25,
    email_events: opts.emailCount ?? 8,
    beta_feedback: opts.feedbackCount ?? 3,
  };
  const settingsByKey = opts.settingsByKey || {};
  const auditInsertError = opts.auditInsertError || null;

  function makeChain(table) {
    const state = { filters: {} };
    const chain = {
      select() {
        return chain;
      },
      eq(col, val) {
        state.filters[col] = val;
        return chain;
      },
      gte() {
        return chain;
      },
      gt() {
        return chain;
      },
      limit() {
        if (table === "beta_feedback_attachments") {
          return Promise.resolve({
            data: [{ size_bytes: 1024 * 1024 }, { size_bytes: 512 * 1024 }],
            error: null,
          });
        }
        return Promise.resolve({ data: [], error: null });
      },
      maybeSingle() {
        if (table === "app_settings") {
          const row = settingsByKey[state.filters.key] ?? null;
          return Promise.resolve({ data: row, error: null });
        }
        return Promise.resolve({ data: null, error: null });
      },
      upsert(payload) {
        if (table === "app_settings") settingsUpserts.push(payload);
        return Promise.resolve({ error: null });
      },
      insert(payload) {
        if (table === "admin_audit_log") {
          auditInserts.push(payload);
          return Promise.resolve({ error: auditInsertError });
        }
        return Promise.resolve({ error: null });
      },
      then(resolve) {
        return Promise.resolve({
          count: counts[table] ?? 0,
          data: [],
          error: null,
        }).then(resolve);
      },
    };
    return chain;
  }

  return {
    auditInserts,
    settingsUpserts,
    from(table) {
      return makeChain(table);
    },
    storage: {
      from() {
        return {
          list: () => Promise.resolve({ data: [], error: null }),
        };
      },
      getBucket: () => Promise.resolve({ data: { public: false }, error: null }),
    },
  };
}

const ADMIN_ACTOR = {
  id: "00000000-0000-0000-0000-000000000001",
  email: "admin@example.test",
  user_metadata: { full_name: "Admin QA" },
};

async function run() {
  console.log("\nDevVault Admin Console V2 — Stage 4 Verification Suite\n");

  // [1] Unconfigured overview
  const unconfiguredDb = createMockSupabase();
  const unconf = await stage4.getStage4Overview(unconfiguredDb);
  assert.equal(unconf.limitsConfigured, false);
  assert.equal(unconf.limitsUpdatedAt, null);
  assert.equal(unconf.limits.length, 5);
  assert.equal(unconf.limits.find((l) => l.id === "users").used, 12);
  assert.equal(unconf.limits.find((l) => l.id === "users").max, null);
  assert.equal(unconf.limits.find((l) => l.id === "storage_mb").used, 1.5);
  assert.equal(unconf.backups.configured, false);
  assert.equal(unconf.backups.restoreSupported, false);
  assert.equal(unconf.backups.records.length, 0);
  console.log("PASS  [1] getStage4Overview returns honest unconfigured state");

  // [2] Configured overview
  const configuredDb = createMockSupabase({
    settingsByKey: {
      admin_plan_limits: {
        updated_at: "2026-12-27T10:00:00.000Z",
        value: { quotas: [{ id: "users", max: 100 }, { id: "resources", max: 5000 }] },
      },
      admin_backup_records: {
        updated_at: "2026-12-27T09:00:00.000Z",
        value: {
          records: [
            {
              id: "bk-1",
              timestamp: "2026-12-27T08:00:00.000Z",
              status: "verified",
              restoreReady: true,
              label: "Nightly snapshot",
            },
          ],
        },
      },
    },
  });
  const conf = await stage4.getStage4Overview(configuredDb);
  assert.equal(conf.limitsConfigured, true);
  assert.equal(conf.limitsUpdatedAt, "2026-12-27T10:00:00.000Z");
  assert.equal(conf.limits.find((l) => l.id === "users").max, 100);
  assert.equal(conf.limits.find((l) => l.id === "users").projected, 14);
  assert.equal(conf.backups.configured, true);
  assert.equal(conf.backups.restoreSupported, false);
  assert.equal(conf.backups.lastVerifiedAt, "2026-12-27T08:00:00.000Z");
  console.log("PASS  [2] getStage4Overview loads configured quotas & backup metadata");

  // [3] savePlanLimits concurrency & audit
  const staleRes = await stage4.savePlanLimits(configuredDb, ADMIN_ACTOR, {
    kind: "plan_limits",
    updatedAt: "2026-12-26T00:00:00.000Z",
    quotas: [{ id: "users", max: 200 }],
  });
  assert.equal(staleRes.ok, false);
  assert.equal(staleRes.status, 409);
  assert.equal(staleRes.code, "STALE_RECORD");

  const saveRes = await stage4.savePlanLimits(configuredDb, ADMIN_ACTOR, {
    kind: "plan_limits",
    updatedAt: "2026-12-27T10:00:00.000Z",
    quotas: [{ id: "users", max: 250 }],
  });
  assert.equal(saveRes.ok, true);
  assert.equal(saveRes.audit.ok, true);
  assert.equal(configuredDb.settingsUpserts.length, 1);
  assert.equal(configuredDb.auditInserts.length, 1);
  console.log("PASS  [3] savePlanLimits enforces 409 STALE_RECORD & writes audit log");

  // [4] previewTurnBackTime validation, counts-only privacy & audit
  const futureIso = new Date(Date.now() + 3600 * 1000).toISOString();
  const futureRes = await stage4.previewTurnBackTime(configuredDb, ADMIN_ACTOR, futureIso);
  assert.equal(futureRes.ok, false);
  assert.equal(futureRes.status, 400);

  const oldIso = new Date(Date.now() - 95 * 86400 * 1000).toISOString();
  const oldRes = await stage4.previewTurnBackTime(configuredDb, ADMIN_ACTOR, oldIso);
  assert.equal(oldRes.ok, false);
  assert.equal(oldRes.status, 400);

  const validIso = new Date(Date.now() - 3600 * 1000).toISOString();
  const prevRes = await stage4.previewTurnBackTime(configuredDb, ADMIN_ACTOR, validIso);
  assert.equal(prevRes.ok, true);
  assert.deepEqual(Object.keys(prevRes.preview).sort(), [
    "accounts",
    "dryRunOnly",
    "links",
    "recoveryPoint",
    "reports",
  ]);
  assert.equal(prevRes.preview.dryRunOnly, true);
  assert.equal(prevRes.preview.links, 140);
  assert.equal(prevRes.preview.reports, 3);
  assert.equal(prevRes.preview.accounts, 12);
  assert.equal(configuredDb.auditInserts.length, 2);
  console.log("PASS  [4] previewTurnBackTime validates window, returns counts-only & audits");

  // [5] API auth guards (401/403) and 503 on audit failure
  const unauthReq = new NextRequest("http://127.0.0.1:3045/api/admin/operations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "turn_back_time_preview", recoveryPoint: validIso }),
  });
  const unauthRes = await ops.handleAdminOperationsPost(unauthReq, {
    getServerSupabase: async () => ({
      auth: {
        getUser: async () => ({ data: { user: null }, error: null }),
      },
    }),
    getAdminSupabase: () => configuredDb,
  });
  assert.equal(unauthRes.status, 401);

  const nonAdminRes = await ops.handleAdminOperationsPost(unauthReq, {
    getServerSupabase: async () => ({
      auth: {
        getUser: async () => ({
          data: { user: { id: "user-1", email: "user@example.test" } },
          error: null,
        }),
      },
    }),
    getAdminSupabase: () => ({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { role: "user" }, error: null }),
          }),
        }),
      }),
    }),
  });
  assert.equal(nonAdminRes.status, 403);

  const failingAuditDb = createMockSupabase({
    auditInsertError: { message: "audit ledger unavailable", code: "42P01" },
  });
  const auditFailReq = new NextRequest("http://127.0.0.1:3045/api/admin/operations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "turn_back_time_preview", recoveryPoint: validIso }),
  });
  const auditFailRes = await ops.handleAdminOperationsPost(auditFailReq, {
    getServerSupabase: async () => ({
      auth: {
        getUser: async () => ({ data: { user: ADMIN_ACTOR }, error: null }),
      },
    }),
    getAdminSupabase: () => ({
      ...failingAuditDb,
      from(table) {
        if (table === "user_roles") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { role: "admin" }, error: null }),
              }),
            }),
          };
        }
        return failingAuditDb.from(table);
      },
    }),
  });
  assert.equal(auditFailRes.status, 503);
  console.log("PASS  [5] Stage 4 API enforces 401/403 auth & 503 on audit failure\n");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
