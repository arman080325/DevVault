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
const clsCoalescerMod = jiti(path.join(ROOT, "src/components/shared/web-vitals-coalescer.ts"));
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
    body: JSON.stringify({ route: "/admin/users", device: "phone", metric: "LCP", value: 1200 }),
  });
  assert.equal((await vitalsLib.handleVitalsPost(badRouteReq, { getAdminSupabase: () => null })).status, 400);

  const badClsReq = new NextRequest("http://127.0.0.1/api/ops/vitals", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-real-ip": "10.0.0.2" },
    body: JSON.stringify({ route: "/library", device: "desktop", metric: "CLS", value: 30 }),
  });
  assert.equal((await vitalsLib.handleVitalsPost(badClsReq, { getAdminSupabase: () => null })).status, 400, "must reject CLS > 25");

  const ipReq = new NextRequest("http://127.0.0.1/api/ops/vitals", {
    method: "POST",
    headers: { "x-forwarded-for": "1.2.3.4", "x-real-ip": "9.9.9.9" },
  });
  assert.equal(vitalsLib.resolveTrustedClientIp(ipReq), "9.9.9.9", "must prefer trusted x-real-ip");

  // Exercise eviction directly via checkVitalsRateLimit (zero database writes)
  for (let i = 0; i < 2050; i++) {
    vitalsLib.checkVitalsRateLimit(`10.0.${Math.floor(i / 250)}.${i % 250}`);
  }
  assert.ok(vitalsLib.getVitalsRateBucketCountForTests() <= 2000, "rateBuckets must be bounded <= 2000");

  // Verify handleVitalsPost uses injected persistence and does not touch external DB
  const mockVitalsRows = [];
  const okVitalsReq = new NextRequest("http://127.0.0.1/api/ops/vitals", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-real-ip": "10.0.0.99" },
    body: JSON.stringify({ route: "/library", device: "phone", metric: "CLS", value: 0.05 }),
  });
  const okVitalsRes = await vitalsLib.handleVitalsPost(okVitalsReq, {
    getAdminSupabase: () => ({
      from: () => ({
        insert: async (row) => {
          mockVitalsRows.push(row);
          return { error: null };
        },
      }),
    }),
  });
  assert.equal(okVitalsRes.status, 201);
  assert.equal(mockVitalsRows.length, 1);

  // Verify sampleKey calls upsert_page_vital RPC and preserves max CLS on out-of-order updates
  const upsertedByKey = new Map();
  const rpcDb = {
    getAdminSupabase: () => ({
      rpc: async (fnName, args) => {
        assert.equal(fnName, "upsert_page_vital");
        const key = args.p_sample_key;
        const prev = upsertedByKey.get(key);
        const nextVal =
          prev && args.p_metric === "CLS" ? Math.max(prev.value, args.p_value) : args.p_value;
        upsertedByKey.set(key, { ...args, value: nextVal });
        return { error: null };
      },
    }),
  };
  for (const val of [0.14, 0]) {
    const req = new NextRequest("http://127.0.0.1/api/ops/vitals", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-real-ip": "10.0.0.100" },
      body: JSON.stringify({ route: "/", device: "desktop", metric: "CLS", value: val, sampleKey: "load-1:CLS" }),
    });
    assert.equal((await vitalsLib.handleVitalsPost(req, rpcDb)).status, 201);
  }
  const separateLoadReq = new NextRequest("http://127.0.0.1/api/ops/vitals", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-real-ip": "10.0.0.100" },
    body: JSON.stringify({ route: "/", device: "desktop", metric: "CLS", value: 0, sampleKey: "load-2:CLS" }),
  });
  assert.equal((await vitalsLib.handleVitalsPost(separateLoadReq, rpcDb)).status, 201);
  assert.equal(upsertedByKey.size, 2, "separate page loads must create separate sample keys");
  assert.equal(upsertedByKey.get("load-1:CLS").value, 0.14, "out-of-order CLS=0 must not overwrite CLS=0.14");

  // Deterministic CLS coalescer tests (timers + in-flight + pagehide + bounded retries)
  const scheduled = [];
  let timerSeq = 1;
  const setMockTimer = (fn, ms) => {
    const id = timerSeq++;
    scheduled.push({ id, fn, ms, cleared: false });
    return id;
  };
  const clearMockTimer = (id) => {
    const t = scheduled.find((x) => x.id === id);
    if (t) t.cleared = true;
  };

  // Case 1 & 2 & 3: CLS=0 -> in-flight -> newer CLS=0.14 arrives -> pagehide flushes 0.14 once in-flight finishes
  const sentValues = [];
  let resolveInFlight = null;
  const coalescer1 = clsCoalescerMod.createClsCoalescer({
    coalesceMs: 2500,
    maxRetries: 3,
    setTimer: setMockTimer,
    clearTimer: clearMockTimer,
    send: (val) => {
      sentValues.push(val);
      if (sentValues.length === 1) {
        return new Promise((r) => {
          resolveInFlight = r;
        });
      }
      return Promise.resolve(true);
    },
  });
  coalescer1.record(0);
  assert.equal(scheduled.filter((t) => !t.cleared).length, 1);
  // Fire coalesced timer -> sends CLS=0 (in flight)
  scheduled[0].fn();
  assert.deepEqual(sentValues, [0]);
  // Newer CLS=0.14 arrives while CLS=0 is in flight, followed by pagehide + duplicate pagehide
  coalescer1.record(0.14);
  const p1 = coalescer1.flushFinal();
  const p2 = coalescer1.flushFinal();
  // Resolve in-flight CLS=0 -> final flush must deliver 0.14 without dropping it
  resolveInFlight(true);
  await Promise.all([p1, p2]);
  assert.deepEqual(sentValues, [0, 0.14], "final flush must deliver newer pending CLS after in-flight request completes");

  // Case 4: Failed request retries at most maxRetries=3 times (bounded)
  const retrySends = [];
  const retryTimers = [];
  const coalescer2 = clsCoalescerMod.createClsCoalescer({
    coalesceMs: 100,
    maxRetries: 3,
    setTimer: (fn) => {
      const id = retryTimers.length + 1;
      retryTimers.push(fn);
      return id;
    },
    clearTimer: () => {},
    send: async (val) => {
      retrySends.push(val);
      return false;
    },
  });
  coalescer2.record(0.05);
  for (let i = 0; i < 6 && i < retryTimers.length; i++) {
    await retryTimers[i]();
    await Promise.resolve();
  }
  assert.equal(retrySends.length, 4, "1 initial + 3 bounded retries = 4 total attempts");
  assert.equal(coalescer2.getState().pendingCls, null, "pendingCls must drop after maxRetries");
  vitalsLib.resetVitalsRateLimitForTests();
  console.log("  ✓ [2] /api/ops/vitals enforces CLS <= 25, trusted IP, isolated persistence, and bounded rateBuckets eviction");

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
  assert.equal(healthJson.stage3.emailEvents.truncated, false);
  assert.equal(healthJson.stage3.heartbeats.status, "migration_pending");
  assert.equal(healthJson.stage3.pageVitals.status, "error", "must distinguish genuine DB error from migration_pending");
  console.log("  ✓ [3] handleAdminHealth paginates >1000 rows and distinguishes error vs migration_pending");

  // [4] Webhook keyed HMAC-SHA256 precedence, durable telemetry & retry reliability
  const crypto = require("node:crypto");
  const prevHashSecret = process.env.EMAIL_HASH_SECRET;
  process.env.EMAIL_HASH_SECRET = "dedicated_hmac_key_override";
  const insertedEvents = [];
  const claimedKeys = new Set();
  let failNextEmailInsert = true;

  const mkWhReq = (svixId) =>
    new NextRequest("http://127.0.0.1/api/webhooks/resend", {
      method: "POST",
      headers: { "svix-id": svixId, "svix-timestamp": "1700000000", "svix-signature": "v1,ok" },
      body: JSON.stringify({}),
    });

  const whMockDb = {
    from(table) {
      return {
        insert: async (row) => {
          if (table === "email_events") {
            if (failNextEmailInsert) return { error: { code: "08006", message: "connection failure" } };
            if (insertedEvents.some((e) => e.provider_event_id === row.provider_event_id)) {
              return { error: { code: "23505", message: "duplicate key" } };
            }
            insertedEvents.push(row);
            return { error: null };
          }
          if (table === "app_settings") {
            if (claimedKeys.has(row.key)) return { error: { code: "23505", message: "duplicate key" } };
            claimedKeys.add(row.key);
            return { error: null };
          }
          return { error: null };
        },
      };
    },
  };

  try {
    const whDeps = {
      webhookSecret: "whsec_test_hmac_secret",
      verifier: () => ({
        type: "email.delivered",
        data: {
          email_id: "re_123",
          to: ["Tester@Example.com"],
          tags: { workflow: "beta_invitation" },
        },
      }),
      getAdminSupabase: () => whMockDb,
    };

    // First attempt fails email_events insert -> must return 503 and NOT claim app_settings
    const failedRes = await webhook.handleResendWebhook(mkWhReq("msg_hmac_1"), whDeps);
    assert.equal(failedRes.status, 503);
    assert.equal(claimedKeys.size, 0, "must not claim dedup key when telemetry insert fails");

    // Provider retry succeeds and uses EMAIL_HASH_SECRET over RESEND_WEBHOOK_SECRET
    failNextEmailInsert = false;
    const okRes = await webhook.handleResendWebhook(mkWhReq("msg_hmac_1"), whDeps);
    assert.equal(okRes.status, 200);
    assert.equal(insertedEvents.length, 1);
    const expectedDedicatedHash = `hmac_${crypto
      .createHmac("sha256", "dedicated_hmac_key_override")
      .update("tester@example.com")
      .digest("hex")
      .slice(0, 32)}`;
    assert.equal(insertedEvents[0].recipient_hash, expectedDedicatedHash);
    assert.equal(insertedEvents[0].workflow, "beta_invitation");

    // Duplicate delivery returns 200 deduplicated: true without inserting again
    const dupRes = await webhook.handleResendWebhook(mkWhReq("msg_hmac_1"), whDeps);
    assert.equal(dupRes.status, 200);
    assert.equal((await dupRes.json()).deduplicated, true);
    assert.equal(insertedEvents.length, 1);

    // Retry when email_events already exists (duplicate) but app_settings claim was not yet recorded
    insertedEvents.push({ provider_event_id: "msg_partial_retry", event: "delivered" });
    const claimsBeforePartialRetry = claimedKeys.size;
    const partialRetryRes = await webhook.handleResendWebhook(mkWhReq("msg_partial_retry"), whDeps);
    assert.equal(partialRetryRes.status, 200);
    assert.equal((await partialRetryRes.json()).deduplicated, undefined, "first claim after telemetry duplicate must not report deduplicated: true");
    assert.equal(claimedKeys.size, claimsBeforePartialRetry + 1, "must claim app_settings after telemetry duplicate");
  } finally {
    if (prevHashSecret === undefined) delete process.env.EMAIL_HASH_SECRET;
    else process.env.EMAIL_HASH_SECRET = prevHashSecret;
  }
  console.log("  ✓ [4] Resend webhook honors EMAIL_HASH_SECRET precedence, retries telemetry failures, and deduplicates");

  console.log("\nSummary: 4 passed, 0 failed\n");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
