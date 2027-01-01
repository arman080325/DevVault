/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * DevVault — Admin Console V2 Completion Suite
 *
 * Covers the emails, link metadata, page speed and backups pages, and the daily check:
 *  1. 401 / 403 / no-store on every new admin route
 *  2. Lookup outcomes, and a lookup count that never holds the link or the person
 *  3. The link tracer refuses private addresses at its first step
 *  4. Lookup report totals, reasons and provider rows
 *  5. One email is counted once, also when its kind is unknown
 *  6. A speed figure needs at least five visits
 *  7. Backup checks: record, undo, conflict, malformed list, audit
 *  8. A delayed email is not a failure, and every email is tagged with its kind
 *  9. Daily check: closed without its secret, refuses a wrong one, reports failures
 * 10. Key names only, never values; migration and project map match the repository
 * 11. The console and the audit log show the name and photo from the DevVault profile
 * 12. Progress rings: honest rounding, and no share when there is nothing to measure
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { NextRequest } = require("next/server");
const jitiFactory = require("jiti");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const ts = require("typescript");

const serverOnlyPath = require.resolve("server-only");
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} };

const ROOT = path.resolve(__dirname, "..");
const jiti = jitiFactory(__filename, { alias: { "@": path.join(ROOT, "src") }, jsx: true });
const load = (file) => jiti(path.join(ROOT, file));
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");

const lookups = load("src/lib/admin/lookups.ts");
const emails = load("src/lib/admin/emails.ts");
const speed = load("src/lib/admin/speed.ts");
const backups = load("src/lib/admin/backups.ts");
const probes = load("src/lib/admin/probes.ts");
const stage4 = load("src/lib/admin/stage4.ts");
const { getAdminIdentity } = load("src/lib/admin/identity.ts");
const { listAdminAuditLog } = load("src/lib/admin/queries.ts");
const usage = load("src/lib/metadata/usage-log.ts");
const { MetadataError } = load("src/lib/metadata/index.ts");
const { handleResendWebhook } = load("src/lib/email/webhook.ts");
const projectMap = load("src/lib/admin/project-map.ts");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.test", user_metadata: {} };

/** Answers reads from `tables` and keeps every write. `settings` behaves like app_settings. */
function mockDb({ tables = {}, settings = {}, errors = {}, beforeUpdate, bucketError, rpcError } = {}) {
  const writes = [];
  const rpcs = [];
  return {
    writes,
    rpcs,
    settings,
    rpc: async (name, args) => {
      rpcs.push({ name, args });
      return { data: null, error: rpcError ?? null };
    },
    storage: {
      from: () => ({
        list: async () => ({ data: [], error: null }),
        getPublicUrl: (file) => ({ data: { publicUrl: `https://files.test/${file}` } }),
      }),
      getBucket: async () => ({ data: bucketError ? null : { public: false }, error: bucketError ?? null }),
    },
    from(table) {
      const filters = {};
      let update = null;
      let inserted = null;
      const rows = () => tables[table] ?? [];
      const chain = {
        select: () => chain,
        order: () => chain,
        gte: () => chain,
        gt: () => chain,
        in: () => chain,
        eq: (col, value) => ((filters[col] = value), chain),
        range: async (from, to) =>
          errors[table]
            ? { data: null, error: errors[table] }
            : { data: rows().slice(from, to + 1), error: null },
        maybeSingle: async () => {
          if (table === "user_roles") return { data: { role: "admin" }, error: null };
          if (table === "profiles") return { data: rows().find((r) => r.id === filters.id) ?? null, error: errors[table] ?? null };
          if (table !== "app_settings") return { data: null, error: null };
          if (!update) return { data: settings[filters.key] ?? null, error: null };
          beforeUpdate?.(settings);
          const current = settings[filters.key];
          if (!current || current.updated_at !== filters.updated_at) return { data: null, error: null };
          settings[filters.key] = { ...update };
          return { data: { updated_at: update.updated_at }, error: null };
        },
        single: async () => {
          const { key, ...row } = inserted;
          if (settings[key]) return { data: null, error: { code: "23505" } };
          settings[key] = row;
          return { data: { updated_at: row.updated_at }, error: null };
        },
        insert: (payload) => {
          writes.push({ table, payload });
          inserted = payload;
          return Object.assign(Promise.resolve({ error: errors[table] ?? null }), { select: () => chain });
        },
        update: (payload) => ((update = payload), chain),
        then: (resolve) =>
          Promise.resolve({ count: rows().length, data: rows(), error: errors[table] ?? null }).then(resolve),
      };
      return chain;
    },
  };
}

function guard(user, db, role = "admin") {
  const withRole = {
    ...db,
    from: (table) =>
      table === "user_roles"
        ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { role }, error: null }) }) }) }
        : db.from(table),
  };
  return {
    getServerSupabase: async () => ({ auth: { getUser: async () => ({ data: { user }, error: null }) } }),
    getAdminSupabase: () => withRole,
  };
}

const request = (url, init) => new NextRequest(`http://127.0.0.1:3000${url}`, init);
const post = (url, body) =>
  request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const times = (count, row) => Array.from({ length: count }, () => ({ ...row }));

async function run() {
  console.log("\nDevVault Admin Console V2 — Completion Suite\n");

  // [1] Authorization
  const routes = [
    ["emails", () => request("/api/admin/emails"), emails.handleAdminEmails],
    ["metadata", () => request("/api/admin/metadata"), lookups.handleAdminLookups],
    ["trace", () => post("/api/admin/metadata", { url: "http://127.0.0.1/" }), lookups.handleAdminLookupTrace],
    ["speed", () => request("/api/admin/speed"), speed.handleAdminSpeed],
    ["backups", () => request("/api/admin/backups"), backups.handleAdminBackups],
  ];
  for (const [name, req, handler] of routes) {
    for (const [status, deps] of [
      [401, guard(null, mockDb())],
      [403, guard(ADMIN, mockDb(), "user")],
      [200, guard(ADMIN, mockDb())],
    ]) {
      const res = await handler(req(), deps);
      assert.equal(res.status, status, `${name} answers ${status}`);
      assert.equal(res.headers.get("cache-control"), "no-store", `${name} is never cached`);
    }
  }
  console.log("PASS  [1] every new admin route answers 401, 403 and 200, always no-store");

  // [2] Lookup outcomes
  const failed = (code) => usage.failedLookup(new MetadataError("x", code));
  assert.equal(usage.lookupOutcome({ extractionStatus: "success" }), "found");
  assert.equal(usage.lookupOutcome({ extractionStatus: "partial" }), "found");
  assert.equal(usage.lookupOutcome({ extractionStatus: "failed" }), "empty");
  assert.equal(failed("CANCELLED"), null, "a closed dialog is not a failed lookup");
  assert.deepEqual(failed("SSRF_DETECTED"), { outcome: "refused", errorCode: "SSRF_DETECTED" });
  assert.deepEqual(failed("TIMEOUT"), { outcome: "failed", errorCode: "TIMEOUT" });
  assert.deepEqual(usage.failedLookup(new Error("x")), { outcome: "failed", errorCode: "INTERNAL_ERROR" });
  assert.equal(usage.lookupProvider("https://github.com/vercel/next.js"), "github");
  assert.equal(usage.lookupProvider("https://example.com/a"), "website");
  assert.equal(usage.lookupProvider("not a link"), null);
  assert.equal(usage.shouldCountRateLimit("p1", 1_000), true);
  assert.equal(usage.shouldCountRateLimit("p1", 30_000), false, "a retrying client counts once a minute");
  assert.equal(usage.shouldCountRateLimit("p1", 62_000), true);
  console.log("PASS  [2] lookup outcomes are told apart");

  // [3] Tracer
  for (const url of ["http://127.0.0.1/", "http://169.254.169.254/latest/meta-data", "http://10.0.0.1/", "ftp://example.com"]) {
    const trace = await lookups.traceLookup(url);
    assert.deepEqual(trace.steps.map((s) => `${s.id}:${s.state}`), ["check:failed"], url);
    assert.equal(trace.result, null);
    assert.ok(trace.error.code);
  }
  const traceDb = mockDb();
  const badTrace = await lookups.handleAdminLookupTrace(post("/api/admin/metadata", { url: "", extra: 1 }), guard(ADMIN, traceDb));
  assert.equal(badTrace.status, 400);
  assert.equal(traceDb.writes.length, 0, "following a link writes nothing");
  console.log("PASS  [3] the tracer stops private addresses at the first step and writes nothing");

  // [4] Lookup report
  const row = { provider: "website", outcome: "found", error_code: null, duration_ms: 100, from_cache: false };
  const lookupDb = mockDb({
    tables: {
      metadata_events: [
        ...times(6, row),
        { ...row, from_cache: true, duration_ms: 0 },
        { ...row, outcome: "empty" },
        { ...row, outcome: "failed", error_code: "TIMEOUT", duration_ms: 5000 },
        { ...row, provider: null, outcome: "refused", error_code: "SSRF_DETECTED" },
        { ...row, provider: null, outcome: "limited" },
      ],
    },
  });
  const report = await (await lookups.handleAdminLookups(request("/api/admin/metadata"), guard(ADMIN, lookupDb))).json();
  assert.deepEqual(
    [report.status, report.finished, report.found, report.fromCache, report.refused, report.limited],
    ["ready", 9, 7, 1, 1, 1]
  );
  const site = report.providers.find((p) => p.id === "website");
  assert.deepEqual([site.lookups, site.found, site.slowest5Ms, site.key], [9, 7, 5000, "not_needed"]);
  assert.deepEqual(report.reasons.map((r) => r.code).sort(), ["EMPTY", "SSRF_DETECTED", "TIMEOUT"]);
  assert.equal(report.reasons.find((r) => r.code === "SSRF_DETECTED").refused, true);
  for (const [error, status] of [
    [{ code: "42P01", message: 'relation "metadata_events" does not exist' }, "migration_pending"],
    [{ code: "57014", message: "timeout" }, "error"],
  ]) {
    const res = await lookups.handleAdminLookups(
      request("/api/admin/metadata"),
      guard(ADMIN, mockDb({ errors: { metadata_events: error } }))
    );
    assert.equal((await res.json()).status, status, "a missing table is not shown as zero lookups");
  }
  console.log("PASS  [4] lookup totals and reasons add up, and a missing table is said so");

  // [5] Emails
  const event = (message_id, workflow, name) => ({ message_id, workflow, event: name });
  const emailDb = mockDb({
    tables: {
      email_events: [
        event("a", "beta_invitation", "accepted"),
        event("a", "resend_webhook", "delivered"),
        event("b", "beta_invitation", "bounced"),
        event("c", "resend_webhook", "delivered"),
        event("d", "a_kind_added_later", "delivered"),
        event("d", "a_kind_added_later", "complained"),
      ],
    },
  });
  const mail = await (await emails.handleAdminEmails(request("/api/admin/emails"), guard(ADMIN, emailDb))).json();
  const kind = (id) => mail.kinds.find((k) => k.id === id);
  assert.deepEqual([kind("beta_invitation").sent, kind("beta_invitation").delivered, kind("beta_invitation").returned], [2, 1, 1]);
  assert.deepEqual([kind("resend_webhook").sent, kind("resend_webhook").spam], [2, 1]);
  assert.equal(mail.kinds.reduce((sum, k) => sum + k.sent, 0), 4, "four emails, however many events");
  assert.ok(kind("beta_invitation").preview.html.includes("<"), "previews come from the real templates");
  console.log("PASS  [5] one email is counted once, also when its kind is unknown");

  // [6] Speed
  const vital = (route, value) => ({ route, device: "phone", metric: "LCP", value });
  const speedDb = mockDb({ tables: { page_vitals: [...times(4, vital("/settings", 9000)), ...times(5, vital("/", 2000))] } });
  const pace = await (await speed.handleAdminSpeed(request("/api/admin/speed"), guard(ADMIN, speedDb))).json();
  assert.equal(pace.screens.find((s) => s.route === "/settings").metrics.LCP, null);
  assert.equal(pace.screens.find((s) => s.route === "/").metrics.LCP, 2000);
  console.log("PASS  [6] a screen with fewer than five visits shows no speed");

  // [7] Backup checks
  const check = { kind: "backup_check", status: "verified", restoreReady: true, label: "Weekly check" };
  const backupDb = mockDb();
  const audits = () => backupDb.writes.filter((w) => w.table === "admin_audit_log").length;
  const list = () => backupDb.settings.admin_backup_records.value.records;
  const first = await stage4.recordBackupCheck(backupDb, ADMIN, check);
  const second = await stage4.recordBackupCheck(backupDb, ADMIN, { ...check, status: "failed" });
  assert.ok(first.ok && second.ok);
  assert.deepEqual(list().map((r) => [r.status, r.restoreReady]), [["failed", false], ["verified", true]]);
  assert.equal((await stage4.removeBackupCheck(backupDb, ADMIN, second.id)).ok, true);
  assert.deepEqual(list().map((r) => r.id), [first.id]);
  assert.equal(audits(), 3, "each change writes one audit row");
  assert.equal((await stage4.removeBackupCheck(backupDb, ADMIN, second.id)).status, 404);
  const racing = mockDb({
    settings: { admin_backup_records: { value: { records: [] }, updated_at: "t1" } },
    beforeUpdate: (settings) => (settings.admin_backup_records.updated_at = "t2"),
  });
  assert.equal((await stage4.recordBackupCheck(racing, ADMIN, check)).status, 409);
  const malformed = mockDb({ settings: { admin_backup_records: { value: { records: "x" }, updated_at: "t1" } } });
  assert.equal((await stage4.recordBackupCheck(malformed, ADMIN, check)).code, "MALFORMED_RECORDS");
  assert.equal(malformed.settings.admin_backup_records.value.records, "x", "an unreadable list is never overwritten");
  assert.equal([racing, malformed].flatMap((db) => db.writes).length, 0, "a refused change leaves no audit row");
  console.log("PASS  [7] backup checks are saved, undone, audited and safe against conflicts");

  // [8] Email events and tags
  const deliver = async (type) => {
    const db = mockDb();
    const res = await handleResendWebhook(
      request("/api/webhooks/resend", {
        method: "POST",
        headers: { "svix-id": `m-${type}`, "svix-timestamp": "1", "svix-signature": "v1,x" },
        body: "{}",
      }),
      {
        webhookSecret: "test",
        emailHashSecret: "test",
        verifier: () => ({ type, data: { email_id: "e1", to: ["person@example.test"], tags: { workflow: "beta_invitation" } } }),
        getAdminSupabase: () => db,
      }
    );
    assert.equal(res.status, 200, type);
    assert.ok(!JSON.stringify(db.writes).includes("person@example.test"), "no address is stored");
    return db.writes.filter((w) => w.table === "email_events").map((w) => w.payload.event);
  };
  assert.deepEqual(await deliver("email.delivery_delayed"), []);
  assert.deepEqual(await deliver("email.bounced"), ["bounced"]);
  assert.match(read("src/lib/email/resend-service.ts"), /tags: \[\{ name: "workflow", value: request\.category \}\]/);
  console.log("PASS  [8] a delayed email is not a failure, and emails carry their kind");

  // [9] Daily check
  const beat = (auth, deps) =>
    probes.handleHeartbeat(request("/api/ops/heartbeat", auth ? { headers: { authorization: auth } } : {}), deps);
  const never = () => assert.fail("the database must not be reached");
  assert.equal((await beat("Bearer x", { cronSecret: "", getAdminSupabase: never })).status, 503);
  assert.equal((await beat(null, { cronSecret: "right", getAdminSupabase: never })).status, 401);
  assert.equal((await beat("Bearer wrong", { cronSecret: "right", getAdminSupabase: never })).status, 401);
  const healthy = mockDb();
  const good = await beat("Bearer right", { cronSecret: "right", getAdminSupabase: () => healthy });
  assert.equal(good.status, 200);
  assert.equal(good.headers.get("cache-control"), "no-store");
  assert.deepEqual(healthy.rpcs, [{ name: "prune_admin_telemetry", args: { p_keep_days: 90 } }]);
  assert.deepEqual(healthy.writes[0].payload.map((r) => [r.service, r.ok]), [["database", true], ["storage", true]]);
  for (const broken of [{ bucketError: { message: "x" } }, { rpcError: { message: "x" } }]) {
    const res = await beat("Bearer right", { cronSecret: "right", getAdminSupabase: () => mockDb(broken) });
    assert.equal(res.status, 503, "a failed check shows up as failed");
  }
  const crons = JSON.parse(read("vercel.json")).crons;
  assert.deepEqual(crons.map((c) => c.path), ["/api/ops/heartbeat"]);
  console.log("PASS  [9] the daily check is closed without its secret and reports failures");

  // [10] Keys, migration and project map
  process.env.CRON_SECRET = "value-that-must-not-leak";
  const kept = await (await backups.handleAdminBackups(request("/api/admin/backups"), guard(ADMIN, mockDb()))).text();
  delete process.env.CRON_SECRET;
  assert.ok(!kept.includes("value-that-must-not-leak"));
  assert.equal(JSON.parse(kept).keys.find((k) => k.name === "CRON_SECRET").status, "set");

  const migration = read("supabase/migrations/20261231000000_create_metadata_events.sql");
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/i);
  const columns = migration.slice(migration.search(/CREATE TABLE/i), migration.indexOf(");"));
  assert.doesNotMatch(columns, /^\s*(url|link|title|user_id|host|domain)\s/im, "a lookup never stores its link or person");

  const workflow = fs
    .readdirSync(path.join(ROOT, ".github/workflows"))
    .map((file) => read(`.github/workflows/${file}`))
    .join("\n");
  const inCi = [...workflow.matchAll(/scripts\/verify-([\w-]+)\.js/g)].map((m) => m[1]);
  assert.deepEqual([...projectMap.CI_CHECKS_LIST].sort(), [...new Set(inCi)].sort(), "the project map lists the checks CI runs");
  assert.equal(projectMap.REPO_FACTS.ciScripts, projectMap.CI_CHECKS_LIST.length);
  console.log("PASS  [10] only key names leave the server, and the project map matches CI");

  // [11] One name and photo for an account
  const google = { ...ADMIN, user_metadata: { full_name: "Google Name", avatar_url: "https://google.test/a.png" } };
  const profile = (row) => mockDb({ tables: { profiles: [{ id: ADMIN.id, full_name: null, avatar_url: null, avatar_path: null, ...row }] } });
  assert.deepEqual(await getAdminIdentity(profile({ full_name: "Vault Name", avatar_url: "https://files.test/me.webp" }), google), {
    name: "Vault Name",
    photo: "https://files.test/me.webp",
  });
  assert.equal((await getAdminIdentity(profile({ full_name: "admin" }), google)).name, "Google Name", "the start of the email is not a name");
  assert.equal((await getAdminIdentity(profile({ avatar_path: "a/b.webp" }), ADMIN)).photo, "https://files.test/a/b.webp");
  assert.deepEqual(await getAdminIdentity(mockDb(), ADMIN), { name: "admin", photo: null });
  const broken = { from: () => { throw new Error("down"); } };
  assert.equal((await getAdminIdentity(broken, google)).name, "Google Name", "the console still opens without the profile");

  const entry = { id: 1, actor_id: ADMIN.id, actor_name: "Google Name", area: "users", action: "Looked", target_id: null };
  const gone = { ...entry, id: 2, actor_id: null, actor_name: "Old Admin" };
  const log = (q) => listAdminAuditLog(mockDb({ tables: { admin_audit_log: [entry, gone], profiles: [{ id: ADMIN.id, full_name: "Vault Name" }] } }), { q });
  assert.deepEqual((await log()).entries.map((e) => e.actor_name), ["Vault Name", "Old Admin"]);
  assert.equal((await log("vault")).entries.length, 1);
  console.log("PASS  [11] the console and the audit log show the DevVault name and photo");

  // [12] Progress rings
  const { outputText } = ts.transpileModule(read("src/components/admin/progress-ring.tsx"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true },
  });
  const ringModule = { exports: {} };
  const ringParts = {
    "motion/react": { useInView: () => true },
    "@/components/admin/admin-effects": { CountUp: ({ value, suffix }) => `${value}${suffix}` },
    "@/components/admin/admin-motion-context": { useAdminMotion: () => ({ shouldPause: false }) },
  };
  new Function("require", "module", "exports", outputText)((id) => ringParts[id] ?? require(id), ringModule, ringModule.exports);
  const { ProgressRing, wholePercent } = ringModule.exports;
  assert.deepEqual(
    [[0, 0], [0, 5], [5, 5], [7, 5], [999, 1000], [1, 1000], [1, 3]].map(([value, max]) => wholePercent(value, max)),
    [null, 0, 100, 100, 99, 1, 33],
    "100% and 0% only when it is exactly that"
  );
  const ring = (props) => renderToStaticMarkup(React.createElement(ProgressRing, { label: "Delivered", ...props }));
  assert.match(ring({ value: 1, max: 3 }), /role="img" aria-label="Delivered: 33% \(1 of 3\)"/);
  assert.match(ring({ value: 0, max: 0 }), /aria-label="Delivered: none yet"[\s\S]*<b>–<\/b>/);
  console.log("PASS  [12] progress rings round honestly and say when there is nothing to measure");

  console.log("\nAll 12 completion checks passed.\n");
}

run().catch((err) => {
  console.error("\nFAIL ", err);
  process.exit(1);
});
