/**
 * DevVault — Beta Testing & Admin Console: Phase 3.3 Verification Suite
 *
 * Covers:
 *   1. POST /api/feedback (auth, eligibility, Zod validation, forged fields,
 *      idempotency, rate limiting, diagnostics sanitization/redaction)
 *   2. POST /api/feedback/[id]/attachments (auth, ownership/IDOR, magic-byte
 *      verification, MIME spoofing, size caps, 3-file limit, concurrent 23514,
 *      Storage upload failure, DB failure + orphan cleanup)
 *   3. HTTP route handlers & Cache-Control: no-store contracts
 */

const assert = require("assert");
const path = require("path");
const { NextRequest } = require("next/server");

const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const CYAN = "\x1b[36m";
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";

let passCount = 0;
let failCount = 0;

const ROOT_DIR = path.resolve(__dirname, "..");

function it(description, fn) {
  try {
    fn();
    console.log(`  ${GREEN}✓${RESET} ${description}`);
    passCount++;
  } catch (err) {
    console.error(`  ${RED}✗${RESET} ${description}`);
    console.error(`    ${RED}${err && err.stack ? err.message : String(err)}${RESET}`);
    failCount++;
  }
}

async function itAsync(description, fn) {
  try {
    await fn();
    console.log(`  ${GREEN}✓${RESET} ${description}`);
    passCount++;
  } catch (err) {
    console.error(`  ${RED}✗${RESET} ${description}`);
    console.error(`    ${RED}${err && err.stack ? err.message : String(err)}${RESET}`);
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
  handleCreateFeedback,
  handleUploadFeedbackAttachment,
  MAX_MULTIPART_CONTENT_LENGTH,
} = jiti("@/lib/beta/feedback-service");
const {
  MAX_FEEDBACK_ATTACHMENT_SIZE,
  sanitizeRouteContext,
  validateAttachmentBinary,
} = jiti("@/lib/beta/feedback-validation");
const { SlidingWindowRateLimiter } = jiti("@/lib/metadata/rate-limiter");
const { registerTelemetrySink } = jiti("@/lib/observability/telemetry");
const feedbackRoute = jiti("@/app/api/feedback/route");
const attachmentRoute = jiti("@/app/api/feedback/[id]/attachments/route");

const VALID_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);
const VALID_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const VALID_WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);

function makeFakeUser(overrides = {}) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    email: "tester@example.com",
    email_confirmed_at: "2026-12-17T00:00:00.000Z",
    user_metadata: {},
    app_metadata: {},
    aud: "authenticated",
    created_at: "2026-12-17T00:00:00.000Z",
    ...overrides,
  };
}

function createMockFeedbackEnv({
  user = null,
  isAdmin = false,
  isBetaTester = false,
  feedbackRows = [],
  attachmentRows = [],
  storageUploadError = null,
  storageRemoveError = null,
  storageRemoveThrows = false,
  attachmentInsertError = null,
} = {}) {
  const uploadedObjects = [];
  const removedObjects = [];

  const serverClient = {
    auth: {
      async getUser() {
        return { data: { user }, error: null };
      },
    },
  };

  const adminClient = {
    storage: {
      from(bucket) {
        assert.strictEqual(bucket, "feedback-attachments");
        return {
          async upload(storagePath, bytes, options) {
            if (storageUploadError) {
              return { data: null, error: storageUploadError };
            }
            uploadedObjects.push({ storagePath, bytes, options });
            return { data: { path: storagePath }, error: null };
          },
          async remove(paths) {
            if (storageRemoveThrows) {
              throw new Error("storage remove network failure");
            }
            removedObjects.push(...paths);
            if (storageRemoveError) {
              return { data: null, error: storageRemoveError };
            }
            return { data: paths, error: null };
          },
        };
      },
    },
    from(table) {
      if (table === "user_roles") {
        const filters = {};
        const builder = {
          select() {
            return builder;
          },
          eq(col, val) {
            filters[col] = val;
            return builder;
          },
          async maybeSingle() {
            if (isAdmin && user && filters.user_id === user.id) {
              return { data: { user_id: user.id, role: "admin" }, error: null };
            }
            return { data: null, error: null };
          },
        };
        return builder;
      }

      if (table === "beta_testers") {
        const filters = {};
        const builder = {
          select() {
            return builder;
          },
          eq(col, val) {
            filters[col] = val;
            return builder;
          },
          async maybeSingle() {
            if (isBetaTester && user && filters.user_id === user.id) {
              return {
                data: {
                  id: "22222222-2222-4222-8222-222222222222",
                  user_id: user.id,
                  status: "active",
                  normalized_email: user.email,
                },
                error: null,
              };
            }
            return { data: null, error: null };
          },
        };
        return builder;
      }

      if (table === "beta_feedback") {
        let mode = "select";
        let insertPayload = null;
        const filters = {};
        const builder = {
          select() {
            return builder;
          },
          insert(payload) {
            mode = "insert";
            insertPayload = payload;
            return builder;
          },
          eq(col, val) {
            filters[col] = val;
            return builder;
          },
          async maybeSingle() {
            const match = feedbackRows.find((r) =>
              Object.entries(filters).every(([k, v]) => r[k] === v)
            );
            return { data: match || null, error: null };
          },
          async single() {
            if (mode === "insert") {
              if (insertPayload.idempotency_key) {
                const dup = feedbackRows.find(
                  (r) =>
                    r.user_id === insertPayload.user_id &&
                    r.idempotency_key === insertPayload.idempotency_key
                );
                if (dup) {
                  return {
                    data: null,
                    error: { code: "23505", message: "duplicate key value" },
                  };
                }
              }
              const row = {
                id: `33333333-3333-4333-8333-${String(
                  feedbackRows.length + 1
                ).padStart(12, "0")}`,
                ...insertPayload,
                admin_notes: null,
                triaged_by: null,
                triaged_at: null,
                resolved_at: null,
                created_at: "2026-12-18T00:00:00.000Z",
                updated_at: "2026-12-18T00:00:00.000Z",
              };
              feedbackRows.push(row);
              return { data: row, error: null };
            }
            return { data: null, error: null };
          },
        };
        return builder;
      }

      if (table === "beta_feedback_attachments") {
        let mode = "select";
        let isCountHead = false;
        let insertPayload = null;
        const filters = {};
        const builder = {
          select(_cols, opts) {
            if (opts && opts.count === "exact" && opts.head === true) {
              isCountHead = true;
            }
            return builder;
          },
          insert(payload) {
            mode = "insert";
            insertPayload = payload;
            return builder;
          },
          eq(col, val) {
            filters[col] = val;
            if (isCountHead) {
              const count = attachmentRows.filter((r) =>
                Object.entries(filters).every(([k, v]) => r[k] === v)
              ).length;
              return Promise.resolve({ count, error: null });
            }
            return builder;
          },
          async single() {
            if (mode === "insert") {
              if (attachmentInsertError) {
                return { data: null, error: attachmentInsertError };
              }
              const existingCount = attachmentRows.filter(
                (r) => r.feedback_id === insertPayload.feedback_id
              ).length;
              if (existingCount >= 3) {
                return {
                  data: null,
                  error: {
                    code: "23514",
                    message:
                      "Maximum of 3 screenshot attachments allowed per feedback report.",
                  },
                };
              }
              const row = {
                id: `44444444-4444-4444-8444-${String(
                  attachmentRows.length + 1
                ).padStart(12, "0")}`,
                ...insertPayload,
                created_at: "2026-12-18T00:00:00.000Z",
              };
              attachmentRows.push(row);
              return { data: row, error: null };
            }
            return { data: null, error: null };
          },
        };
        return builder;
      }

      throw new Error(`Unexpected table: ${table}`);
    },
  };

  return {
    serverClient,
    adminClient,
    feedbackRows,
    attachmentRows,
    uploadedObjects,
    removedObjects,
  };
}

function makeJsonRequest(body) {
  return new NextRequest("https://devvault.local/api/feedback", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function makeUploadRequest(feedbackId, bytes, fileName, mimeType) {
  const form = new FormData();
  const blob = new Blob([bytes], { type: mimeType });
  form.set("file", blob, fileName);
  return new NextRequest(
    `https://devvault.local/api/feedback/${feedbackId}/attachments`,
    {
      method: "POST",
      body: form,
    }
  );
}

async function main() {
  console.log(`\n${BOLD}${CYAN}DevVault Beta Phase 3.3 Verification Suite${RESET}\n`);

  console.log(`${BOLD}[1] Route Contracts & Validation Helpers${RESET}`);
  it("feedback and attachment routes export nodejs runtime, force-dynamic, and POST", () => {
    assert.strictEqual(feedbackRoute.runtime, "nodejs");
    assert.strictEqual(feedbackRoute.dynamic, "force-dynamic");
    assert.strictEqual(typeof feedbackRoute.POST, "function");
    assert.strictEqual(attachmentRoute.runtime, "nodejs");
    assert.strictEqual(attachmentRoute.dynamic, "force-dynamic");
    assert.strictEqual(typeof attachmentRoute.POST, "function");
  });

  it("sanitizeRouteContext accepts safe routes/HTTP URLs and rejects unsafe schemes/credentials", () => {
    assert.strictEqual(sanitizeRouteContext("/library"), "/library");
    assert.strictEqual(
      sanitizeRouteContext("/settings/profile"),
      "/settings/profile"
    );
    assert.strictEqual(
      sanitizeRouteContext("https://example.com/library?token=secret#section"),
      "/library"
    );
    assert.strictEqual(sanitizeRouteContext("settings?tab=profile"), "settings");

    // Unsafe schemes, credentials, malformed URLs, and encoded schemes
    assert.strictEqual(sanitizeRouteContext("javascript:alert(1)"), null);
    assert.strictEqual(sanitizeRouteContext("data:text/html,<script>1</script>"), null);
    assert.strictEqual(sanitizeRouteContext("file:///etc/passwd"), null);
    assert.strictEqual(sanitizeRouteContext("user:pass@host/path"), null);
    assert.strictEqual(
      sanitizeRouteContext("https://user:pass@example.com/library"),
      null
    );
    assert.strictEqual(sanitizeRouteContext("javascript%3aalert(1)"), null);
    assert.strictEqual(sanitizeRouteContext("https://[invalid-url"), null);
    assert.strictEqual(sanitizeRouteContext("%E0%A4%A"), null);
  });

  it("validateAttachmentBinary accepts valid JPEG, PNG, WebP and rejects SVG/spoof/empty", () => {
    assert.strictEqual(
      validateAttachmentBinary(VALID_JPEG, "image/jpeg", "shot.jpg").ok,
      true
    );
    assert.strictEqual(
      validateAttachmentBinary(VALID_PNG, "image/png", "shot.png").ok,
      true
    );
    assert.strictEqual(
      validateAttachmentBinary(VALID_WEBP, "image/webp", "shot.webp").ok,
      true
    );
    const svgBytes = new TextEncoder().encode("<svg><script>alert(1)</script></svg>");
    const spoofRes = validateAttachmentBinary(svgBytes, "image/png", "evil.png");
    assert.strictEqual(spoofRes.ok, false);
    assert.strictEqual(spoofRes.code, "INVALID_ATTACHMENT");
    const svgDeclRes = validateAttachmentBinary(svgBytes, "image/svg+xml", "evil.svg");
    assert.strictEqual(svgDeclRes.ok, false);
    assert.strictEqual(svgDeclRes.code, "UNSUPPORTED_MEDIA_TYPE");
  });

  console.log(`\n${BOLD}[2] POST /api/feedback Endpoint${RESET}`);
  await itAsync("unauthenticated request returns 401 with Cache-Control: no-store", async () => {
    const env = createMockFeedbackEnv({ user: null });
    const res = await handleCreateFeedback(
      makeJsonRequest({
        title: "Bug title",
        description: "Detailed bug description here.",
        category: "bug",
      }),
      {
        getServerSupabase: async () => env.serverClient,
        getAdminSupabase: () => env.adminClient,
      }
    );
    assert.strictEqual(res.status, 401);
    assert.strictEqual(res.headers.get("cache-control"), "no-store");
  });

  await itAsync("ineligible ordinary user returns 403 BETA_ACCESS_REQUIRED", async () => {
    const env = createMockFeedbackEnv({
      user: makeFakeUser(),
      isBetaTester: false,
      isAdmin: false,
    });
    const res = await handleCreateFeedback(
      makeJsonRequest({
        title: "Bug title",
        description: "Detailed bug description here.",
        category: "bug",
      }),
      {
        getServerSupabase: async () => env.serverClient,
        getAdminSupabase: () => env.adminClient,
      }
    );
    assert.strictEqual(res.status, 403);
  });

  await itAsync("active beta tester creates feedback with server-derived user_id & beta_tester_id", async () => {
    const user = makeFakeUser();
    const env = createMockFeedbackEnv({
      user,
      isBetaTester: true,
    });
    const res = await handleCreateFeedback(
      makeJsonRequest({
        title: "Sync toast overlaps mobile nav",
        description: "On 390px viewport the sync toast overlaps the bottom bar.",
        category: "ux",
        severity: "high",
        diagnostics: {
          appVersion: "1.0.0",
          routeContext: "https://devvault-nine.vercel.app/library?q=react#top",
          viewport: "390x844",
          browserInfo: "Chrome Bearer eyJhbGciOiJIUzI1NiJ9.payload123.sig123",
          isOnline: true,
          syncStatus: "synced",
        },
      }),
      {
        getServerSupabase: async () => env.serverClient,
        getAdminSupabase: () => env.adminClient,
        feedbackRateLimiter: new SlidingWindowRateLimiter(10, 60000),
      }
    );
    assert.strictEqual(res.status, 201);
    assert.strictEqual(res.headers.get("cache-control"), "no-store");
    const body = await res.json();
    assert.strictEqual(body.deduplicated, false);
    assert.strictEqual(body.feedback.route_context, "/library");
    assert.ok(!body.feedback.browser_info.includes("eyJhbGci"));
    assert.strictEqual(body.feedback.admin_notes, undefined);
    assert.strictEqual(
      env.feedbackRows[0].beta_tester_id,
      "22222222-2222-4222-8222-222222222222"
    );
  });

  await itAsync("administrator without beta_testers row can submit feedback (201)", async () => {
    const env = createMockFeedbackEnv({
      user: makeFakeUser(),
      isAdmin: true,
      isBetaTester: false,
    });
    const res = await handleCreateFeedback(
      makeJsonRequest({
        title: "Admin test report",
        description: "Verifying admin feedback submission path.",
        category: "other",
        severity: "low",
      }),
      {
        getServerSupabase: async () => env.serverClient,
        getAdminSupabase: () => env.adminClient,
        feedbackRateLimiter: new SlidingWindowRateLimiter(10, 60000),
      }
    );
    assert.strictEqual(res.status, 201);
  });

  await itAsync("answers before any email goes out and keeps the person's own category", async () => {
    const env = createMockFeedbackEnv({ user: makeFakeUser(), isBetaTester: true });
    const later = [];
    const deps = {
      getServerSupabase: async () => env.serverClient,
      getAdminSupabase: () => env.adminClient,
      rateLimiter: new SlidingWindowRateLimiter(10, 60000),
      runAfterResponse: (task) => {
        later.push(task);
      },
    };
    const own = { title: "Shortcuts", description: "A key to open the library.", category: "other" };
    const res = await handleCreateFeedback(makeJsonRequest({ ...own, customCategory: "  Keyboard   shortcuts " }), deps);
    assert.strictEqual(res.status, 201);
    assert.strictEqual(later.length, 1);
    assert.ok(env.feedbackRows.some((row) => row.custom_category === "Keyboard shortcuts"));

    for (const extra of [
      { customCategory: "x" },
      { customCategory: "y".repeat(201) },
      { customCategory: "Colours", category: "bug" },
    ]) {
      const bad = await handleCreateFeedback(makeJsonRequest({ ...own, ...extra }), deps);
      assert.strictEqual(bad.status, 400);
    }
    for (const category of ["account", "sync", "mobile", "content"]) {
      const ok = await handleCreateFeedback(makeJsonRequest({ ...own, category }), deps);
      assert.strictEqual(ok.status, 201, category);
    }
  });

  await itAsync("the database change allows exactly the categories the form offers", async () => {
    const fs = require("fs");
    const { FEEDBACK_CATEGORIES, MAX_CUSTOM_CATEGORY } = jiti("@/lib/beta/feedback-categories");
    const sql = fs.readFileSync(
      path.join(ROOT_DIR, "supabase/migrations/20270101000000_add_feedback_categories.sql"),
      "utf8"
    );
    const allowed = sql.split("CHECK (category IN (")[1].split("))")[0].match(/'([a-z]+)'/g).map((x) => x.slice(1, -1));
    assert.deepStrictEqual(allowed, [...FEEDBACK_CATEGORIES]);
    assert.ok(sql.includes(`BETWEEN 2 AND ${MAX_CUSTOM_CATEGORY}`));
  });

  await itAsync("rejects invalid title, description, category, severity, and forged fields (400)", async () => {
    const env = createMockFeedbackEnv({
      user: makeFakeUser(),
      isBetaTester: true,
    });
    const deps = {
      getServerSupabase: async () => env.serverClient,
      getAdminSupabase: () => env.adminClient,
      feedbackRateLimiter: new SlidingWindowRateLimiter(20, 60000),
    };

    const shortTitle = await handleCreateFeedback(
      makeJsonRequest({ title: "Hi", description: "Valid description 1234", category: "bug" }),
      deps
    );
    assert.strictEqual(shortTitle.status, 400);

    const shortDesc = await handleCreateFeedback(
      makeJsonRequest({ title: "Valid title", description: "Too short", category: "bug" }),
      deps
    );
    assert.strictEqual(shortDesc.status, 400);

    const badCat = await handleCreateFeedback(
      makeJsonRequest({
        title: "Valid title",
        description: "Valid description 1234",
        category: "invalid_cat",
      }),
      deps
    );
    assert.strictEqual(badCat.status, 400);

    const forgedField = await handleCreateFeedback(
      makeJsonRequest({
        title: "Valid title",
        description: "Valid description 1234",
        category: "bug",
        status: "resolved",
        admin_notes: "forged",
      }),
      deps
    );
    assert.strictEqual(forgedField.status, 400);

    for (const unsafeRoute of [
      "javascript:alert(1)",
      "data:text/html,hi",
      "file:///etc/passwd",
      "user:pass@host/path",
      "javascript%3aalert(1)",
    ]) {
      const badRoute = await handleCreateFeedback(
        makeJsonRequest({
          title: "Valid title",
          description: "Valid description 1234",
          category: "bug",
          diagnostics: { routeContext: unsafeRoute },
        }),
        deps
      );
      assert.strictEqual(
        badRoute.status,
        400,
        `Expected 400 for unsafe routeContext: ${unsafeRoute}`
      );
    }
  });

  await itAsync("handles idempotency_key deduplication (sequential and concurrent)", async () => {
    const env = createMockFeedbackEnv({
      user: makeFakeUser(),
      isBetaTester: true,
    });
    const deps = {
      getServerSupabase: async () => env.serverClient,
      getAdminSupabase: () => env.adminClient,
      feedbackRateLimiter: new SlidingWindowRateLimiter(10, 60000),
    };
    const payload = {
      title: "Idempotent report",
      description: "Testing duplicate click submission safety.",
      category: "bug",
      idempotencyKey: "55555555-5555-4555-8555-555555555555",
    };

    const [r1, r2] = await Promise.all([
      handleCreateFeedback(makeJsonRequest(payload), deps),
      handleCreateFeedback(makeJsonRequest(payload), deps),
    ]);
    const statuses = [r1.status, r2.status].sort();
    assert.deepStrictEqual(statuses, [200, 201]);
    assert.strictEqual(env.feedbackRows.length, 1);

    const third = await handleCreateFeedback(makeJsonRequest(payload), deps);
    assert.strictEqual(third.status, 200);
    const thirdBody = await third.json();
    assert.strictEqual(thirdBody.deduplicated, true);
    assert.strictEqual(env.feedbackRows.length, 1);
  });

  await itAsync("enforces rate limiting (429 with Retry-After)", async () => {
    const env = createMockFeedbackEnv({
      user: makeFakeUser(),
      isBetaTester: true,
    });
    const limiter = new SlidingWindowRateLimiter(1, 60000);
    const deps = {
      getServerSupabase: async () => env.serverClient,
      getAdminSupabase: () => env.adminClient,
      feedbackRateLimiter: limiter,
    };
    const first = await handleCreateFeedback(
      makeJsonRequest({
        title: "First report",
        description: "First valid report body.",
        category: "bug",
      }),
      deps
    );
    assert.strictEqual(first.status, 201);

    const second = await handleCreateFeedback(
      makeJsonRequest({
        title: "Second report",
        description: "Second valid report body.",
        category: "bug",
      }),
      deps
    );
    assert.strictEqual(second.status, 429);
    assert.ok(second.headers.get("retry-after"));
  });

  console.log(`\n${BOLD}[3] POST /api/feedback/[id]/attachments Endpoint${RESET}`);
  const feedbackId = "33333333-3333-4333-8333-000000000001";

  await itAsync("rejects nonexistent feedback (404) and cross-user access even by admin (403)", async () => {
    const adminUser = makeFakeUser({
      id: "99999999-9999-4999-8999-999999999999",
    });
    const env = createMockFeedbackEnv({
      user: adminUser,
      isAdmin: true,
      feedbackRows: [
        {
          id: feedbackId,
          user_id: "11111111-1111-4111-8111-111111111111",
        },
      ],
    });
    const deps = {
      getServerSupabase: async () => env.serverClient,
      getAdminSupabase: () => env.adminClient,
      attachmentRateLimiter: new SlidingWindowRateLimiter(10, 60000),
    };

    const notFound = await handleUploadFeedbackAttachment(
      makeUploadRequest(
        "66666666-6666-4666-8666-666666666666",
        VALID_PNG,
        "a.png",
        "image/png"
      ),
      "66666666-6666-4666-8666-666666666666",
      deps
    );
    assert.strictEqual(notFound.status, 404);

    const crossUser = await handleUploadFeedbackAttachment(
      makeUploadRequest(feedbackId, VALID_PNG, "a.png", "image/png"),
      feedbackId,
      deps
    );
    assert.strictEqual(crossUser.status, 403);
  });

  await itAsync("uploads valid JPEG, PNG, WebP with unpredictable paths and blocks 4th attachment (409)", async () => {
    const user = makeFakeUser();
    const env = createMockFeedbackEnv({
      user,
      isBetaTester: true,
      feedbackRows: [{ id: feedbackId, user_id: user.id }],
    });
    const deps = {
      getServerSupabase: async () => env.serverClient,
      getAdminSupabase: () => env.adminClient,
      attachmentRateLimiter: new SlidingWindowRateLimiter(10, 60000),
    };

    const r1 = await handleUploadFeedbackAttachment(
      makeUploadRequest(feedbackId, VALID_JPEG, "../../secret.jpg", "image/jpeg"),
      feedbackId,
      deps
    );
    assert.strictEqual(r1.status, 201);
    assert.ok(
      env.uploadedObjects[0].storagePath.startsWith(`${user.id}/${feedbackId}/`)
    );
    assert.ok(!env.uploadedObjects[0].storagePath.includes("secret"));

    const r2 = await handleUploadFeedbackAttachment(
      makeUploadRequest(feedbackId, VALID_PNG, "screen2.png", "image/png"),
      feedbackId,
      deps
    );
    assert.strictEqual(r2.status, 201);

    const r3 = await handleUploadFeedbackAttachment(
      makeUploadRequest(feedbackId, VALID_WEBP, "screen3.webp", "image/webp"),
      feedbackId,
      deps
    );
    assert.strictEqual(r3.status, 201);

    const r4 = await handleUploadFeedbackAttachment(
      makeUploadRequest(feedbackId, VALID_PNG, "screen4.png", "image/png"),
      feedbackId,
      deps
    );
    assert.strictEqual(r4.status, 409);
  });

  await itAsync("concurrent 4th attachment attempt when 2 exist allows only 1 (201 + 409)", async () => {
    const user = makeFakeUser();
    const env = createMockFeedbackEnv({
      user,
      isBetaTester: true,
      feedbackRows: [{ id: feedbackId, user_id: user.id }],
      attachmentRows: [
        { id: "att-1", feedback_id: feedbackId, user_id: user.id },
        { id: "att-2", feedback_id: feedbackId, user_id: user.id },
      ],
    });
    const deps = {
      getServerSupabase: async () => env.serverClient,
      getAdminSupabase: () => env.adminClient,
      attachmentRateLimiter: new SlidingWindowRateLimiter(10, 60000),
    };

    const [c1, c2] = await Promise.all([
      handleUploadFeedbackAttachment(
        makeUploadRequest(feedbackId, VALID_PNG, "c1.png", "image/png"),
        feedbackId,
        deps
      ),
      handleUploadFeedbackAttachment(
        makeUploadRequest(feedbackId, VALID_PNG, "c2.png", "image/png"),
        feedbackId,
        deps
      ),
    ]);
    assert.deepStrictEqual([c1.status, c2.status].sort(), [201, 409]);
    assert.strictEqual(env.attachmentRows.length, 3);
  });

  await itAsync("rejects oversized Content-Length header, oversized file, truncated image, and MIME spoofing", async () => {
    const user = makeFakeUser();
    const env = createMockFeedbackEnv({
      user,
      isBetaTester: true,
      feedbackRows: [{ id: feedbackId, user_id: user.id }],
    });
    const deps = {
      getServerSupabase: async () => env.serverClient,
      getAdminSupabase: () => env.adminClient,
      attachmentRateLimiter: new SlidingWindowRateLimiter(10, 60000),
    };

    assert.strictEqual(MAX_FEEDBACK_ATTACHMENT_SIZE, 4 * 1024 * 1024);
    assert.strictEqual(MAX_MULTIPART_CONTENT_LENGTH, 4 * 1024 * 1024 + 256 * 1024);

    const oversizedHeaderReq = new NextRequest(
      `https://devvault.local/api/feedback/${feedbackId}/attachments`,
      {
        method: "POST",
        headers: {
          "content-type": "multipart/form-data; boundary=----test",
          "content-length": String(MAX_MULTIPART_CONTENT_LENGTH + 1),
        },
        body: "not-parsed",
      }
    );
    const rHeader = await handleUploadFeedbackAttachment(
      oversizedHeaderReq,
      feedbackId,
      deps
    );
    assert.strictEqual(rHeader.status, 413);

    const exactFourMiB = new Uint8Array(MAX_FEEDBACK_ATTACHMENT_SIZE);
    exactFourMiB.set(VALID_PNG, 0);
    const rExact = await handleUploadFeedbackAttachment(
      makeUploadRequest(feedbackId, exactFourMiB, "exact-4mib.png", "image/png"),
      feedbackId,
      deps
    );
    assert.strictEqual(rExact.status, 201);

    const big = new Uint8Array(MAX_FEEDBACK_ATTACHMENT_SIZE + 1);
    big.set(VALID_PNG, 0);
    const rBig = await handleUploadFeedbackAttachment(
      makeUploadRequest(feedbackId, big, "huge.png", "image/png"),
      feedbackId,
      deps
    );
    assert.strictEqual(rBig.status, 413);
    assert.strictEqual(env.uploadedObjects.length, 1);
    assert.strictEqual(env.attachmentRows.length, 1);

    const truncated = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    const rTrunc = await handleUploadFeedbackAttachment(
      makeUploadRequest(feedbackId, truncated, "trunc.jpg", "image/jpeg"),
      feedbackId,
      deps
    );
    assert.strictEqual(rTrunc.status, 400);

    const spoof = new TextEncoder().encode("<html>not an image</html>");
    const rSpoof = await handleUploadFeedbackAttachment(
      makeUploadRequest(feedbackId, spoof, "evil.png", "image/png"),
      feedbackId,
      deps
    );
    assert.strictEqual(rSpoof.status, 400);
  });

  await itAsync("handles Storage cleanup returning { error } and throwing without masking primary error", async () => {
    const user = makeFakeUser();
    const capturedEvents = [];
    registerTelemetrySink({
      captureEvent(record) {
        capturedEvents.push(record);
      },
    });

    try {
      const envRemoveErr = createMockFeedbackEnv({
        user,
        isBetaTester: true,
        feedbackRows: [{ id: feedbackId, user_id: user.id }],
        attachmentInsertError: { code: "50000", message: "db failure" },
        storageRemoveError: { message: "storage remove failed" },
      });
      const rRemoveErr = await handleUploadFeedbackAttachment(
        makeUploadRequest(feedbackId, VALID_PNG, "a.png", "image/png"),
        feedbackId,
        {
          getServerSupabase: async () => envRemoveErr.serverClient,
          getAdminSupabase: () => envRemoveErr.adminClient,
          attachmentRateLimiter: new SlidingWindowRateLimiter(10, 60000),
        }
      );
      assert.strictEqual(rRemoveErr.status, 503);

      const envRemoveThrow = createMockFeedbackEnv({
        user,
        isBetaTester: true,
        feedbackRows: [{ id: feedbackId, user_id: user.id }],
        attachmentInsertError: { code: "50000", message: "db failure" },
        storageRemoveThrows: true,
      });
      const rRemoveThrow = await handleUploadFeedbackAttachment(
        makeUploadRequest(feedbackId, VALID_PNG, "b.png", "image/png"),
        feedbackId,
        {
          getServerSupabase: async () => envRemoveThrow.serverClient,
          getAdminSupabase: () => envRemoveThrow.adminClient,
          attachmentRateLimiter: new SlidingWindowRateLimiter(10, 60000),
        }
      );
      assert.strictEqual(rRemoveThrow.status, 503);

      const cleanupEvents = capturedEvents.filter(
        (e) => e.event === "feedback.attachment.cleanup_failed"
      );
      assert.strictEqual(cleanupEvents.length, 2);
    } finally {
      registerTelemetrySink(null);
    }
  });

  await itAsync("handles Storage upload failure (503) and cleans up Storage on DB insert failure", async () => {
    const user = makeFakeUser();

    const envStorageFail = createMockFeedbackEnv({
      user,
      isBetaTester: true,
      feedbackRows: [{ id: feedbackId, user_id: user.id }],
      storageUploadError: { message: "bucket quota internal" },
    });
    const rStorageFail = await handleUploadFeedbackAttachment(
      makeUploadRequest(feedbackId, VALID_PNG, "a.png", "image/png"),
      feedbackId,
      {
        getServerSupabase: async () => envStorageFail.serverClient,
        getAdminSupabase: () => envStorageFail.adminClient,
        attachmentRateLimiter: new SlidingWindowRateLimiter(10, 60000),
      }
    );
    assert.strictEqual(rStorageFail.status, 503);
    assert.strictEqual(envStorageFail.attachmentRows.length, 0);

    const envDbFail = createMockFeedbackEnv({
      user,
      isBetaTester: true,
      feedbackRows: [{ id: feedbackId, user_id: user.id }],
      attachmentInsertError: { code: "23514", message: "limit reached" },
    });
    const rDbFail = await handleUploadFeedbackAttachment(
      makeUploadRequest(feedbackId, VALID_PNG, "a.png", "image/png"),
      feedbackId,
      {
        getServerSupabase: async () => envDbFail.serverClient,
        getAdminSupabase: () => envDbFail.adminClient,
        attachmentRateLimiter: new SlidingWindowRateLimiter(10, 60000),
      }
    );
    assert.strictEqual(rDbFail.status, 409);
    assert.strictEqual(envDbFail.uploadedObjects.length, 1);
    assert.strictEqual(envDbFail.removedObjects.length, 1);
    assert.strictEqual(
      envDbFail.removedObjects[0],
      envDbFail.uploadedObjects[0].storagePath
    );
  });

  console.log(
    `\n${BOLD}Summary:${RESET} ${GREEN}${passCount} passed${RESET}, ${
      failCount > 0 ? RED : GREEN
    }${failCount} failed${RESET}\n`
  );

  if (failCount > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
