/**
 * DevVault — Resend Transactional Email Verification Suite (Offline, Mocked)
 *
 * Never sends real emails. Mocks the Resend SDK client and Supabase dependencies.
 */

const assert = require("assert");
const crypto = require("crypto");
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

const { getEmailConfig, parseSenderAddress, resolveCanonicalSiteUrl } = jiti("@/lib/email/config");
const {
  getEmailOperationalMetrics,
  resetEmailServiceStateForTests,
  sendTransactionalEmail,
} = jiti("@/lib/email/resend-service");
const {
  buildAdminFeedbackReplyEmail,
  buildAdminNewFeedbackEmail,
  buildBetaInvitationEmail,
  buildFeedbackConfirmationEmail,
  buildFeedbackStatusUpdateEmail,
  escapeHtml,
  sanitizeEmailUrl,
} = jiti("@/lib/email/templates");
const { handleResendWebhook, resetWebhookDedupCacheForTests } = jiti("@/lib/email/webhook");
const { handleCreateFeedback } = jiti("@/lib/beta/feedback-service");
const {
  handleAdminFeedbackReply,
  handleAdminFeedbackUpdate,
  handleAdminTesterCreate,
} = jiti("@/lib/admin/service");

function makeUser(id, email = "tester@example.com") {
  return {
    id,
    email,
    user_metadata: { full_name: "Test User" },
    email_confirmed_at: "2026-12-01T00:00:00Z",
  };
}

function createMockSupabase({
  user = null,
  adminIds = [],
  profiles = [],
  testers = [],
  feedback = [],
  replies = [],
} = {}) {
  const serverClient = {
    auth: {
      async getUser() {
        return { data: { user }, error: null };
      },
    },
  };

  function makeBuilder(table) {
    const state = { filters: {}, op: null, patch: null };
    const b = {
      select() { return b; },
      order() { return b; },
      limit() { return b; },
      eq(col, val) { state.filters[col] = { op: "eq", val }; return b; },
      is(col, val) { state.filters[col] = { op: "is", val }; return b; },
      in(col, vals) { state.filters[col] = { op: "in", val: vals }; return b; },
      insert(row) { state.op = "insert"; state.patch = row; return b; },
      update(patch) { state.op = "update"; state.patch = patch; return b; },
      async maybeSingle() {
        const res = await exec();
        const row = Array.isArray(res.data) ? res.data[0] || null : res.data;
        return { data: row, error: res.error };
      },
      async single() {
        const res = await exec();
        const row = Array.isArray(res.data) ? res.data[0] || null : res.data;
        return { data: row, error: res.error };
      },
      then(resolve, reject) {
        return exec().then(resolve, reject);
      },
    };

    async function exec() {
      const match = (row) =>
        Object.entries(state.filters).every(([k, f]) => {
          if (f.op === "eq") return row[k] === f.val;
          if (f.op === "is") return row[k] === f.val;
          return f.val.includes(row[k]);
        });

      if (table === "user_roles") {
        return {
          data: adminIds.map((id) => ({ user_id: id, role: "admin" })).filter(match),
          error: null,
        };
      }
      if (table === "profiles") {
        return { data: profiles.filter(match), error: null };
      }
      if (table === "admin_audit_log") {
        return { data: [{ id: 1 }], error: null };
      }
      if (table === "beta_testers") {
        if (state.op === "insert") {
          const row = {
            id: `00000000-0000-4000-8000-0000000001${String(testers.length + 10)}`,
            email: state.patch.email,
            normalized_email: state.patch.email.toLowerCase(),
            user_id: null,
            status: state.patch.status || "invited",
            cohort: state.patch.cohort || null,
            notes: state.patch.notes || null,
            invited_at: new Date().toISOString(),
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
        if (state.op === "insert") {
          if (
            state.patch.idempotency_key &&
            feedback.some(
              (f) =>
                f.user_id === state.patch.user_id &&
                f.idempotency_key === state.patch.idempotency_key
            )
          ) {
            return { data: null, error: { code: "23505", message: "duplicate" } };
          }
          const row = {
            id: `44444444-4444-4444-8444-0000000000${String(feedback.length + 10)}`,
            report_number: feedback.length + 1,
            created_at: "2026-12-25T08:00:00Z",
            updated_at: "2026-12-25T08:00:00Z",
            ...state.patch,
          };
          feedback.push(row);
          return { data: [row], error: null };
        }
        if (state.op === "update") {
          const rows = feedback.filter(match);
          rows.forEach((r) => {
            Object.assign(r, state.patch, { updated_at: "2026-12-25T09:00:00Z" });
          });
          return { data: rows, error: null };
        }
        return { data: feedback.filter(match).map((r) => ({ ...r })), error: null };
      }
      if (table === "beta_feedback_replies") {
        if (state.op === "insert") {
          if (
            state.patch.idempotency_key &&
            replies.some(
              (r) =>
                r.feedback_id === state.patch.feedback_id &&
                r.author_id === state.patch.author_id &&
                r.idempotency_key === state.patch.idempotency_key
            )
          ) {
            return { data: null, error: { code: "23505", message: "duplicate reply key" } };
          }
          const row = {
            id: `99999999-9999-4999-8999-0000000000${String(replies.length + 10)}`,
            created_at: "2026-12-25T09:30:00Z",
            ...state.patch,
          };
          replies.push(row);
          return { data: [{ ...row }], error: null };
        }
        return { data: replies.filter(match).map((r) => ({ ...r })), error: null };
      }
      return { data: [], error: null };
    }

    return b;
  }

  return {
    deps: {
      getServerSupabase: async () => serverClient,
      getAdminSupabase: () => ({ from: makeBuilder }),
    },
    feedback,
    testers,
    replies,
  };
}

async function main() {
  console.log(`\n${BOLD}${CYAN}DevVault Resend Transactional Email Verification Suite${RESET}\n`);

  const adminId = "11111111-1111-4111-8111-111111111111";
  const testerId = "22222222-2222-4222-8222-222222222222";

  console.log(`${BOLD}[1] Configuration & Resend Service Reliability${RESET}`);
  it("validates sender addresses and canonical site URLs", () => {
    assert.strictEqual(parseSenderAddress("DevVault <notifications@mail.devvault.site>").domain, "mail.devvault.site");
    assert.strictEqual(parseSenderAddress("bad\r\nheader@example.com").valid, false);
    const prevUrl = process.env.NEXT_PUBLIC_SITE_URL;
    process.env.NEXT_PUBLIC_SITE_URL = "https://devvault.site/some-path";
    try {
      assert.strictEqual(resolveCanonicalSiteUrl(), "https://devvault.site");
    } finally {
      if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
      else process.env.NEXT_PUBLIC_SITE_URL = prevUrl;
    }
  });

  await itAsync("skips safely when unconfigured or recipient is invalid", async () => {
    resetEmailServiceStateForTests();
    const prevKey = process.env.RESEND_API_KEY;
    delete process.env.RESEND_API_KEY;
    try {
      assert.strictEqual(getEmailConfig().configured, false);
      const unconf = await sendTransactionalEmail({
        to: "user@example.com",
        subject: "Test",
        html: "<p>Test</p>",
        text: "Test",
        category: "beta_invitation",
      });
      assert.strictEqual(unconf.sent, false);
      assert.strictEqual(unconf.skipped, true);
      assert.strictEqual(unconf.errorCode, "EMAIL_NOT_CONFIGURED");

      const badRec = await sendTransactionalEmail({
        to: "not-an-email",
        subject: "Test",
        html: "<p>Test</p>",
        text: "Test",
        category: "beta_invitation",
      });
      assert.strictEqual(badRec.skipped, true);
      assert.strictEqual(badRec.errorCode, "INVALID_RECIPIENT");
    } finally {
      if (prevKey !== undefined) process.env.RESEND_API_KEY = prevKey;
    }
  });

  await itAsync("retries transient failures, skips retry on permanent 400, and deduplicates idempotency keys", async () => {
    resetEmailServiceStateForTests();
    let calls = 0;
    const transientClient = {
      emails: {
        async send() {
          calls++;
          if (calls === 1) {
            return { data: null, error: { name: "rate_limit_exceeded", statusCode: 429 } };
          }
          return { data: { id: "em_123" }, error: null };
        },
      },
    };
    const res1 = await sendTransactionalEmail(
      {
        to: "user@example.com",
        subject: "Hello",
        html: "<p>Hello</p>",
        text: "Hello",
        idempotencyKey: "evt-1",
        category: "beta_invitation",
      },
      { client: transientClient, sleepMs: async () => {} }
    );
    assert.strictEqual(res1.sent, true);
    assert.strictEqual(res1.id, "em_123");
    assert.strictEqual(calls, 2);

    // Duplicate idempotencyKey returns deduplicated without calling provider
    const dupRes = await sendTransactionalEmail(
      {
        to: "user@example.com",
        subject: "Hello",
        html: "<p>Hello</p>",
        text: "Hello",
        idempotencyKey: "evt-1",
        category: "beta_invitation",
      },
      { client: transientClient }
    );
    assert.strictEqual(dupRes.deduplicated, true);
    assert.strictEqual(calls, 2);

    // Permanent 400 is not retried
    let permCalls = 0;
    const permClient = {
      emails: {
        async send() {
          permCalls++;
          return { data: null, error: { name: "validation_error", statusCode: 400 } };
        },
      },
    };
    const permRes = await sendTransactionalEmail(
      {
        to: "user@example.com",
        subject: "Hello",
        html: "<p>Hello</p>",
        text: "Hello",
        category: "beta_invitation",
      },
      { client: permClient, maxAttempts: 3, sleepMs: async () => {} }
    );
    assert.strictEqual(permRes.sent, false);
    assert.strictEqual(permRes.retryable, false);
    assert.strictEqual(permCalls, 1);

    // Timeout handling
    const slowClient = {
      emails: {
        send() {
          return new Promise(() => {});
        },
      },
    };
    const timeoutRes = await sendTransactionalEmail(
      {
        to: "user@example.com",
        subject: "Slow",
        html: "<p>Slow</p>",
        text: "Slow",
        category: "beta_invitation",
      },
      { client: slowClient, timeoutMs: 20, maxAttempts: 1 }
    );
    assert.strictEqual(timeoutRes.sent, false);
    assert.strictEqual(timeoutRes.errorCode, "EMAIL_TIMEOUT");
  });

  console.log(`\n${BOLD}[2] Templates, Escaping & URL Safety${RESET}`);
  it("escapes HTML, blocks unsafe URLs, and builds all 5 responsive templates with plain text", () => {
    assert.strictEqual(escapeHtml(`<script>alert("x")</script>`), "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    assert.strictEqual(sanitizeEmailUrl("javascript:alert(1)", "https://devvault.site"), "https://devvault.site");
    assert.strictEqual(sanitizeEmailUrl("https://evil.example/phish", "https://devvault.site"), "https://devvault.site");
    assert.strictEqual(sanitizeEmailUrl("/admin/feedback?selected=1", "https://devvault.site"), "https://devvault.site/admin/feedback?selected=1");

    const invite = buildBetaInvitationEmail({
      recipientEmail: "beta@example.com",
      recipientName: "<img src=x onerror=alert(1)>",
      cohort: "wave-2",
      siteUrl: "https://devvault.site",
    });
    assert.ok(!invite.html.includes("<img src=x"));
    assert.ok(invite.html.includes("&lt;img src=x"));
    assert.ok(invite.text.includes("https://devvault.site"));

    const confirm = buildFeedbackConfirmationEmail({
      feedbackId: "fb-1",
      reportNumber: 42,
      title: "Search bug",
      category: "bug",
      severity: "high",
      submittedAt: "2026-12-25T08:00:00Z",
      siteUrl: "https://devvault.site",
    });
    assert.ok(confirm.html.includes("#42") && confirm.text.includes("Search bug"));

    const adminAlert = buildAdminNewFeedbackEmail({
      feedbackId: "fb-1",
      reportNumber: 42,
      title: "Search bug",
      category: "bug",
      severity: "high",
      submittedAt: "2026-12-25T08:00:00Z",
      siteUrl: "https://devvault.site",
    });
    assert.ok(adminAlert.html.includes("https://devvault.site/admin/feedback?selected=fb-1"));

    const statusUpd = buildFeedbackStatusUpdateEmail({
      feedbackId: "fb-1",
      reportNumber: 42,
      title: "Search bug",
      previousStatus: "new",
      newStatus: "resolved",
      siteUrl: "https://devvault.site",
    });
    assert.ok(statusUpd.text.includes("new") && statusUpd.text.includes("resolved"));

    const reply = buildAdminFeedbackReplyEmail({
      feedbackId: "fb-1",
      reportNumber: 42,
      title: "Search bug",
      replyBody: "Fixed in build 42.",
      siteUrl: "https://devvault.site",
    });
    assert.ok(reply.html.includes("Fixed in build 42.") && reply.text.includes("Fixed in build 42."));
  });

  it("points every email at pictures that exist, stays under Gmail's cut-off, and keeps Supabase templates current", () => {
    const { buildAuthEmailTemplates } = jiti("@/lib/email/auth-templates");
    const siteUrl = "https://devvault.site";
    const report = { feedbackId: "fb-1", reportNumber: 42, title: "Search bug", siteUrl };
    const sent = { ...report, category: "ux", severity: "high", submittedAt: "2026-12-25T08:00:00Z" };
    const auth = buildAuthEmailTemplates();
    const emails = [
      buildBetaInvitationEmail({ recipientEmail: "beta@example.com", siteUrl }).html,
      buildFeedbackConfirmationEmail(sent).html,
      buildAdminNewFeedbackEmail(sent).html,
      buildAdminFeedbackReplyEmail({ ...report, replyBody: "Fixed." }).html,
      ...["new", "triaged", "in_progress", "resolved", "wont_fix", "something_else"].map(
        (newStatus) => buildFeedbackStatusUpdateEmail({ ...report, previousStatus: "new", newStatus }).html
      ),
      ...auth.map((template) => template.html),
    ];
    for (const html of emails) {
      const pictures = [...html.matchAll(/(?:src|srcset)="([^"]+)"/g)].map((match) => match[1]);
      assert.strictEqual(pictures.length, 3);
      for (const url of pictures) {
        assert.ok(url.startsWith("https://devvault.site/email/"), url);
        assert.ok(fs.existsSync(path.join(ROOT_DIR, "public", new URL(url).pathname)), `Missing picture: ${url}`);
      }
      assert.ok(Buffer.byteLength(html) < 102 * 1024);
      assert.ok(!html.includes("<script"));
    }

    // Inboxes can't reach localhost, so pictures there come from the live site
    const local = buildBetaInvitationEmail({ recipientEmail: "beta@example.com", siteUrl: "http://localhost:3000" }).html;
    assert.ok(!local.includes("localhost:3000/email/") && local.includes("https://devvault.site/email/invitation.gif"));

    assert.strictEqual(auth.length, 10);
    const warnings = ["password_changed", "email_changed", "identity_linked", "identity_unlinked"];
    for (const { name, html } of auth) {
      const saved = fs.readFileSync(path.join(ROOT_DIR, "supabase/templates", `${name}.html`), "utf8").replace(/\r\n/g, "\n");
      assert.strictEqual(saved, `${html}\n`, `Run node scripts/build-auth-emails.js: ${name}.html is out of date`);
      // Supabase has no confirmation link to give the warnings, so they must not ask for one
      if (warnings.includes(name)) assert.ok(!html.includes("ConfirmationURL") && !html.includes(".Token"));
      else assert.ok(html.includes(name === "reauthentication" ? "{{ .Token }}" : 'href="{{ .ConfirmationURL }}"'));
    }
  });

  console.log(`\n${BOLD}[3] End-to-End Workflow Integration (Mocked Resend)${RESET}`);
  await itAsync("sends beta invitation on tester create and survives provider failure", async () => {
    resetEmailServiceStateForTests();
    const sent = [];
    const mockClient = {
      emails: {
        async send(payload) {
          sent.push(payload);
          return { data: { id: `em_${sent.length}` }, error: null };
        },
      },
    };
    const env = createMockSupabase({
      user: makeUser(adminId, "admin@example.com"),
      adminIds: [adminId],
    });

    const okRes = await handleAdminTesterCreate(
      new NextRequest("https://devvault.local/api/admin/testers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "invitee@example.com", cohort: "wave-1" }),
      }),
      { ...env.deps, emailDeps: { client: mockClient, siteUrl: "https://devvault.site" } }
    );
    assert.strictEqual(okRes.status, 201);
    const okJson = await okRes.json();
    assert.strictEqual(okJson.emailSent, true);
    assert.strictEqual(sent.length, 1);
    assert.deepStrictEqual(sent[0].to, ["invitee@example.com"]);

    // Provider failure does not break tester creation
    const failingClient = {
      emails: {
        async send() {
          return { data: null, error: { name: "validation_error", statusCode: 400 } };
        },
      },
    };
    const failRes = await handleAdminTesterCreate(
      new NextRequest("https://devvault.local/api/admin/testers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "invitee2@example.com" }),
      }),
      { ...env.deps, emailDeps: { client: failingClient, siteUrl: "https://devvault.site" } }
    );
    assert.strictEqual(failRes.status, 201);
    assert.strictEqual((await failRes.json()).emailSent, false);

    // Audit failure prevents email dispatch and returns 503
    let auditFailSent = 0;
    const auditFailClient = {
      emails: {
        async send() {
          auditFailSent++;
          return { data: { id: "em_never" }, error: null };
        },
      },
    };
    const origGetAdmin = env.deps.getAdminSupabase;
    const auditFailDeps = {
      ...env.deps,
      getAdminSupabase: () => {
        const base = origGetAdmin();
        return {
          from(table) {
            if (table === "admin_audit_log") {
              return {
                async insert() {
                  return { data: null, error: { code: "42501", message: "denied" } };
                },
              };
            }
            return base.from(table);
          },
        };
      },
    };
    const auditFailRes = await handleAdminTesterCreate(
      new NextRequest("https://devvault.local/api/admin/testers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "invitee3@example.com" }),
      }),
      { ...auditFailDeps, emailDeps: { client: auditFailClient, siteUrl: "https://devvault.site" } }
    );
    assert.strictEqual(auditFailRes.status, 503);
    assert.strictEqual((await auditFailRes.json()).code, "AUDIT_PERSISTENCE_FAILED");
    assert.strictEqual(auditFailSent, 0);
  });

  await itAsync("sends confirmation + admin alert on new feedback, skips on retry, and triggers status/reply emails", async () => {
    resetEmailServiceStateForTests();
    const sent = [];
    const mockClient = {
      emails: {
        async send(payload) {
          sent.push(payload);
          return { data: { id: `em_${sent.length}` }, error: null };
        },
      },
    };
    const env = createMockSupabase({
      user: makeUser(testerId, "tester@example.com"),
      adminIds: [adminId],
      profiles: [
        { id: adminId, email: "admin@example.com", full_name: "Owner Admin" },
        { id: testerId, email: "tester@example.com", full_name: "Beta Tester" },
      ],
      testers: [{ id: "t-1", user_id: testerId, status: "active", normalized_email: "tester@example.com" }],
    });

    const idempotencyKey = "55555555-5555-4555-8555-555555555555";
    const fbReq = () =>
      new NextRequest("https://devvault.local/api/feedback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          category: "bug",
          severity: "high",
          title: "Broken filter",
          description: "Filtering by tag returns empty list.",
          idempotencyKey,
        }),
      });

    const fbRes = await handleCreateFeedback(fbReq(), {
      ...env.deps,
      emailDeps: { client: mockClient, siteUrl: "https://devvault.site" },
    });
    assert.strictEqual(fbRes.status, 201);
    assert.strictEqual(sent.length, 2); // tester confirmation + admin alert

    // Retry with same idempotencyKey deduplicates DB and sends 0 additional emails
    const retryRes = await handleCreateFeedback(fbReq(), {
      ...env.deps,
      emailDeps: { client: mockClient, siteUrl: "https://devvault.site" },
    });
    assert.strictEqual(retryRes.status, 200);
    assert.strictEqual(sent.length, 2);

    // Switch to admin user for triage & reply
    const fbId = env.feedback[0].id;
    const adminEnv = createMockSupabase({
      user: makeUser(adminId, "admin@example.com"),
      adminIds: [adminId],
      profiles: [
        { id: adminId, email: "admin@example.com", full_name: "Owner Admin" },
        { id: testerId, email: "tester@example.com", full_name: "Beta Tester" },
      ],
      feedback: env.feedback,
    });

    // Unchanged status (notes-only) sends NO email
    const notesOnly = await handleAdminFeedbackUpdate(
      new NextRequest(`https://devvault.local/api/admin/feedback/${fbId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ updatedAt: env.feedback[0].updated_at, adminNotes: "Internal triage note" }),
      }),
      fbId,
      { ...adminEnv.deps, emailDeps: { client: mockClient, siteUrl: "https://devvault.site" } }
    );
    assert.strictEqual(notesOnly.status, 200);
    assert.strictEqual(sent.length, 2);

    // Status change sends status update email (without internal adminNotes)
    const statusChange = await handleAdminFeedbackUpdate(
      new NextRequest(`https://devvault.local/api/admin/feedback/${fbId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ updatedAt: env.feedback[0].updated_at, status: "triaged" }),
      }),
      fbId,
      { ...adminEnv.deps, emailDeps: { client: mockClient, siteUrl: "https://devvault.site" } }
    );
    assert.strictEqual(statusChange.status, 200);
    assert.strictEqual(sent.length, 3);
    assert.ok(!sent[2].html.includes("Internal triage note"));

    // Admin reply sends reply email, deduplicates retries/concurrent, and rejects mismatch
    const replyKey = "66666666-6666-4666-8666-666666666666";
    const makeReplyReq = (replyBody = "We reproduced this and are fixing it.") =>
      new NextRequest(`https://devvault.local/api/admin/feedback/${fbId}/replies`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: replyBody, idempotencyKey: replyKey }),
      });

    const [rep1, rep2] = await Promise.all([
      handleAdminFeedbackReply(makeReplyReq(), fbId, {
        ...adminEnv.deps,
        emailDeps: { client: mockClient, siteUrl: "https://devvault.site" },
      }),
      handleAdminFeedbackReply(makeReplyReq(), fbId, {
        ...adminEnv.deps,
        emailDeps: { client: mockClient, siteUrl: "https://devvault.site" },
      }),
    ]);
    const repStatuses = [rep1.status, rep2.status].sort();
    assert.deepStrictEqual(repStatuses, [200, 201]);
    assert.strictEqual(sent.length, 4);
    assert.ok(sent[3].html.includes("We reproduced this and are fixing it."));

    // Sequential retry returns 200 deduplicated with 0 additional emails
    const repRetry = await handleAdminFeedbackReply(makeReplyReq(), fbId, {
      ...adminEnv.deps,
      emailDeps: { client: mockClient, siteUrl: "https://devvault.site" },
    });
    assert.strictEqual(repRetry.status, 200);
    assert.strictEqual((await repRetry.json()).deduplicated, true);
    assert.strictEqual(sent.length, 4);

    // Same idempotencyKey with different body returns 409 Conflict
    const repConflict = await handleAdminFeedbackReply(makeReplyReq("Different reply text"), fbId, {
      ...adminEnv.deps,
      emailDeps: { client: mockClient, siteUrl: "https://devvault.site" },
    });
    assert.strictEqual(repConflict.status, 409);
    assert.strictEqual((await repConflict.json()).code, "IDEMPOTENCY_CONFLICT");
    assert.strictEqual(sent.length, 4);
  });

  console.log(`\n${BOLD}[4] Webhook Signature Verification & Client Isolation${RESET}`);
  await itAsync("uses official Resend webhook verifier: accepts valid, rejects invalid, missing headers, expired, and malformed payloads", async () => {
    resetEmailServiceStateForTests();
    resetWebhookDedupCacheForTests();
    const rawSecret = Buffer.from("test_webhook_secret_key_32bytes!").toString("base64");
    const secret = `whsec_${rawSecret}`;
    const body = JSON.stringify({ type: "email.delivered", data: { email_id: "em_999" } });
    const svixId = "msg_123";
    const nowSec = Math.floor(Date.now() / 1000);
    const svixTs = String(nowSec);
    const sig = crypto
      .createHmac("sha256", Buffer.from(rawSecret, "base64"))
      .update(`${svixId}.${svixTs}.${body}`)
      .digest("base64");

    const seenAppSettings = new Set();
    const seenEmailEvents = new Set();
    const okMockAdmin = {
      from(table) {
        assert.ok(table === "app_settings" || table === "email_events", `unexpected table ${table}`);
        return {
          async insert(row) {
            if (table === "email_events") {
              if (seenEmailEvents.has(row.provider_event_id)) {
                return { error: { code: "23505", message: "duplicate" } };
              }
              seenEmailEvents.add(row.provider_event_id);
              return { error: null };
            }
            if (seenAppSettings.has(row.key)) {
              return { error: { code: "23505", message: "duplicate" } };
            }
            seenAppSettings.add(row.key);
            return { error: null };
          },
        };
      },
    };

    // Valid signature via real resend.webhooks.verify()
    const okRes = await handleResendWebhook(
      new NextRequest("https://devvault.local/api/webhooks/resend", {
        method: "POST",
        headers: {
          "svix-id": svixId,
          "svix-timestamp": svixTs,
          "svix-signature": `v1,${sig}`,
        },
        body,
      }),
      { webhookSecret: secret, getAdminSupabase: () => okMockAdmin }
    );
    assert.strictEqual(okRes.status, 200);
    assert.strictEqual(getEmailOperationalMetrics().webhookDeliveredCount, 1);

    // Invalid signature
    const badRes = await handleResendWebhook(
      new NextRequest("https://devvault.local/api/webhooks/resend", {
        method: "POST",
        headers: {
          "svix-id": svixId,
          "svix-timestamp": svixTs,
          "svix-signature": "v1,invalid",
        },
        body,
      }),
      { webhookSecret: secret }
    );
    assert.strictEqual(badRes.status, 401);

    // Missing headers
    const missingHdrRes = await handleResendWebhook(
      new NextRequest("https://devvault.local/api/webhooks/resend", {
        method: "POST",
        body,
      }),
      { webhookSecret: secret }
    );
    assert.strictEqual(missingHdrRes.status, 401);

    // Expired timestamp (> 5 minutes old)
    const expiredTs = String(nowSec - 600);
    const expiredSig = crypto
      .createHmac("sha256", Buffer.from(rawSecret, "base64"))
      .update(`${svixId}.${expiredTs}.${body}`)
      .digest("base64");
    const expiredRes = await handleResendWebhook(
      new NextRequest("https://devvault.local/api/webhooks/resend", {
        method: "POST",
        headers: {
          "svix-id": svixId,
          "svix-timestamp": expiredTs,
          "svix-signature": `v1,${expiredSig}`,
        },
        body,
      }),
      { webhookSecret: secret }
    );
    assert.strictEqual(expiredRes.status, 401);

    // Malformed payload
    const badPayload = "{not-json";
    const badPayloadSig = crypto
      .createHmac("sha256", Buffer.from(rawSecret, "base64"))
      .update(`${svixId}.${svixTs}.${badPayload}`)
      .digest("base64");
    const malformedRes = await handleResendWebhook(
      new NextRequest("https://devvault.local/api/webhooks/resend", {
        method: "POST",
        headers: {
          "svix-id": svixId,
          "svix-timestamp": svixTs,
          "svix-signature": `v1,${badPayloadSig}`,
        },
        body: badPayload,
      }),
      { webhookSecret: secret }
    );
    assert.strictEqual(malformedRes.status, 401);
  });

  await itAsync("deduplicates repeated webhook svix-id deliveries durably without double-counting", async () => {
    resetEmailServiceStateForTests();
    resetWebhookDedupCacheForTests();
    const seenKeys = new Set();
    const seenEvents = new Set();
    const mockAdmin = {
      from(table) {
        assert.ok(table === "app_settings" || table === "email_events", `unexpected table ${table}`);
        return {
          async insert(row) {
            if (table === "email_events") {
              if (seenEvents.has(row.provider_event_id)) {
                return { error: { code: "23505", message: "duplicate key" } };
              }
              seenEvents.add(row.provider_event_id);
              return { error: null };
            }
            if (seenKeys.has(row.key)) {
              return { error: { code: "23505", message: "duplicate key" } };
            }
            seenKeys.add(row.key);
            return { error: null };
          },
        };
      },
    };
    const verifier = () => ({ type: "email.delivered", data: { email_id: "em_dedup" } });
    const makeReq = () =>
      new NextRequest("https://devvault.local/api/webhooks/resend", {
        method: "POST",
        headers: {
          "svix-id": "msg_dup_1",
          "svix-timestamp": String(Math.floor(Date.now() / 1000)),
          "svix-signature": "v1,mock",
        },
        body: JSON.stringify({ type: "email.delivered" }),
      });

    const [r1, r2] = await Promise.all([
      handleResendWebhook(makeReq(), { webhookSecret: "whsec_mock", verifier, getAdminSupabase: () => mockAdmin }),
      handleResendWebhook(makeReq(), { webhookSecret: "whsec_mock", verifier, getAdminSupabase: () => mockAdmin }),
    ]);
    assert.strictEqual(r1.status, 200);
    assert.strictEqual(r2.status, 200);
    assert.strictEqual(getEmailOperationalMetrics().webhookDeliveredCount, 1);

    const r3 = await handleResendWebhook(makeReq(), {
      webhookSecret: "whsec_mock",
      verifier,
      getAdminSupabase: () => mockAdmin,
    });
    assert.strictEqual((await r3.json()).deduplicated, true);
    assert.strictEqual(getEmailOperationalMetrics().webhookDeliveredCount, 1);

    // Storage failure returns 503 retryable error and never increments counters
    const failingAdmin = {
      from() {
        return {
          async insert() {
            return { error: { code: "57014", message: "statement timeout" } };
          },
        };
      },
    };
    const errRes = await handleResendWebhook(makeReq(), {
      webhookSecret: "whsec_mock",
      verifier,
      getAdminSupabase: () => failingAdmin,
    });
    assert.strictEqual(errRes.status, 503);
    const failBody = await errRes.json();
    assert.ok(
      failBody.code === "WEBHOOK_TELEMETRY_UNAVAILABLE" ||
        failBody.code === "WEBHOOK_DEDUP_UNAVAILABLE"
    );
    assert.strictEqual(getEmailOperationalMetrics().webhookDeliveredCount, 1);
  });

  it("reply idempotency migration defines nullable idempotency_key and partial unique index", () => {
    const sql = fs.readFileSync(
      path.join(ROOT_DIR, "supabase/migrations/20261225000000_add_beta_feedback_reply_idempotency.sql"),
      "utf8"
    );
    assert.ok(sql.includes("ADD COLUMN IF NOT EXISTS idempotency_key UUID"));
    assert.ok(sql.includes("idx_beta_feedback_replies_idempotency"));
    assert.ok(sql.includes("WHERE idempotency_key IS NOT NULL"));
  });

  it("Admin feedback UI enforces reply idempotencyKey and synchronous double-submit guard", () => {
    const uiSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src/app/admin/feedback/page.tsx"),
      "utf8"
    );
    assert.ok(uiSrc.includes("isReplyingRef"));
    assert.ok(uiSrc.includes("replyIdempotencyRef"));
    assert.ok(uiSrc.includes("crypto.randomUUID()"));
    assert.ok(uiSrc.includes("idempotencyKey"));
  });

  it("never imports resend or @/lib/email in client components", () => {
    const srcRoot = path.join(ROOT_DIR, "src");
    const stack = [srcRoot];
    while (stack.length > 0) {
      const dir = stack.pop();
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
        } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
          const content = fs.readFileSync(full, "utf8");
          if (content.includes('"use client"') || content.includes("'use client'")) {
            assert.ok(!content.includes("@/lib/email"), `Client file imports @/lib/email: ${full}`);
            assert.ok(!content.includes('from "resend"'), `Client file imports resend: ${full}`);
          }
        }
      }
    }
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
