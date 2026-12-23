/**
 * DevVault — Phase 4.2 Admin Console Verification Suite (Offline)
 *
 * Tests:
 *   1. Independent requireAdmin() enforcement (401 unauth, 403 non-admin, 200 admin)
 *   2. Cache-Control: no-store headers on admin endpoints
 *   3. Feedback optimistic concurrency (409 STALE_RECORD), self-duplicate (400),
 *      triage/resolution timestamps, and short-lived signed URL generation (120s)
 *   4. Beta tester invite (emailSent: false), revoke, and restore behavior
 *   5. Admin access self-revoke & last-admin protection (409)
 *   6. Privacy guarantee: zero vault titles/URLs/notes in admin queries
 *   7. CSV formula injection neutralization (CWE-1236)
 *   8. Static migration, layout, and service worker security checks
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { NextRequest } = require("next/server");

const ROOT_DIR = process.cwd();
const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const BOLD = "\x1b[1m";
const CYAN = "\x1b[36m";
const RESET = "\x1b[0m";

let passCount = 0;
let failCount = 0;

function it(desc, fn) {
  try {
    fn();
    console.log(`  ${GREEN}✓${RESET} ${desc}`);
    passCount++;
  } catch (err) {
    console.error(`  ${RED}✗${RESET} ${desc}`);
    console.error(`    ${RED}${err && err.message ? err.message : String(err)}${RESET}`);
    failCount++;
  }
}

async function itAsync(desc, fn) {
  try {
    await fn();
    console.log(`  ${GREEN}✓${RESET} ${desc}`);
    passCount++;
  } catch (err) {
    console.error(`  ${RED}✗${RESET} ${desc}`);
    console.error(`    ${RED}${err && err.message ? err.message : String(err)}${RESET}`);
    failCount++;
  }
}

const jiti = require("jiti")(ROOT_DIR, {
  alias: {
    "@": path.join(ROOT_DIR, "src"),
    "server-only": path.join(ROOT_DIR, "node_modules/server-only/empty.js"),
  },
  interopDefault: true,
  requireCache: true,
});

const {
  handleAdminAccessUpdate,
  handleAdminAuditList,
  handleAdminExport,
  handleAdminFeedbackDetail,
  handleAdminFeedbackList,
  handleAdminFeedbackUpdate,
  handleAdminInsights,
  handleAdminOverview,
  handleAdminSearch,
  handleAdminTesterCreate,
  handleAdminTestersList,
  handleAdminTesterUpdate,
  handleAdminUsersList,
} = jiti("@/lib/admin/service");
const { csvEscapeCell, toSafeCsv } = jiti("@/lib/admin/validation");
const { handleAdminHealth, handleAdminOperationsGet, handleAdminOperationsPost } = jiti("@/lib/admin/operations");

function makeUser(id, email = "admin@example.com") {
  return {
    id,
    email,
    user_metadata: { full_name: "Test Admin" },
    email_confirmed_at: "2026-12-01T00:00:00Z",
  };
}

function createMockAdminEnv({
  user = null,
  adminIds = [],
  profiles = [],
  resources = [],
  collections = [],
  testers = [],
  feedback = [],
  attachments = [],
  auditLog = [],
} = {}) {
  const signedCalls = [];
  const serverClient = {
    auth: {
      async getUser() {
        return { data: { user }, error: null };
      },
    },
  };

  function makeBuilder(table) {
    const state = { filters: {}, mode: "select", patch: null, head: false, count: null, op: null };
    const b = {
      select(_cols, opts) {
        if (opts && opts.head) state.head = true;
        if (opts && opts.count) state.count = opts.count;
        return b;
      },
      order() { return b; },
      limit() { return b; },
      eq(col, val) { state.filters[col] = { op: "eq", val }; return b; },
      neq(col, val) { state.filters[`neq_${col}`] = { op: "neq", col, val }; return b; },
      in(col, vals) { state.filters[col] = { op: "in", val: vals }; return b; },
      insert(row) { state.op = "insert"; state.patch = row; return b; },
      upsert(row) { state.op = "upsert"; state.patch = row; return b; },
      update(patch) { state.op = "update"; state.patch = patch; return b; },
      delete() { state.op = "delete"; return b; },
      async maybeSingle() {
        const res = await exec();
        return { data: res.data ? (Array.isArray(res.data) ? res.data[0] || null : res.data) : null, error: res.error };
      },
      async single() {
        const res = await exec();
        const row = Array.isArray(res.data) ? res.data[0] : res.data;
        return { data: row || null, error: res.error };
      },
      then(resolve, reject) {
        return exec().then(resolve, reject);
      },
    };

    async function exec() {
      const match = (row) =>
        Object.entries(state.filters).every(([k, f]) => {
          if (f.op === "eq") return row[k] === f.val;
          if (f.op === "neq") return row[f.col] !== f.val;
          return f.val.includes(row[k]);
        });

      if (table === "user_roles") {
        if (state.op === "upsert") {
          if (!adminIds.includes(state.patch.user_id)) adminIds.push(state.patch.user_id);
          return { data: [state.patch], error: null };
        }
        if (state.op === "delete") {
          const target = state.filters.user_id?.val;
          const idx = adminIds.indexOf(target);
          if (idx >= 0) adminIds.splice(idx, 1);
          return { data: [], error: null };
        }
        const rows = adminIds.map((id) => ({ user_id: id, role: "admin", created_at: "2026-12-01T00:00:00Z" })).filter(match);
        return state.head ? { data: null, count: rows.length, error: null } : { data: rows, error: null };
      }

      if (table === "admin_audit_log") {
        if (state.op === "insert") {
          const row = { id: auditLog.length + 1, ...state.patch, created_at: new Date().toISOString() };
          auditLog.push(row);
          return { data: [row], error: null };
        }
        return { data: auditLog.filter(match), error: null };
      }

      if (table === "profiles") {
        return { data: profiles.filter(match), error: null };
      }
      if (table === "resources") {
        const rows = resources.filter(match);
        return state.head ? { data: null, count: rows.length, error: null } : { data: rows, error: null };
      }
      if (table === "collections") {
        const rows = collections.filter(match);
        return state.head ? { data: null, count: rows.length, error: null } : { data: rows, error: null };
      }
      if (table === "beta_testers") {
        if (state.op === "insert") {
          if (testers.some((t) => t.normalized_email === state.patch.email.toLowerCase())) {
            return { data: null, error: { code: "23505", message: "duplicate" } };
          }
          const row = {
            id: `00000000-0000-4000-8000-0000000000${String(testers.length + 10)}`,
            email: state.patch.email,
            normalized_email: state.patch.email.toLowerCase(),
            user_id: null,
            status: state.patch.status || "invited",
            cohort: state.patch.cohort || null,
            notes: state.patch.notes || null,
            invited_at: new Date().toISOString(),
            activated_at: null,
            revoked_at: null,
          };
          testers.push(row);
          return { data: [row], error: null };
        }
        if (state.op === "update") {
          const rows = testers.filter(match);
          rows.forEach((r) => Object.assign(r, state.patch));
          return { data: rows, error: null };
        }
        return { data: testers.filter(match), error: null };
      }
      if (table === "beta_feedback") {
        if (state.op === "update") {
          const rows = feedback.filter(match);
          rows.forEach((r) => Object.assign(r, state.patch));
          return { data: rows, error: null };
        }
        return { data: feedback.filter(match), error: null };
      }
      if (table === "beta_feedback_attachments") {
        return { data: attachments.filter(match), error: null };
      }
      if (table === "beta_feedback_replies") {
        return { data: [], error: null };
      }
      return { data: [], error: null };
    }

    return b;
  }

  const adminClient = {
    from: makeBuilder,
    storage: {
      from(bucket) {
        assert.strictEqual(bucket, "feedback-attachments");
        return {
          async createSignedUrl(storagePath, expiresIn) {
            signedCalls.push({ storagePath, expiresIn });
            return { data: { signedUrl: `https://signed.local/${expiresIn}/${storagePath}` }, error: null };
          },
        };
      },
    },
  };

  return {
    deps: {
      getServerSupabase: async () => serverClient,
      getAdminSupabase: () => adminClient,
    },
    signedCalls,
    auditLog,
    testers,
    feedback,
    adminIds,
  };
}

async function main() {
  console.log(`\n${BOLD}${CYAN}DevVault Phase 4.2 Admin Console Verification Suite${RESET}\n`);

  const adminId = "11111111-1111-4111-8111-111111111111";
  const otherAdminId = "22222222-2222-4222-8222-222222222222";
  const memberId = "33333333-3333-4333-8333-333333333333";
  const fbId = "44444444-4444-4444-8444-444444444444";

  console.log(`${BOLD}[1] Independent Authorization & no-store Headers${RESET}`);
  await itAsync("unauthenticated callers receive 401 with Cache-Control: no-store", async () => {
    const { deps } = createMockAdminEnv({ user: null });
    const req = new NextRequest("https://devvault.local/api/admin/overview");
    const checks = [
      await handleAdminOverview(req, deps),
      await handleAdminInsights(req, deps),
      await handleAdminFeedbackList(req, deps),
      await handleAdminTestersList(req, deps),
      await handleAdminUsersList(req, deps),
      await handleAdminAuditList(req, deps),
      await handleAdminSearch(new NextRequest("https://devvault.local/api/admin/search?q=test"), deps),
      await handleAdminExport(new NextRequest("https://devvault.local/api/admin/export?entity=feedback"), deps),
    ];
    for (const res of checks) {
      assert.strictEqual(res.status, 401);
      assert.strictEqual(res.headers.get("cache-control"), "no-store");
    }
  });

  await itAsync("non-admin authenticated users receive 403", async () => {
    const { deps } = createMockAdminEnv({ user: makeUser(memberId, "member@example.com"), adminIds: [adminId] });
    const req = new NextRequest("https://devvault.local/api/admin/overview");
    assert.strictEqual((await handleAdminOverview(req, deps)).status, 403);
    assert.strictEqual((await handleAdminFeedbackDetail(req, fbId, deps)).status, 403);
    assert.strictEqual(
      (await handleAdminAccessUpdate(new NextRequest("https://devvault.local/api/admin/access", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ userId: memberId, action: "grant" }),
      }), deps)).status,
      403
    );
  });

  console.log(`\n${BOLD}[2] Feedback Triage, Signed URLs & Optimistic Concurrency${RESET}`);
  await itAsync("issues 120s signed URLs, rejects stale updated_at with 409, and logs audit rows", async () => {
    const env = createMockAdminEnv({
      user: makeUser(adminId),
      adminIds: [adminId],
      profiles: [{ id: memberId, full_name: "Beta One", email: "beta1@example.com", created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" }],
      feedback: [{
        id: fbId,
        user_id: memberId,
        category: "bug",
        severity: "high",
        title: "Test report",
        description: "Synthetic description for triage.",
        status: "new",
        admin_notes: null,
        triaged_by: null,
        triaged_at: null,
        resolved_at: null,
        created_at: "2026-12-10T00:00:00Z",
        updated_at: "2026-12-10T00:00:00Z",
      }],
      attachments: [{
        id: "55555555-5555-4555-8555-555555555555",
        feedback_id: fbId,
        storage_path: `${memberId}/${fbId}/shot.png`,
        file_name: "shot.png",
        mime_type: "image/png",
        size_bytes: 1024,
        created_at: "2026-12-10T00:00:00Z",
      }],
    });

    const detailRes = await handleAdminFeedbackDetail(
      new NextRequest(`https://devvault.local/api/admin/feedback/${fbId}`),
      fbId,
      env.deps
    );
    assert.strictEqual(detailRes.status, 200);
    const detailJson = await detailRes.json();
    assert.strictEqual(env.signedCalls[0].expiresIn, 120);
    assert.ok(detailJson.attachments[0].signed_url.includes("/120/"));

    const staleRes = await handleAdminFeedbackUpdate(
      new NextRequest(`https://devvault.local/api/admin/feedback/${fbId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ updatedAt: "2026-01-01T00:00:00Z", status: "triaged" }),
      }),
      fbId,
      env.deps
    );
    assert.strictEqual(staleRes.status, 409);

    const selfDupRes = await handleAdminFeedbackUpdate(
      new NextRequest(`https://devvault.local/api/admin/feedback/${fbId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ updatedAt: "2026-12-10T00:00:00Z", duplicateOf: fbId }),
      }),
      fbId,
      env.deps
    );
    assert.strictEqual(selfDupRes.status, 400);

    const okRes = await handleAdminFeedbackUpdate(
      new NextRequest(`https://devvault.local/api/admin/feedback/${fbId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ updatedAt: "2026-12-10T00:00:00Z", status: "resolved", adminNotes: "Fixed." }),
      }),
      fbId,
      env.deps
    );
    assert.strictEqual(okRes.status, 200);
    const updated = (await okRes.json()).feedback;
    assert.strictEqual(updated.status, "resolved");
    assert.ok(updated.triaged_at);
    assert.ok(updated.resolved_at);
    assert.strictEqual(env.auditLog.length, 1);
  });

  console.log(`\n${BOLD}[3] Beta Tester Lifecycle & Admin Access Protections${RESET}`);
  await itAsync("records tester invite (emailSent=false), rejects duplicate (409), revokes, and restores", async () => {
    const env = createMockAdminEnv({ user: makeUser(adminId), adminIds: [adminId] });
    const createRes = await handleAdminTesterCreate(
      new NextRequest("https://devvault.local/api/admin/testers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "new@example.com", cohort: "wave-1" }),
      }),
      env.deps
    );
    assert.strictEqual(createRes.status, 201);
    const created = await createRes.json();
    assert.strictEqual(created.emailSent, false);

    const dupRes = await handleAdminTesterCreate(
      new NextRequest("https://devvault.local/api/admin/testers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "new@example.com" }),
      }),
      env.deps
    );
    assert.strictEqual(dupRes.status, 409);

    const testerId = created.tester.id;
    const revRes = await handleAdminTesterUpdate(
      new NextRequest(`https://devvault.local/api/admin/testers/${testerId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "revoke" }),
      }),
      testerId,
      env.deps
    );
    assert.strictEqual((await revRes.json()).tester.status, "revoked");

    const restRes = await handleAdminTesterUpdate(
      new NextRequest(`https://devvault.local/api/admin/testers/${testerId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "restore" }),
      }),
      testerId,
      env.deps
    );
    assert.strictEqual((await restRes.json()).tester.status, "invited");
  });

  await itAsync("blocks self-revoke and removing the last admin", async () => {
    const solo = createMockAdminEnv({ user: makeUser(adminId), adminIds: [adminId] });
    const selfRes = await handleAdminAccessUpdate(
      new NextRequest("https://devvault.local/api/admin/access", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ userId: adminId, action: "revoke" }),
      }),
      solo.deps
    );
    assert.strictEqual(selfRes.status, 409);

    // Removing another admin succeeds only when another admin remains
    const pair = createMockAdminEnv({ user: makeUser(adminId), adminIds: [adminId, otherAdminId] });
    const revokeOtherRes = await handleAdminAccessUpdate(
      new NextRequest("https://devvault.local/api/admin/access", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ userId: otherAdminId, action: "revoke" }),
      }),
      pair.deps
    );
    assert.strictEqual(revokeOtherRes.status, 200);
    assert.deepStrictEqual(pair.adminIds, [adminId]);
  });

  console.log(`\n${BOLD}[4] Privacy & CSV Formula Neutralization${RESET}`);
  await itAsync("never exposes vault titles, URLs, or personal notes in admin overview/insights/users", async () => {
    const env = createMockAdminEnv({
      user: makeUser(adminId),
      adminIds: [adminId],
      profiles: [{ id: memberId, full_name: "Alice", email: "alice@example.com", created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" }],
      resources: [{
        user_id: memberId,
        platform: "GitHub",
        category: "Backend",
        status: "To explore",
        created_at: "2026-12-15T00:00:00Z",
        title: "SECRET_VAULT_TITLE",
        original_url: "https://secret.example.com/private",
        personal_notes: "SECRET_PRIVATE_NOTE",
      }],
    });
    const ov = await (await handleAdminOverview(new NextRequest("https://devvault.local/api/admin/overview?range=30"), env.deps)).text();
    const ins = await (await handleAdminInsights(new NextRequest("https://devvault.local/api/admin/insights?range=30"), env.deps)).text();
    const us = await (await handleAdminUsersList(new NextRequest("https://devvault.local/api/admin/users"), env.deps)).text();
    for (const payload of [ov, ins, us]) {
      assert.ok(!payload.includes("SECRET_VAULT_TITLE"));
      assert.ok(!payload.includes("secret.example.com"));
      assert.ok(!payload.includes("SECRET_PRIVATE_NOTE"));
    }
  });

  it("neutralizes spreadsheet formula injection in CSV exports", () => {
    assert.strictEqual(csvEscapeCell("=SUM(A1:A2)"), `"'=SUM(A1:A2)"`);
    assert.strictEqual(csvEscapeCell("+cmd"), `"'+cmd"`);
    assert.strictEqual(csvEscapeCell("@HYPERLINK"), `"'@HYPERLINK"`);
    const csv = toSafeCsv(["col"], [["-1+1"], [`say "hi"`]]);
    assert.ok(csv.includes(`"'-1+1"`));
    assert.ok(csv.includes(`"say ""hi"""`));
  });

  console.log(`\n${BOLD}[5] Static Migration, Layout & Service Worker Security Checks${RESET}`);
  it("admin migration revokes UPDATE/DELETE/TRUNCATE from service_role on admin_audit_log", () => {
    const sql = fs.readFileSync(
      path.join(ROOT_DIR, "supabase/migrations/20261223000000_create_admin_console_foundation.sql"),
      "utf8"
    );
    assert.ok(sql.includes("REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.admin_audit_log FROM service_role;"));
    assert.ok(sql.includes("ALTER TABLE public.admin_audit_log ENABLE ROW LEVEL SECURITY;"));
    assert.ok(sql.includes("REVOKE ALL ON TABLE public.beta_feedback_replies FROM authenticated;"));
  });

  it("admin layout checks requireAdmin(null) with noindex and sw.js excludes /admin", () => {
    const layout = fs.readFileSync(path.join(ROOT_DIR, "src/app/admin/layout.tsx"), "utf8");
    assert.ok(layout.includes("requireAdmin(null)"));
    assert.ok(layout.includes("index: false"));
    const sw = fs.readFileSync(path.join(ROOT_DIR, "public/sw.js"), "utf8");
    assert.ok(sw.includes('url.pathname.startsWith("/admin")'));
    assert.ok(sw.includes('url.pathname.startsWith("/api/admin/")'));
  });

  console.log(`\n${BOLD}[6] Phase 4.6 Hardening: Motion Context, Triage & Operations${RESET}`);
  it("shares AdminMotionProvider across shell and all motion charts", () => {
    const ctxSrc = fs.readFileSync(path.join(ROOT_DIR, "src/components/admin/admin-motion-context.tsx"), "utf8");
    assert.ok(ctxSrc.includes("export function AdminMotionProvider"));
    assert.ok(ctxSrc.includes("useReducedMotion"));
    const shellSrc = fs.readFileSync(path.join(ROOT_DIR, "src/components/admin/admin-shell.tsx"), "utf8");
    assert.ok(shellSrc.includes("<AdminMotionProvider>"));
    assert.ok(shellSrc.includes('data-still={shouldPause ? "true" : "false"}'));
    const chartsSrc = fs.readFileSync(path.join(ROOT_DIR, "src/components/admin/admin-charts.tsx"), "utf8");
    assert.ok(chartsSrc.includes("useAdminMotion"));
  });

  await itAsync("rejects non-admin feedback assignee and circular duplicate links", async () => {
    const fb2 = "66666666-6666-4666-8666-666666666666";
    const env = createMockAdminEnv({
      user: makeUser(adminId),
      adminIds: [adminId],
      feedback: [
        { id: fbId, user_id: memberId, category: "bug", severity: "low", title: "A", description: "Desc A 12345", status: "new", duplicate_of: null, updated_at: "2026-12-10T00:00:00Z" },
        { id: fb2, user_id: memberId, category: "bug", severity: "low", title: "B", description: "Desc B 12345", status: "new", duplicate_of: fbId, updated_at: "2026-12-10T00:00:00Z" },
      ],
    });
    const badAssignee = await handleAdminFeedbackUpdate(
      new NextRequest(`https://devvault.local/api/admin/feedback/${fbId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ updatedAt: "2026-12-10T00:00:00Z", assigneeId: memberId }),
      }),
      fbId,
      env.deps
    );
    assert.strictEqual(badAssignee.status, 400);

    const circular = await handleAdminFeedbackUpdate(
      new NextRequest(`https://devvault.local/api/admin/feedback/${fbId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ updatedAt: "2026-12-10T00:00:00Z", duplicateOf: fb2 }),
      }),
      fbId,
      env.deps
    );
    assert.strictEqual(circular.status, 400);
  });

  await itAsync("health and operations APIs require admin and never expose env secret values", async () => {
    const unauth = createMockAdminEnv({ user: null });
    assert.strictEqual((await handleAdminHealth(new NextRequest("https://devvault.local/api/admin/health"), unauth.deps)).status, 401);
    assert.strictEqual((await handleAdminOperationsGet(new NextRequest("https://devvault.local/api/admin/operations"), unauth.deps)).status, 401);
    assert.strictEqual((await handleAdminOperationsPost(new NextRequest("https://devvault.local/api/admin/operations", { method: "POST", body: "{}" }), unauth.deps)).status, 401);

    const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.SUPABASE_SERVICE_ROLE_KEY = "SUPER_SECRET_DO_NOT_LEAK_12345";
    try {
      const adm = createMockAdminEnv({ user: makeUser(adminId), adminIds: [adminId] });
      const res = await handleAdminHealth(new NextRequest("https://devvault.local/api/admin/health"), adm.deps);
      assert.strictEqual(res.status, 200);
      const text = await res.text();
      assert.ok(!text.includes("SUPER_SECRET_DO_NOT_LEAK_12345"));
      const json = JSON.parse(text);
      const sr = json.envKeys.find((k) => k.name === "SUPABASE_SERVICE_ROLE_KEY");
      assert.strictEqual(sr.status, "set");
    } finally {
      if (prevKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      else process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
    }
  });

  it("operations migration includes advisory-locked revoke_admin_role_safe and RLS revokes", () => {
    const sql = fs.readFileSync(
      path.join(ROOT_DIR, "supabase/migrations/20261223010000_create_admin_operations.sql"),
      "utf8"
    );
    assert.ok(sql.includes("pg_advisory_xact_lock"));
    assert.ok(sql.includes("revoke_admin_role_safe"));
    assert.ok(sql.includes("ENABLE ROW LEVEL SECURITY"));
    assert.ok(sql.includes("REVOKE ALL ON TABLE public.%I FROM authenticated"));
    const svcSrc = fs.readFileSync(path.join(ROOT_DIR, "src/lib/admin/service.ts"), "utf8");
    assert.ok(svcSrc.includes('"revoke_admin_role_safe"'));
  });

  console.log(
    `\n${BOLD}Summary:${RESET} ${GREEN}${passCount} passed${RESET}, ${
      failCount > 0 ? RED : GREEN
    }${failCount} failed${RESET}\n`
  );
  if (failCount > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
