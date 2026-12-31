/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * DevVault — Admin Console V2 Stage 4 Verification Suite
 *
 * Tests:
 *  1. getStage4Overview unconfigured, configured, and independent error/malformed states
 *  2. Storage aggregation pagination >1,000 rows and max-page truncation detection
 *  3. Atomic savePlanLimits: initial insert 23505 conflict & concurrent update 409 STALE_RECORD
 *  4. PlanLimitInputSchema: duplicate IDs, unknown IDs, and non-integer rejection
 *  5. Backup timestamp validation & numeric comparison
 *  6. previewTurnBackTime validation, counts-only privacy, and audit log
 *  7. API auth guards (401/403), 503 audit failure, and UI disclosure contracts
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const ts = require("typescript");
const Module = require("node:module");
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
  jsx: true,
});

const stage4 = jiti(path.join(ROOT, "src/lib/admin/stage4.ts"));
const ops = jiti(path.join(ROOT, "src/lib/admin/operations.ts"));

function loadTsxComponent(relPath) {
  const fullPath = path.join(ROOT, relPath);
  const src = fs.readFileSync(fullPath, "utf8");
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
    fileName: fullPath,
  });
  const mod = new Module(fullPath, module);
  mod.filename = fullPath;
  mod.paths = Module._nodeModulePaths(path.dirname(fullPath));
  mod._compile(outputText, fullPath);
  return mod.exports;
}

const { Stage4Panels } = loadTsxComponent("src/components/admin/stage4-panels.tsx");

function createMockSupabase(opts = {}) {
  const auditInserts = [];
  const counts = {
    profiles: opts.profilesCount ?? 12,
    resources: opts.resourcesCount ?? 140,
    admin_audit_log: opts.auditCount ?? 25,
    email_events: opts.emailCount ?? 8,
    beta_feedback: opts.feedbackCount ?? 3,
  };
  const attachmentRows = opts.attachmentRows ?? [
    { size_bytes: 1024 * 1024 },
    { size_bytes: 512 * 1024 },
  ];
  const emailEventRows = opts.emailEventRows ?? [
    { message_id: "msg-1" },
    { message_id: "msg-1" },
    { message_id: "msg-2" },
    { message_id: "msg-3" },
  ];
  const settingsStore = new Map(Object.entries(opts.settingsByKey || {}));
  const settingsErrors = opts.settingsErrors || {};
  const auditInsertError = opts.auditInsertError || null;

  function makeChain(table) {
    const state = { filters: {}, updatePayload: null };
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
      order() {
        return chain;
      },
      range(from, to) {
        if (table === "beta_feedback_attachments") {
          return Promise.resolve({
            data: attachmentRows.slice(from, to + 1),
            error: null,
          });
        }
        if (table === "email_events") {
          return Promise.resolve({
            data: emailEventRows.slice(from, to + 1),
            error: null,
          });
        }
        return Promise.resolve({ data: [], error: null });
      },
      maybeSingle() {
        if (table === "app_settings") {
          if (state.updatePayload) {
            const key = state.filters.key;
            const expectedUpdatedAt = state.filters.updated_at;
            const current = settingsStore.get(key);
            if (!current || current.updated_at !== expectedUpdatedAt) {
              return Promise.resolve({ data: null, error: null });
            }
            const nextRow = {
              value: state.updatePayload.value,
              updated_at: state.updatePayload.updated_at,
            };
            settingsStore.set(key, nextRow);
            return Promise.resolve({ data: { updated_at: nextRow.updated_at }, error: null });
          }
          const key = state.filters.key;
          if (settingsErrors[key]) {
            return Promise.resolve({ data: null, error: settingsErrors[key] });
          }
          return Promise.resolve({ data: settingsStore.get(key) ?? null, error: null });
        }
        return Promise.resolve({ data: null, error: null });
      },
      single() {
        if (table === "app_settings" && state.insertPayload) {
          const { key, value, updated_at } = state.insertPayload;
          if (settingsStore.has(key)) {
            return Promise.resolve({
              data: null,
              error: { code: "23505", message: "duplicate key value" },
            });
          }
          settingsStore.set(key, { value, updated_at });
          return Promise.resolve({ data: { updated_at }, error: null });
        }
        return Promise.resolve({ data: null, error: null });
      },
      insert(payload) {
        if (table === "app_settings") {
          state.insertPayload = payload;
          return chain;
        }
        if (table === "admin_audit_log") {
          auditInserts.push(payload);
          return Promise.resolve({ error: auditInsertError });
        }
        return Promise.resolve({ error: null });
      },
      update(payload) {
        state.updatePayload = payload;
        return chain;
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
    settingsStore,
    async rpc(name, args) {
      if (name !== "save_admin_plan_limits") {
        return { data: null, error: { code: "42883", message: `function public.${name} does not exist` } };
      }
      if (auditInsertError) {
        return { data: null, error: auditInsertError };
      }
      const existing = settingsStore.get("admin_plan_limits");
      const expected = args?.p_expected_updated_at ?? null;
      if (!expected && existing) {
        return { data: null, error: { code: "23505", message: "STALE_RECORD: already initialized" } };
      }
      if (expected && (!existing || existing.updated_at !== expected)) {
        return { data: null, error: { code: "P0001", message: "STALE_RECORD: concurrent update" } };
      }
      const nextIso = new Date().toISOString();
      settingsStore.set("admin_plan_limits", {
        value: { quotas: args.p_quotas },
        updated_at: nextIso,
      });
      auditInserts.push({ area: "system", action: "Updated Stage 4 plan limits", target_id: "admin_plan_limits" });
      return { data: { updated_at: nextIso }, error: null };
    },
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
  assert.equal(unconf.limitsStatus, "not_configured");
  assert.equal(unconf.limitsConfigured, false);
  assert.equal(unconf.limitsUpdatedAt, null);
  assert.equal(unconf.storageStatus, "ready");
  assert.equal(unconf.limits.find((l) => l.id === "users").used, 12);
  assert.equal(unconf.limits.find((l) => l.id === "emails_30d").used, 3, "must count distinct message_ids, not 4 lifecycle events");
  assert.equal(unconf.limits.find((l) => l.id === "storage_mb").used, 1.5);
  assert.equal(unconf.backups.status, "not_configured");
  assert.equal(unconf.backups.restoreSupported, false);
  console.log("PASS  [1] getStage4Overview returns honest unconfigured state");

  // [2] Independent error states, failed counts never fabricate 0, & PostgREST +00:00 offsets
  const errDb = createMockSupabase({
    settingsErrors: { admin_plan_limits: { message: "permission denied" } },
    settingsByKey: {
      admin_backup_records: {
        updated_at: "2026-12-27T09:00:00+00:00",
        value: {
          records: [
            { id: "bk-bad", timestamp: "not-a-date", status: "verified", label: "Corrupt" },
          ],
        },
      },
    },
  });
  const errView = await stage4.getStage4Overview(errDb);
  assert.equal(errView.limitsStatus, "error");
  assert.equal(errView.limitsConfigured, false);
  assert.ok(errView.limitsError);
  assert.equal(errView.backups.status, "error");
  assert.equal(errView.backups.records.length, 0);

  // Failed count queries must report used: null and projected: null (never 0) while preserving settings
  const failedCountDb = {
    from(table) {
      if (table === "app_settings") return createMockSupabase({
        settingsByKey: {
          admin_plan_limits: {
            updated_at: "2026-12-27T10:00:00+00:00",
            value: { quotas: [{ id: "users", max: 100 }] },
          },
        },
      }).from(table);
      return {
        select() { return this; },
        gte() { return this; },
        order() { return this; },
        range: async () =>
          table === "email_events"
            ? { data: null, error: { code: "42P01", message: "does not exist" } }
            : { data: null, error: { code: "57014", message: "timeout" } },
        then(resolve) {
          if (table === "email_events") {
            return Promise.resolve({ count: null, error: { code: "42P01", message: "does not exist" } }).then(resolve);
          }
          return Promise.resolve({ count: null, error: { code: "57014", message: "timeout" } }).then(resolve);
        },
      };
    },
  };
  const failedCountView = await stage4.getStage4Overview(failedCountDb);
  assert.equal(failedCountView.limitsStatus, "configured", "saved plan limits must still load when usage queries fail");
  assert.equal(failedCountView.limits.find((l) => l.id === "users").used, null);
  assert.equal(failedCountView.limits.find((l) => l.id === "users").usedStatus, "error");
  assert.equal(failedCountView.limits.find((l) => l.id === "users").projected, null);
  assert.equal(failedCountView.limits.find((l) => l.id === "emails_30d").used, null);
  assert.equal(failedCountView.limits.find((l) => l.id === "emails_30d").usedStatus, "migration_pending");

  // 50,001-row email_events scan must return usedStatus: "truncated" and projected: null (never a partial "ready" count)
  const overflowEmailDb = createMockSupabase({
    settingsByKey: {
      admin_plan_limits: {
        updated_at: "2026-12-27T10:00:00+00:00",
        value: { quotas: [{ id: "emails_30d", max: 1000 }] },
      },
    },
    emailEventRows: Array.from({ length: 50001 }, (_, i) => ({ message_id: `msg-${i}` })),
  });
  const overflowEmailView = await stage4.getStage4Overview(overflowEmailDb);
  const emailItem = overflowEmailView.limits.find((l) => l.id === "emails_30d");
  assert.equal(emailItem.used, null);
  assert.equal(emailItem.usedStatus, "truncated");
  assert.equal(emailItem.projected, null);

  // 50,001-row attachment scan must return storage_mb.used: null, usedStatus: "truncated", projected: null
  const overflowStorageDb = createMockSupabase({
    settingsByKey: {
      admin_plan_limits: {
        updated_at: "2026-12-27T10:00:00+00:00",
        value: { quotas: [{ id: "storage_mb", max: 500 }] },
      },
    },
    attachmentRows: Array.from({ length: 50001 }, () => ({ size_bytes: 1024 })),
  });
  const overflowStorageView = await stage4.getStage4Overview(overflowStorageDb);
  const storageItem = overflowStorageView.limits.find((l) => l.id === "storage_mb");
  assert.equal(overflowStorageView.storageStatus, "truncated");
  assert.equal(storageItem.used, null);
  assert.equal(storageItem.usedStatus, "truncated");
  assert.equal(storageItem.projected, null);

  // Render actual default Stage4Panels overview (not quota editor) and verify truncated storage rendering
  const defaultHtml = renderToStaticMarkup(
    React.createElement(Stage4Panels, { stage4: overflowStorageView, onRefresh: () => {} })
  );
  assert.ok(!defaultHtml.includes("<form"), "must render default overview, not quota editor form");
  assert.match(defaultHtml, /Feedback attachments[\s\S]*scan limit reached \(partial\)/);
  assert.match(defaultHtml, /Feedback attachments[\s\S]*partial \(scan limit\)/);
  assert.ok(!/Feedback attachments[\s\S]*?in 30 days at this pace[\s\S]*?Admin audit log rows/.test(defaultHtml), "must suppress projection on truncated storage");
  assert.ok(!/v2-tank near" aria-label="Feedback attachments/.test(defaultHtml), "must suppress near-limit warning on truncated storage");

  // Mutation-resistance check: changing storage_mb to ready must fail the truncated default-overview check
  const mutatedReadyView = {
    ...overflowStorageView,
    limits: overflowStorageView.limits.map((l) =>
      l.id === "storage_mb" ? { ...l, used: 499, usedStatus: "ready", projected: 574 } : l
    ),
  };
  const mutatedHtml = renderToStaticMarkup(
    React.createElement(Stage4Panels, { stage4: mutatedReadyView, onRefresh: () => {} })
  );
  assert.ok(!mutatedHtml.includes("partial (scan limit)"), "mutation check: ready state must not pass truncated check");

  assert.equal(
    stage4.PlanLimitInputSchema.safeParse({
      kind: "plan_limits",
      updatedAt: "2026-12-27T10:00:00+00:00",
      quotas: [{ id: "users", max: 100 }],
    }).success,
    true,
    "must accept PostgREST +00:00 offset timestamps"
  );
  console.log("PASS  [2] getStage4Overview distinguishes DB errors, unavailable counts (never 0), and +00:00 offsets");

  // [3] Backup timestamp validation + numeric comparison
  const backupDb = createMockSupabase({
    settingsByKey: {
      admin_backup_records: {
        updated_at: "2026-12-27T09:00:00.000Z",
        value: {
          records: [
            { id: "bk-1", timestamp: "2026-12-27T08:00:00.000Z", status: "verified", restoreReady: true, label: "Earlier" },
            { id: "bk-2", timestamp: "2026-12-27T09:30:00+02:00", status: "verified", restoreReady: true, label: "Offset" },
            { id: "bk-3", timestamp: "2026-12-27T08:45:00.000Z", status: "verified", restoreReady: true, label: "Latest UTC" },
            { id: "bk-bad", timestamp: "invalid", status: "verified", restoreReady: true, label: "Bad" },
          ],
        },
      },
    },
  });
  const backupView = await stage4.getStage4Overview(backupDb);
  assert.equal(backupView.backups.status, "configured");
  assert.equal(backupView.backups.records.length, 3);
  assert.equal(backupView.backups.lastVerifiedAt, "2026-12-27T08:45:00.000Z");
  console.log("PASS  [3] Backup timestamps validated and compared numerically");

  // [4] Storage pagination > 1,000 rows & max-page truncation
  const rows1250 = Array.from({ length: 1250 }, () => ({ size_bytes: 1024 }));
  const pagDb = createMockSupabase({ attachmentRows: rows1250 });
  const pagView = await stage4.getStage4Overview(pagDb);
  assert.equal(pagView.storageStatus, "ready");
  assert.equal(pagView.limits.find((l) => l.id === "storage_mb").used, Number(((1250 * 1024) / (1024 * 1024)).toFixed(2)));

  const rows50k = Array.from({ length: 50000 }, () => ({ size_bytes: 1024 }));
  const truncDb = createMockSupabase({ attachmentRows: rows50k });
  const truncView = await stage4.getStage4Overview(truncDb);
  assert.equal(truncView.storageStatus, "truncated");
  console.log("PASS  [4] Storage pagination handles >1,000 rows and detects scan-limit truncation");

  // [5] Deterministic equal-timestamp concurrency & atomic RPC path
  const raceDb = createMockSupabase();
  const realDateNow = Date.now;
  let fixedNow = Date.parse("2026-12-27T12:00:00.000Z");
  Date.now = () => fixedNow;
  const RealDate = Date;
  global.Date = class extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(fixedNow);
      else super(...args);
    }
    static now() {
      return fixedNow;
    }
  };

  try {
    const [initA, initB] = await Promise.all([
      stage4.savePlanLimits(raceDb, ADMIN_ACTOR, {
        kind: "plan_limits",
        updatedAt: null,
        quotas: [{ id: "users", max: 100 }],
      }),
      stage4.savePlanLimits(raceDb, ADMIN_ACTOR, {
        kind: "plan_limits",
        updatedAt: null,
        quotas: [{ id: "users", max: 200 }],
      }),
    ]);
    const initWins = [initA, initB].filter((r) => r.ok);
    const initConflicts = [initA, initB].filter((r) => !r.ok && r.status === 409 && r.code === "STALE_RECORD");
    assert.equal(initWins.length, 1);
    assert.equal(initConflicts.length, 1);

    const sharedUpdatedAt = initWins[0].updatedAt;
    fixedNow += 1000;
    const [updA, updB] = await Promise.all([
      stage4.savePlanLimits(raceDb, ADMIN_ACTOR, {
        kind: "plan_limits",
        updatedAt: sharedUpdatedAt,
        quotas: [{ id: "users", max: 300 }],
      }),
      stage4.savePlanLimits(raceDb, ADMIN_ACTOR, {
        kind: "plan_limits",
        updatedAt: sharedUpdatedAt,
        quotas: [{ id: "users", max: 400 }],
      }),
    ]);
    const updWins = [updA, updB].filter((r) => r.ok);
    const updConflicts = [updA, updB].filter((r) => !r.ok && r.status === 409 && r.code === "STALE_RECORD");
    assert.equal(updWins.length, 1);
    assert.equal(updConflicts.length, 1);

    // Atomic RPC rollback when audit fails
    const atomicAuditFailDb = {
      rpc: async () => ({
        data: null,
        error: { code: "42P01", message: "relation public.admin_audit_log does not exist" },
      }),
    };
    const atomicFailRes = await stage4.savePlanLimits(atomicAuditFailDb, ADMIN_ACTOR, {
      kind: "plan_limits",
      updatedAt: null,
      quotas: [{ id: "users", max: 500 }],
    });
    assert.equal(atomicFailRes.ok, false);
    assert.equal(atomicFailRes.status, 503);

    // Missing RPC must return 503 MIGRATION_PENDING and NEVER fall back to app_settings writes
    let fallbackWrites = 0;
    const missingRpcDb = {
      rpc: async () => ({
        data: null,
        error: { code: "42883", message: "function public.save_admin_plan_limits does not exist" },
      }),
      from() {
        fallbackWrites += 1;
        return this;
      },
    };
    const missingRpcRes = await stage4.savePlanLimits(missingRpcDb, ADMIN_ACTOR, {
      kind: "plan_limits",
      updatedAt: null,
      quotas: [{ id: "users", max: 500 }],
    });
    assert.equal(missingRpcRes.ok, false);
    assert.equal(missingRpcRes.status, 503);
    assert.equal(missingRpcRes.code, "MIGRATION_PENDING");
    assert.equal(fallbackWrites, 0, "must never fall back to non-atomic app_settings writes");
  } finally {
    global.Date = RealDate;
    Date.now = realDateNow;
  }
  console.log("PASS  [5] Atomic savePlanLimits prevents equal-timestamp concurrent overwrites and rolls back on audit failure");

  // [6] PlanLimitInputSchema: duplicate IDs, unknown IDs, and non-integer rejection
  assert.equal(
    stage4.PlanLimitInputSchema.safeParse({
      kind: "plan_limits",
      quotas: [{ id: "users", max: 10 }, { id: "users", max: 20 }],
    }).success,
    false
  );
  assert.equal(
    stage4.PlanLimitInputSchema.safeParse({
      kind: "plan_limits",
      quotas: [{ id: "unknown_metric", max: 10 }],
    }).success,
    false
  );
  assert.equal(
    stage4.PlanLimitInputSchema.safeParse({
      kind: "plan_limits",
      quotas: [{ id: "storage_mb", max: 12.5 }],
    }).success,
    false
  );
  console.log("PASS  [6] PlanLimitInputSchema rejects duplicate IDs, unknown IDs, and floats");

  // [7] previewTurnBackTime + auth guards + 503 audit fail-closed + UI disclosures
  const futureIso = new Date(Date.now() + 3600 * 1000).toISOString();
  assert.equal((await stage4.previewTurnBackTime(raceDb, ADMIN_ACTOR, futureIso)).status, 400);
  const oldIso = new Date(Date.now() - 95 * 86400 * 1000).toISOString();
  assert.equal((await stage4.previewTurnBackTime(raceDb, ADMIN_ACTOR, oldIso)).status, 400);

  const validIso = new Date(Date.now() - 3600 * 1000).toISOString();
  const prevRes = await stage4.previewTurnBackTime(raceDb, ADMIN_ACTOR, validIso);
  assert.equal(prevRes.ok, true);
  assert.deepEqual(Object.keys(prevRes.preview).sort(), [
    "accounts",
    "dryRunOnly",
    "links",
    "recoveryPoint",
    "reports",
  ]);

  const unauthReq = new NextRequest("http://127.0.0.1:3045/api/admin/operations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "turn_back_time_preview", recoveryPoint: validIso }),
  });
  const unauthRes = await ops.handleAdminOperationsPost(unauthReq, {
    getServerSupabase: async () => ({
      auth: { getUser: async () => ({ data: { user: null }, error: null }) },
    }),
    getAdminSupabase: () => raceDb,
  });
  assert.equal(unauthRes.status, 401);

  const nonAdminRes = await ops.handleAdminOperationsPost(unauthReq, {
    getServerSupabase: async () => ({
      auth: {
        getUser: async () => ({ data: { user: { id: "u1", email: "u@example.test" } }, error: null }),
      },
    }),
    getAdminSupabase: () => ({
      from: () => ({
        select: () => ({
          eq: () => ({ maybeSingle: async () => ({ data: { role: "user" }, error: null }) }),
        }),
      }),
    }),
  });
  assert.equal(nonAdminRes.status, 403);

  const failingAuditDb = createMockSupabase({
    auditInsertError: { message: "audit ledger unavailable", code: "42P01" },
  });
  const auditFailRes = await ops.handleAdminOperationsPost(unauthReq, {
    getServerSupabase: async () => ({
      auth: { getUser: async () => ({ data: { user: ADMIN_ACTOR }, error: null }) },
    }),
    getAdminSupabase: () => ({
      ...failingAuditDb,
      from(table) {
        if (table === "user_roles") {
          return {
            select: () => ({
              eq: () => ({ maybeSingle: async () => ({ data: { role: "admin" }, error: null }) }),
            }),
          };
        }
        return failingAuditDb.from(table);
      },
    }),
  });
  assert.equal(auditFailRes.status, 503);

  const uiSource = fs.readFileSync(
    path.join(ROOT, "src/components/admin/stage4-panels.tsx"),
    "utf8"
  );
  assert.ok(
    uiSource.includes(
      "Counts rows created after this timestamp only. Edits, deletions, and cascading child records are not included."
    )
  );
  assert.ok(
    uiSource.includes(
      "Configuration only — these limits are not yet enforced by application services."
    )
  );
  assert.ok(uiSource.includes("in 30 days at this pace:"));
  assert.ok(!uiSource.includes("+15%"), "a flat percentage is not a measurement");
  assert.ok(!uiSource.includes("30d proj:"));
  console.log("PASS  [7] Turn Back Time, auth/503 guards, and UI disclosure contracts verified\n");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
