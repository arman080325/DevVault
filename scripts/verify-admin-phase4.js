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
  interopDefault: false,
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
const {
  computeReleaseReadiness,
  evaluateFeatureFlag,
  getActiveAnnouncements,
  getEvaluatedFeatureFlags,
  handleAdminHealth,
  handleAdminOperationsGet,
  handleAdminOperationsPost,
  handleOperationsRuntimeConfig,
  REQUIRED_RELEASE_CHECKS,
} = jiti("@/lib/admin/operations");
const { recordAuditLog } = jiti("@/lib/admin/audit");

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
  flags = [],
  announcements = [],
  incidents = [],
  incidentUpdates = [],
  releaseChecks = [],
  tableErrors = {},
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
      gte() { return b; },
      range(from, to) { state.range = [from, to]; return b; },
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
        return exec()
          .then((res) =>
            state.range && Array.isArray(res.data)
              ? { ...res, data: res.data.slice(state.range[0], state.range[1] + 1) }
              : res
          )
          .then(resolve, reject);
      },
    };

    async function exec() {
      if (tableErrors[table]) {
        return { data: null, error: tableErrors[table] };
      }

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
      if (tableErrors[table]) {
        return { data: null, error: tableErrors[table] };
      }
      if (table === "feature_flags") {
        if (state.op === "upsert") {
          const idx = flags.findIndex((f) => f.id === state.patch.id);
          if (idx >= 0) flags[idx] = { ...flags[idx], ...state.patch };
          else flags.push({ ...state.patch });
          return { data: [state.patch], error: null };
        }
        if (state.op === "delete") {
          const target = state.filters.id?.val;
          const idx = flags.findIndex((f) => f.id === target);
          if (idx < 0) return { data: [], error: null };
          const [removed] = flags.splice(idx, 1);
          return { data: [removed], error: null };
        }
        return { data: flags.filter(match), error: null };
      }
      if (table === "announcements") {
        if (state.op === "insert") {
          const row = {
            id: `77777777-7777-4777-8777-0000000000${String(announcements.length + 10)}`,
            created_at: new Date().toISOString(),
            ...state.patch,
          };
          announcements.push(row);
          return { data: [row], error: null };
        }
        if (state.op === "update") {
          const rows = announcements.filter(match);
          rows.forEach((r) => Object.assign(r, state.patch));
          return { data: rows, error: null };
        }
        if (state.op === "delete") {
          const rows = announcements.filter(match);
          rows.forEach((r) => {
            const idx = announcements.indexOf(r);
            if (idx >= 0) announcements.splice(idx, 1);
          });
          return { data: rows, error: null };
        }
        return { data: announcements.filter(match), error: null };
      }
      if (table === "incidents") {
        if (state.op === "insert") {
          const row = {
            id: incidents.length + 1,
            started_at: new Date().toISOString(),
            closed_at: null,
            ...state.patch,
          };
          incidents.push(row);
          return { data: [row], error: null };
        }
        if (state.op === "update") {
          const rows = incidents.filter(match);
          rows.forEach((r) => Object.assign(r, state.patch));
          return { data: rows, error: null };
        }
        return { data: incidents.filter(match), error: null };
      }
      if (table === "incident_updates") {
        if (state.op === "insert") {
          const row = {
            id: incidentUpdates.length + 1,
            created_at: new Date().toISOString(),
            ...state.patch,
          };
          incidentUpdates.push(row);
          return { data: [row], error: null };
        }
        return { data: incidentUpdates.filter(match), error: null };
      }
      if (table === "release_checks") {
        if (state.op === "upsert") {
          const idx = releaseChecks.findIndex((rc) => rc.id === state.patch.id);
          if (idx >= 0) releaseChecks[idx] = { ...releaseChecks[idx], ...state.patch };
          else releaseChecks.push({ ...state.patch });
          return { data: [state.patch], error: null };
        }
        return { data: releaseChecks.filter(match), error: null };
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
    adminClient,
    signedCalls,
    auditLog,
    testers,
    feedback,
    adminIds,
    flags,
    announcements,
    incidents,
    incidentUpdates,
    releaseChecks,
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

  console.log(`\n${BOLD}[7] Phase 4.10.1: Audit Reliability, Operations Lifecycle & Migration Hardening${RESET}`);
  await itAsync("recordAuditLog sanitizes nested metadata, normalizes empty strings, and fails safely", async () => {
    const env = createMockAdminEnv({ user: makeUser(adminId), adminIds: [adminId] });
    const res = await recordAuditLog(env.adminClient, {
      actor: { id: adminId, email: "   ", user_metadata: { full_name: "   " } },
      area: "system",
      action: "   ",
      targetId: "   ",
      metadata: { nested: { secretToken: "abc123", count: 2 } },
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(env.auditLog.length, 1);
    assert.strictEqual(env.auditLog[0].actor_name, adminId.slice(0, 8));
    assert.strictEqual(env.auditLog[0].action, "admin_action");
    assert.strictEqual(env.auditLog[0].target_id, null);
    assert.strictEqual(env.auditLog[0].metadata.nested.secretToken, "[redacted]");
    assert.strictEqual(env.auditLog[0].metadata.nested.count, 2);

    const throwingClient = {
      from() {
        return {
          insert() {
            throw new Error("boom");
          },
        };
      },
    };
    const errRes = await recordAuditLog(throwingClient, {
      actor: makeUser(adminId),
      area: "system",
      action: "test",
    });
    assert.strictEqual(errRes.ok, false);
    assert.strictEqual(errRes.code, "AUDIT_WRITE_EXCEPTION");
  });

  await itAsync("audit and operations endpoints distinguish missing-relation vs genuine DB errors", async () => {
    const missingOps = createMockAdminEnv({
      user: makeUser(adminId),
      adminIds: [adminId],
      tableErrors: {
        feature_flags: { code: "42P01", message: "relation does not exist" },
        announcements: { code: "42P01", message: "relation does not exist" },
        incidents: { code: "42P01", message: "relation does not exist" },
        incident_updates: { code: "42P01", message: "relation does not exist" },
        release_checks: { code: "42P01", message: "relation does not exist" },
      },
    });
    const pendingRes = await handleAdminOperationsGet(
      new NextRequest("https://devvault.local/api/admin/operations"),
      missingOps.deps
    );
    assert.strictEqual(pendingRes.status, 200);
    assert.strictEqual((await pendingRes.json()).migrationPending, true);

    const failingOps = createMockAdminEnv({
      user: makeUser(adminId),
      adminIds: [adminId],
      tableErrors: {
        feature_flags: { code: "57014", message: "statement timeout" },
      },
    });
    const errRes = await handleAdminOperationsGet(
      new NextRequest("https://devvault.local/api/admin/operations"),
      failingOps.deps
    );
    assert.strictEqual(errRes.status, 503);
    assert.strictEqual((await errRes.json()).code, "OPERATION_FAILED");

    const failingAudit = createMockAdminEnv({
      user: makeUser(adminId),
      adminIds: [adminId],
      tableErrors: {
        admin_audit_log: { code: "57014", message: "statement timeout" },
      },
    });
    assert.strictEqual(
      (await handleAdminAuditList(new NextRequest("https://devvault.local/api/admin/audit"), failingAudit.deps)).status,
      503
    );
  });

  await itAsync("completes feature flag, announcement, incident timeline, and release check lifecycles", async () => {
    const env = createMockAdminEnv({ user: makeUser(adminId), adminIds: [adminId] });
    const post = (payload) =>
      handleAdminOperationsPost(
        new NextRequest("https://devvault.local/api/admin/operations", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        }),
        env.deps
      );

    // Feature flags: reject invalid key, upsert, delete, 404 on missing delete
    assert.strictEqual((await post({ kind: "flag", id: "BAD KEY!", enabled: true, percent: 100, audience: "beta" })).status, 400);
    assert.strictEqual((await post({ kind: "flag", id: "beta_search", enabled: true, percent: 50, audience: "beta" })).status, 200);
    assert.strictEqual((await post({ kind: "flag_delete", id: "beta_search" })).status, 200);
    assert.strictEqual((await post({ kind: "flag_delete", id: "beta_search" })).status, 404);

    // Announcements: draft -> live -> ended, reject ended -> live & delete live
    assert.strictEqual((await post({ kind: "announcement", title: "Beta Wave 2", body: "Rolling out now.", type: "update", audience: "beta", state: "draft" })).status, 201);
    const annId = env.announcements[0].id;
    assert.strictEqual((await post({ kind: "announcement_state", id: annId, state: "live" })).status, 200);
    assert.ok(env.announcements[0].published_at);
    assert.strictEqual((await post({ kind: "announcement_delete", id: annId })).status, 409);
    assert.strictEqual((await post({ kind: "announcement_state", id: annId, state: "ended" })).status, 200);
    assert.ok(env.announcements[0].ended_at);
    assert.strictEqual((await post({ kind: "announcement_state", id: annId, state: "live" })).status, 409);

    // Draft deletion succeeds
    assert.strictEqual((await post({ kind: "announcement", title: "Draft Note", body: "Will delete.", type: "issue", audience: "everyone", state: "draft" })).status, 201);
    const draftId = env.announcements[1].id;
    assert.strictEqual((await post({ kind: "announcement_delete", id: draftId })).status, 200);

    // Incidents: open -> post timeline update -> advance phase (reject skip)
    assert.strictEqual((await post({ kind: "incident", title: "Search latency", impact: "Slow query", severity: 1 })).status, 201);
    const incId = env.incidents[0].id;
    assert.strictEqual((await post({ kind: "incident_update", incidentId: incId, body: "Investigating index." })).status, 201);
    assert.strictEqual((await post({ kind: "incident_update", incidentId: 99999, body: "Missing" })).status, 404);
    assert.strictEqual((await post({ kind: "incident_phase", id: incId, phase: "fixed" })).status, 409);
    assert.strictEqual((await post({ kind: "incident_phase", id: incId, phase: "contained" })).status, 200);

    const opsRes = await handleAdminOperationsGet(new NextRequest("https://devvault.local/api/admin/operations"), env.deps);
    const opsJson = await opsRes.json();
    assert.strictEqual(opsJson.incidentUpdates.length, 1);

    // Release checks: pass -> reset to todo clears checked_at
    assert.strictEqual((await post({ kind: "release_check", id: "SMK-01", state: "pass" })).status, 200);
    assert.ok(env.releaseChecks[0].checked_at);
    assert.strictEqual((await post({ kind: "release_check", id: "SMK-01", state: "todo" })).status, 200);
    assert.strictEqual(env.releaseChecks[0].checked_at, null);
    assert.strictEqual(env.releaseChecks[0].checked_by, null);
  });

  it("migrations include self-duplicate constraint, NULL/NOT_FOUND RPC guards, and indexes", () => {
    const foundationSql = fs.readFileSync(
      path.join(ROOT_DIR, "supabase/migrations/20261223000000_create_admin_console_foundation.sql"),
      "utf8"
    );
    assert.ok(foundationSql.includes("chk_beta_feedback_not_self_duplicate"));
    const opsSql = fs.readFileSync(
      path.join(ROOT_DIR, "supabase/migrations/20261223010000_create_admin_operations.sql"),
      "utf8"
    );
    assert.ok(opsSql.includes("INVALID_INPUT"));
    assert.ok(opsSql.includes("NOT_FOUND"));
    assert.ok(opsSql.includes("idx_announcements_state_created"));
    assert.ok(opsSql.includes("idx_incidents_phase_started"));
    assert.ok(opsSql.includes("idx_incident_updates_incident_created"));
    assert.ok(opsSql.includes("GRANT USAGE, SELECT ON SEQUENCE public.incidents_id_seq TO service_role;"));
    assert.ok(opsSql.includes("GRANT USAGE, SELECT ON SEQUENCE public.incident_updates_id_seq TO service_role;"));
  });

  console.log(`\n${BOLD}[8] Phase 4.10.2: Mandatory Audit Fail-Closed, Flag Eval, Announcement Isolation & Readiness${RESET}`);
  await itAsync("sensitive mutations fail closed with 503 when mandatory audit persistence fails or throws", async () => {
    const dbErrEnv = createMockAdminEnv({
      user: makeUser(adminId),
      adminIds: [adminId],
      tableErrors: {
        admin_audit_log: { code: "42501", message: "permission denied" },
      },
    });
    // Avoid tableErrors blocking SELECT on admin_audit_log? Here we only invoke mutations.
    const grantRes = await handleAdminAccessUpdate(
      new NextRequest("https://devvault.local/api/admin/access", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ userId: otherAdminId, action: "grant" }),
      }),
      dbErrEnv.deps
    );
    assert.strictEqual(grantRes.status, 503);
    assert.strictEqual((await grantRes.json()).code, "AUDIT_PERSISTENCE_FAILED");

    const opsErrRes = await handleAdminOperationsPost(
      new NextRequest("https://devvault.local/api/admin/operations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "flag", id: "audit_test", enabled: true, percent: 100, audience: "beta" }),
      }),
      dbErrEnv.deps
    );
    assert.strictEqual(opsErrRes.status, 503);
    assert.strictEqual((await opsErrRes.json()).code, "AUDIT_PERSISTENCE_FAILED");

    const throwEnv = createMockAdminEnv({ user: makeUser(adminId), adminIds: [adminId] });
    const origFrom = throwEnv.adminClient.from.bind(throwEnv.adminClient);
    throwEnv.adminClient.from = (table) => {
      if (table === "admin_audit_log") {
        return {
          insert() {
            throw new Error("audit_boom");
          },
        };
      }
      return origFrom(table);
    };
    const throwRes = await handleAdminOperationsPost(
      new NextRequest("https://devvault.local/api/admin/operations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "release_check", id: "SMK-01", state: "pass" }),
      }),
      throwEnv.deps
    );
    assert.strictEqual(throwRes.status, 503);
    assert.strictEqual((await throwRes.json()).code, "AUDIT_PERSISTENCE_FAILED");
  });

  await itAsync("evaluates feature flags server-side (0%, 50%, 100%, audiences) and integrates with /api/ops/config", async () => {
    assert.strictEqual(
      evaluateFeatureFlag({ id: "f1", enabled: false, percent: 100, audience: "everyone" }, { userId: memberId, isAdmin: true, isBetaTester: true }),
      false
    );
    assert.strictEqual(
      evaluateFeatureFlag({ id: "f1", enabled: true, percent: 0, audience: "everyone" }, { userId: memberId, isAdmin: true, isBetaTester: true }),
      false
    );
    assert.strictEqual(
      evaluateFeatureFlag({ id: "f1", enabled: true, percent: 100, audience: "admins" }, { userId: memberId, isAdmin: false, isBetaTester: true }),
      false
    );
    assert.strictEqual(
      evaluateFeatureFlag({ id: "f1", enabled: true, percent: 100, audience: "beta" }, { userId: memberId, isAdmin: false, isBetaTester: false }),
      false
    );
    assert.strictEqual(
      evaluateFeatureFlag({ id: "f1", enabled: true, percent: 100, audience: "beta" }, { userId: memberId, isAdmin: false, isBetaTester: true }),
      true
    );
    // 50% deterministic rollout produces both true and false across distinct user IDs
    const buckets = Array.from({ length: 20 }, (_, i) =>
      evaluateFeatureFlag(
        { id: "gradual_rollout", enabled: true, percent: 50, audience: "everyone" },
        { userId: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, isAdmin: false, isBetaTester: false }
      )
    );
    assert.ok(buckets.includes(true) && buckets.includes(false));

    const env = createMockAdminEnv({
      user: makeUser(memberId, "ordinary@example.com"),
      adminIds: [adminId],
      flags: [
        { id: "admin_only", enabled: true, percent: 100, audience: "admins" },
        { id: "beta_only", enabled: true, percent: 100, audience: "beta" },
        { id: "public_on", enabled: true, percent: 100, audience: "everyone" },
      ],
    });
    const evaluated = await getEvaluatedFeatureFlags(env.adminClient, { userId: memberId, isAdmin: false, isBetaTester: false });
    assert.deepStrictEqual(evaluated, { admin_only: false, beta_only: false, public_on: true });

    const statusRes = await handleOperationsRuntimeConfig(
      new NextRequest("https://devvault.local/api/ops/config"),
      env.deps
    );
    assert.strictEqual(statusRes.status, 200);
    assert.strictEqual(statusRes.headers.get("cache-control"), "no-store");
    const statusJson = await statusRes.json();
    assert.deepStrictEqual(statusJson.flags, { admin_only: false, beta_only: false, public_on: true });
  });

  await itAsync("supports draft announcement editing and isolates live/audience announcements", async () => {
    const env = createMockAdminEnv({
      user: makeUser(adminId),
      adminIds: [adminId],
      announcements: [
        { id: "88888888-8888-4888-8888-000000000001", title: "Draft", body: "Hidden", kind: "update", audience: "everyone", state: "draft", published_at: null },
        { id: "88888888-8888-4888-8888-000000000002", title: "Live Beta", body: "Beta only", kind: "issue", audience: "beta", state: "live", published_at: "2026-12-20T00:00:00Z" },
        { id: "88888888-8888-4888-8888-000000000003", title: "Live Public", body: "All users", kind: "update", audience: "everyone", state: "live", published_at: "2026-12-20T00:00:00Z" },
        { id: "88888888-8888-4888-8888-000000000004", title: "Ended", body: "Old", kind: "update", audience: "everyone", state: "ended", published_at: "2026-12-19T00:00:00Z" },
      ],
    });

    const editDraft = await handleAdminOperationsPost(
      new NextRequest("https://devvault.local/api/admin/operations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "announcement_edit",
          id: "88888888-8888-4888-8888-000000000001",
          title: "Edited Draft",
          body: "Updated body",
          type: "issue",
          audience: "beta",
        }),
      }),
      env.deps
    );
    assert.strictEqual(editDraft.status, 200);
    assert.strictEqual(env.announcements[0].title, "Edited Draft");

    const editLive = await handleAdminOperationsPost(
      new NextRequest("https://devvault.local/api/admin/operations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "announcement_edit",
          id: "88888888-8888-4888-8888-000000000002",
          title: "Nope",
          body: "Cannot edit live",
          type: "issue",
          audience: "beta",
        }),
      }),
      env.deps
    );
    assert.strictEqual(editLive.status, 409);

    const ordinaryVisible = await getActiveAnnouncements(env.adminClient, { isAdmin: false, isBetaTester: false });
    assert.deepStrictEqual(ordinaryVisible.map((a) => a.title), ["Live Public"]);
    const betaVisible = await getActiveAnnouncements(env.adminClient, { isAdmin: false, isBetaTester: true });
    assert.deepStrictEqual(betaVisible.map((a) => a.title), ["Live Beta", "Live Public"]);
  });

  it("computes release readiness accurately and never marks ready from one check", () => {
    assert.strictEqual(computeReleaseReadiness([{ id: "SMK-01", state: "pass" }]).ready, false);
    const allPass = REQUIRED_RELEASE_CHECKS.map((r) => ({ id: r.id, state: "pass" }));
    assert.strictEqual(computeReleaseReadiness(allPass).ready, true);
    assert.strictEqual(computeReleaseReadiness([...allPass, { id: "EXTRA-01", state: "fail" }]).ready, false);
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
