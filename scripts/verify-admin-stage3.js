/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * DevVault — Admin Console V2 Stage 3 Verification Suite
 *
 * Tests all 5 review findings:
 *  1. SQL migration: RLS, revokes, service_role grants, idx_page_vitals_created_at,
 *     service_checks CHECK constraint, and prune_admin_telemetry(p_keep_days)
 *  2. /api/ops/vitals: allowlist, CLS <= 25, trusted IP resolution, bounded rateBuckets eviction
 *  3. handleAdminHealth: fetchAllPages > 1000-row pagination, independent migration_pending vs error
 *  4. Resend webhook: keyed HMAC-SHA256 recipient_hash & allowlisted workflow attribution
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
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

const vitalsRoute = jiti(path.join(ROOT, "src/app/api/ops/vitals/route.ts"));
const vitalsLib = jiti(path.join(ROOT, "src/lib/admin/vitals.ts"));
const ops = jiti(path.join(ROOT, "src/lib/admin/operations.ts"));
const webhook = jiti(path.join(ROOT, "src/lib/email/webhook.ts"));

function read(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

async function run() {
  console.log("\nDevVault Admin Console V2 — Stage 3 Verification Suite\n");

  // [1] SQL Migration security, indexes, constraint, and 90-day retention RPC
  const sql = read("supabase/migrations/20261227010000_create_admin_stage3_telemetry.sql");
  for (const tbl of ["email_events", "page_vitals", "service_checks"]) {
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${tbl}`));
    assert.match(sql, new RegExp(`ALTER TABLE public\\.${tbl} ENABLE ROW LEVEL SECURITY`));
    assert.match(sql, new RegExp(`REVOKE ALL ON TABLE public\\.${tbl} FROM PUBLIC, anon, authenticated`));
    assert.match(sql, new RegExp(`GRANT ALL ON TABLE public\\.${tbl} TO service_role`));
  }
  assert.match(sql, /idx_page_vitals_created_at/);
  assert.match(sql, /CHECK \(service IN \('database', 'storage', 'auth', 'resend'\)\)/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.prune_admin_telemetry/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.prune_admin_telemetry\(integer\) FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.prune_admin_telemetry\(integer\) TO service_role/);
  console.log("  ✓ [1] Stage 3 SQL migration enforces RLS, index, service CHECK, and prune_admin_telemetry");

  // [2] /api/ops/vitals: allowlist, CLS <= 25, trusted IP & bounded rateBuckets
  vitalsLib.resetVitalsRateLimitForTests();
  const badRouteReq = new NextRequest("http://127.0.0.1/api/ops/vitals", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-real-ip": "10.0.0.1" },
    body: JSON.stringify({ route: "/admin/secret", device: "desktop", metric: "LCP", value: 1200 }),
  });
  assert.equal((await vitalsRoute.POST(badRouteReq)).status, 400);

  const badClsReq = new NextRequest("http://127.0.0.1/api/ops/vitals", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-real-ip": "10.0.0.2" },
    body: JSON.stringify({ route: "/library", device: "desktop", metric: "CLS", value: 30 }),
  });
  assert.equal((await vitalsRoute.POST(badClsReq)).status, 400, "must reject CLS > 25");

  const ipReq = new NextRequest("http://127.0.0.1/api/ops/vitals", {
    method: "POST",
    headers: { "x-forwarded-for": "1.2.3.4", "x-real-ip": "9.9.9.9" },
  });
  assert.equal(vitalsLib.resolveTrustedClientIp(ipReq), "9.9.9.9", "must prefer trusted x-real-ip");

  for (let i = 0; i < 2050; i++) {
    const r = new NextRequest("http://127.0.0.1/api/ops/vitals", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-real-ip": `10.0.${Math.floor(i / 250)}.${i % 250}` },
      body: JSON.stringify({ route: "/library", device: "phone", metric: "CLS", value: 0.05 }),
    });
    await vitalsRoute.POST(r);
  }
  assert.ok(vitalsLib.getVitalsRateBucketCountForTests() <= 2000, "rateBuckets must be bounded <= 2000");
  vitalsLib.resetVitalsRateLimitForTests();
  console.log("  ✓ [2] /api/ops/vitals enforces CLS <= 25, trusted IP, and bounded rateBuckets eviction");

  // [3] handleAdminHealth: independent error vs migration_pending + >1000 pagination
  const mixedSupabase = {
    storage: { getBucket: async () => ({ data: { public: false }, error: null }) },
    from(table) {
      let rangeFrom = 0;
      let rangeTo = 999;
      return {
        select() { return this; },
        eq() { return this; },
        gte() { return this; },
        order() { return this; },
        limit() { return this; },
        range(f, t) { rangeFrom = f; rangeTo = t; return this; },
        insert: async () => ({ error: { code: "42P01", message: "does not exist" } }),
        maybeSingle: async () => ({ data: { user_id: "a1", role: "admin" }, error: null }),
        then(resolve) {
          if (table === "profiles") return resolve({ count: 1, error: null });
          if (table === "email_events") {
            const all = Array.from({ length: 1200 }, () => ({ event: "delivered" }));
            return resolve({ data: all.slice(rangeFrom, rangeTo + 1), error: null });
          }
          if (table === "page_vitals") {
            return resolve({ data: null, error: { code: "57014", message: "statement timeout" } });
          }
          return resolve({ data: null, error: { code: "42P01", message: "does not exist" } });
        },
      };
    },
  };

  const healthReq = new NextRequest("http://127.0.0.1/api/admin/health", {
    headers: { authorization: "Bearer test-token" },
  });
  const healthRes = await ops.handleAdminHealth(healthReq, {
    getServerSupabase: async () => ({
      auth: { getUser: async () => ({ data: { user: { id: "a1", email: "a@example.test" } }, error: null }) },
    }),
    getAdminSupabase: () => mixedSupabase,
  });
  assert.equal(healthRes.status, 200);
  const healthJson = await healthRes.json();
  assert.equal(healthJson.stage3.emailEvents.status, "ready");
  assert.equal(healthJson.stage3.emailEvents.counts.delivered, 1200, "must paginate past 1000 rows");
  assert.equal(healthJson.stage3.heartbeats.status, "migration_pending");
  assert.equal(healthJson.stage3.pageVitals.status, "error", "must distinguish genuine DB error from migration_pending");
  console.log("  ✓ [3] handleAdminHealth paginates >1000 rows and distinguishes error vs migration_pending");

  // [4] Webhook keyed HMAC-SHA256 recipient_hash & workflow attribution
  const insertedEvents = [];
  const whReq = new NextRequest("http://127.0.0.1/api/webhooks/resend", {
    method: "POST",
    headers: { "svix-id": "msg_hmac_1", "svix-timestamp": "1700000000", "svix-signature": "v1,ok" },
    body: JSON.stringify({}),
  });
  const whRes = await webhook.handleResendWebhook(whReq, {
    webhookSecret: "whsec_test_hmac_secret",
    verifier: () => ({
      type: "email.delivered",
      data: {
        email_id: "re_123",
        to: ["Tester@Example.com"],
        tags: { workflow: "beta_invitation" },
      },
    }),
    getAdminSupabase: () => ({
      from(table) {
        return {
          insert: async (row) => {
            if (table === "email_events") insertedEvents.push(row);
            return { error: null };
          },
        };
      },
    }),
  });
  assert.equal(whRes.status, 200);
  assert.equal(insertedEvents.length, 1);
  assert.equal(insertedEvents[0].workflow, "beta_invitation");
  assert.match(insertedEvents[0].recipient_hash, /^hmac_[0-9a-f]{32}$/);
  assert.ok(!insertedEvents[0].recipient_hash.includes("example.com"));
  console.log("  ✓ [4] Resend webhook persists keyed HMAC-SHA256 recipient_hash and validated workflow");

  console.log("\nSummary: 4 passed, 0 failed\n");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
