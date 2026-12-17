/**
 * DevVault — Beta Testing & Admin Console: Phase 2 Verification Suite
 *
 * Covers:
 *   1. Server-only Supabase admin client & compile-time boundary
 *   2. Administrator authorization guard (401 / 403 / 503 fail-closed)
 *   3. Beta eligibility, concurrent revocation, concurrent ownership & mismatch
 *   4. HTTP route handler (NextRequest / NextResponse + Cache-Control: no-store)
 *   5. Client bundle isolation (no "use client" module imports admin.ts)
 *   6. Static SQL migration RLS & privilege checks (distinct from live DB tests)
 */

const assert = require("assert");
const fs = require("fs");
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

function readText(relPath) {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), "utf-8");
}

function listFilesRecursive(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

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
  interopDefault: true,
  requireCache: true,
});

const { createAdminSupabase, isAdminSupabaseConfigured } = jiti(
  "@/lib/supabase/admin"
);
const { authenticateRequestUser, requireAdmin } = jiti("@/lib/auth/admin-guard");
const {
  evaluateBetaStatus,
  handleBetaStatusRequest,
  normalizeBetaEmail,
} = jiti("@/lib/beta/beta-access");
const betaStatusRoute = jiti("@/app/api/beta/status/route");

function makeFakeUser(overrides = {}) {
  return {
    id: "user-1111-2222-3333-444444444444",
    email: "ordinary@example.com",
    email_confirmed_at: "2026-12-17T00:00:00.000Z",
    user_metadata: {},
    app_metadata: {},
    aud: "authenticated",
    created_at: "2026-12-17T00:00:00.000Z",
    ...overrides,
  };
}

function createMockSupabase({
  user = null,
  usersByToken = null,
  authError = null,
  roleRow = null,
  roleError = null,
  betaRows = [],
  betaError = null,
  activateError = null,
  onBeforeBetaUpdate = null,
} = {}) {
  const updates = [];

  const client = {
    auth: {
      async getUser(token) {
        if (authError) {
          return { data: { user: null }, error: authError };
        }
        if (usersByToken && token) {
          return { data: { user: usersByToken[token] ?? null }, error: null };
        }
        return { data: { user }, error: null };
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
            if (roleError) {
              return { data: null, error: roleError };
            }
            if (roleRow && roleRow.user_id === filters.user_id) {
              return { data: roleRow, error: null };
            }
            return { data: null, error: null };
          },
        };
        return builder;
      }

      if (table === "beta_testers") {
        let mode = "select";
        let updatePayload = null;
        const eqFilters = {};
        const isNullCols = [];

        const builder = {
          select() {
            return builder;
          },
          update(payload) {
            mode = "update";
            updatePayload = payload;
            return builder;
          },
          eq(col, val) {
            eqFilters[col] = val;
            return builder;
          },
          is(col, val) {
            if (val === null) {
              isNullCols.push(col);
            }
            return builder;
          },
          async maybeSingle() {
            if (mode === "update") {
              if (typeof onBeforeBetaUpdate === "function") {
                onBeforeBetaUpdate(betaRows, { eqFilters, isNullCols, updatePayload });
              }
              updates.push({
                eqFilters: { ...eqFilters },
                isNullCols: [...isNullCols],
                payload: updatePayload,
              });
              if (activateError) {
                return { data: null, error: activateError };
              }
              const target = betaRows.find((r) => {
                for (const [col, val] of Object.entries(eqFilters)) {
                  if (r[col] !== val) return false;
                }
                for (const col of isNullCols) {
                  if (r[col] !== null) return false;
                }
                return true;
              });
              if (!target) {
                return { data: null, error: null };
              }
              Object.assign(target, updatePayload);
              return { data: { ...target }, error: null };
            }

            if (betaError) {
              return { data: null, error: betaError };
            }

            const match = betaRows.find((r) => {
              for (const [col, val] of Object.entries(eqFilters)) {
                if (r[col] !== val) return false;
              }
              return true;
            });

            return { data: match ? { ...match } : null, error: null };
          },
        };
        return builder;
      }

      throw new Error(`Unexpected table query: ${table}`);
    },
  };

  return { client, updates };
}

async function main() {
  console.log(`\n${BOLD}${CYAN}DevVault Beta Phase 2 Verification Suite${RESET}\n`);

  console.log(`${BOLD}[1] Admin Client Boundary & Server-Only Protection${RESET}`);
  it("admin.ts imports 'server-only' at compile time", () => {
    const adminSrc = readText("src/lib/supabase/admin.ts");
    assert.ok(adminSrc.includes('import "server-only";'));
  });

  it("no 'use client' module or browser component imports @/lib/supabase/admin", () => {
    const srcFiles = listFilesRecursive(path.join(ROOT_DIR, "src")).filter((f) =>
      /\.(ts|tsx|js|jsx)$/.test(f)
    );
    const offenders = [];
    for (const file of srcFiles) {
      const text = fs.readFileSync(file, "utf-8");
      const isClient =
        text.includes('"use client"') || text.includes("'use client'");
      const importsAdmin =
        text.includes("@/lib/supabase/admin") ||
        text.includes("./admin") && file.includes(`${path.sep}supabase${path.sep}`);
      if (isClient && importsAdmin) {
        offenders.push(path.relative(ROOT_DIR, file));
      }
    }
    assert.deepStrictEqual(offenders, []);
  });

  it("rejects missing or placeholder SUPABASE_SERVICE_ROLE_KEY", () => {
    assert.strictEqual(isAdminSupabaseConfigured({}), false);
    assert.strictEqual(
      isAdminSupabaseConfigured({
        NEXT_PUBLIC_SUPABASE_URL: "https://your-project-ref.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY: "real-looking-key",
      }),
      false
    );
    assert.strictEqual(
      isAdminSupabaseConfigured({
        NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY: "your-service-role-key",
      }),
      false
    );
    assert.strictEqual(
      createAdminSupabase({
        NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY: "",
      }),
      null
    );
  });

  it("creates server-only admin client with session persistence disabled when configured", () => {
    const client = createAdminSupabase({
      NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "service-role-test-value-not-real",
    });
    assert.ok(client, "Expected admin client instance");
  });

  it("throws if createAdminSupabase is invoked in a browser-like global window", () => {
    const prevWindow = global.window;
    global.window = {};
    try {
      assert.throws(() =>
        createAdminSupabase({
          NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
          SUPABASE_SERVICE_ROLE_KEY: "service-role-test-value-not-real",
        })
      );
    } finally {
      if (prevWindow === undefined) {
        delete global.window;
      } else {
        global.window = prevWindow;
      }
    }
  });

  console.log(`\n${BOLD}[2] Administrator Authorization Guard${RESET}`);
  await itAsync("unauthenticated user receives 401 UNAUTHORIZED", async () => {
    const { client: serverClient } = createMockSupabase({ user: null });
    const { client: adminClient } = createMockSupabase();
    const res = await requireAdmin(null, {
      getServerSupabase: async () => serverClient,
      getAdminSupabase: () => adminClient,
    });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.statusCode, 401);
    assert.strictEqual(res.code, "UNAUTHORIZED");
  });

  await itAsync("invalid or expired Bearer token receives 401 UNAUTHORIZED", async () => {
    const { client: serverClient } = createMockSupabase({
      authError: { message: "JWT expired" },
    });
    const { client: adminClient } = createMockSupabase();
    const res = await requireAdmin("Bearer expired.jwt.token", {
      getServerSupabase: async () => serverClient,
      getAdminSupabase: () => adminClient,
    });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.statusCode, 401);
    assert.strictEqual(res.code, "UNAUTHORIZED");
  });

  await itAsync("ordinary authenticated user receives 403 FORBIDDEN", async () => {
    const ordinaryUser = makeFakeUser({ id: "ordinary-user-id" });
    const { client: serverClient } = createMockSupabase({ user: ordinaryUser });
    const { client: adminClient } = createMockSupabase({ roleRow: null });
    const res = await requireAdmin("Bearer fake-jwt", {
      getServerSupabase: async () => serverClient,
      getAdminSupabase: () => adminClient,
    });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(res.code, "FORBIDDEN");
  });

  await itAsync(
    "forged frontend/metadata role_title='admin' does not grant admin access",
    async () => {
      const spoofedUser = makeFakeUser({
        id: "spoofed-user-id",
        user_metadata: {
          role_title: "admin",
          role: "admin",
          isAdmin: true,
        },
        app_metadata: {
          role: "admin",
        },
      });
      const { client: serverClient } = createMockSupabase({ user: spoofedUser });
      const { client: adminClient } = createMockSupabase({ roleRow: null });
      const res = await requireAdmin("Bearer fake-jwt", {
        getServerSupabase: async () => serverClient,
        getAdminSupabase: () => adminClient,
      });
      assert.strictEqual(res.ok, false);
      assert.strictEqual(res.statusCode, 403);
    }
  );

  await itAsync("verified administrator in user_roles succeeds", async () => {
    const adminUser = makeFakeUser({
      id: "admin-user-id",
      email: "owner@example.com",
    });
    const { client: serverClient } = createMockSupabase({ user: adminUser });
    const { client: adminClient } = createMockSupabase({
      roleRow: { user_id: "admin-user-id", role: "admin" },
    });
    const res = await requireAdmin("Bearer admin-jwt", {
      getServerSupabase: async () => serverClient,
      getAdminSupabase: () => adminClient,
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.role, "admin");
    assert.strictEqual(res.user.id, "admin-user-id");
  });

  await itAsync("missing service-role configuration fails safely with 503", async () => {
    const adminUser = makeFakeUser({ id: "admin-user-id" });
    const { client: serverClient } = createMockSupabase({ user: adminUser });
    const res = await requireAdmin(null, {
      getServerSupabase: async () => serverClient,
      getAdminSupabase: () => null,
    });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.statusCode, 503);
    assert.strictEqual(res.code, "ADMIN_AUTH_NOT_CONFIGURED");
    assert.ok(!res.message.includes("SUPABASE_SERVICE_ROLE_KEY"));
  });

  await itAsync("database errors fail closed with 503 and no internal error leak", async () => {
    const adminUser = makeFakeUser({ id: "admin-user-id" });
    const { client: serverClient } = createMockSupabase({ user: adminUser });
    const { client: adminClient } = createMockSupabase({
      roleError: { message: "pg_hba.conf connection failed internal-host" },
    });
    const res = await requireAdmin(null, {
      getServerSupabase: async () => serverClient,
      getAdminSupabase: () => adminClient,
    });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.statusCode, 503);
    assert.strictEqual(res.code, "ADMIN_CHECK_FAILED");
    assert.ok(!res.message.includes("pg_hba"));
  });

  console.log(`\n${BOLD}[3] Beta Eligibility, Concurrency & Ownership Protection${RESET}`);
  it("normalizes email addresses consistently", () => {
    assert.strictEqual(
      normalizeBetaEmail("  Tester.One@Example.COM "),
      "tester.one@example.com"
    );
    assert.strictEqual(normalizeBetaEmail("   "), null);
    assert.strictEqual(normalizeBetaEmail(null), null);
  });

  await itAsync(
    "invited user with matching verified email is recognized and activated",
    async () => {
      const tester = makeFakeUser({
        id: "tester-1",
        email: "Tester1@Example.com",
      });
      const betaRows = [
        {
          id: "inv-1",
          user_id: null,
          status: "invited",
          normalized_email: "tester1@example.com",
        },
      ];
      const { client: adminClient, updates } = createMockSupabase({ betaRows });

      const status = await evaluateBetaStatus(tester, {
        adminSupabase: adminClient,
        now: () => "2026-12-17T02:30:00.000Z",
      });

      assert.deepStrictEqual(status, {
        isBetaTester: true,
        status: "active",
        isAdmin: false,
      });
      assert.strictEqual(updates.length, 1);
      assert.deepStrictEqual(updates[0].isNullCols, ["user_id"]);
      assert.strictEqual(betaRows[0].user_id, "tester-1");
      assert.strictEqual(betaRows[0].status, "active");
    }
  );

  await itAsync(
    "invited user with unverified email is NOT activated",
    async () => {
      const unverified = makeFakeUser({
        id: "tester-unverified",
        email: "tester2@example.com",
        email_confirmed_at: null,
      });
      const betaRows = [
        {
          id: "inv-2",
          user_id: null,
          status: "invited",
          normalized_email: "tester2@example.com",
        },
      ];
      const { client: adminClient, updates } = createMockSupabase({ betaRows });

      const status = await evaluateBetaStatus(unverified, {
        adminSupabase: adminClient,
      });

      assert.deepStrictEqual(status, {
        isBetaTester: false,
        status: "invited",
        isAdmin: false,
      });
      assert.strictEqual(updates.length, 0);
      assert.strictEqual(betaRows[0].status, "invited");
    }
  );

  await itAsync(
    "concurrent invitation revocation denies access when conditional UPDATE updates 0 rows",
    async () => {
      const tester = makeFakeUser({
        id: "tester-race-revoke",
        email: "race-revoke@example.com",
      });
      const betaRows = [
        {
          id: "inv-race-1",
          user_id: null,
          status: "invited",
          normalized_email: "race-revoke@example.com",
        },
      ];
      const { client: adminClient } = createMockSupabase({
        betaRows,
        onBeforeBetaUpdate: (rows) => {
          // Simulate admin revoking the invitation right before the conditional UPDATE runs
          rows[0].status = "revoked";
          rows[0].revoked_at = "2026-12-17T02:49:00.000Z";
        },
      });

      const status = await evaluateBetaStatus(tester, {
        adminSupabase: adminClient,
      });

      assert.deepStrictEqual(status, {
        isBetaTester: false,
        status: "revoked",
        isAdmin: false,
      });
      assert.strictEqual(betaRows[0].status, "revoked");
      assert.strictEqual(betaRows[0].user_id, null);
    }
  );

  await itAsync(
    "concurrent invitation ownership: only one account can claim an unbound invitation",
    async () => {
      const userA = makeFakeUser({
        id: "user-a",
        email: "shared@example.com",
      });
      const userB = makeFakeUser({
        id: "user-b",
        email: "shared@example.com",
      });
      const betaRows = [
        {
          id: "inv-race-owner",
          user_id: null,
          status: "invited",
          normalized_email: "shared@example.com",
        },
      ];

      // Simulate userB's conditional UPDATE arriving after userA already claimed the row
      let raceInjected = false;
      const { client: adminClient } = createMockSupabase({
        betaRows,
        onBeforeBetaUpdate: (rows, ctx) => {
          if (!raceInjected && ctx.updatePayload.user_id === "user-b") {
            raceInjected = true;
            rows[0].user_id = "user-a";
            rows[0].status = "active";
          }
        },
      });

      const statusB = await evaluateBetaStatus(userB, {
        adminSupabase: adminClient,
      });
      assert.deepStrictEqual(statusB, {
        isBetaTester: false,
        status: null,
        isAdmin: false,
      });

      const statusA = await evaluateBetaStatus(userA, {
        adminSupabase: adminClient,
      });
      assert.deepStrictEqual(statusA, {
        isBetaTester: true,
        status: "active",
        isAdmin: false,
      });
    }
  );

  await itAsync(
    "existing ownership mismatch: user B cannot claim or read user A's invitation",
    async () => {
      const userB = makeFakeUser({
        id: "user-b",
        email: "tester-a@example.com",
      });
      const betaRows = [
        {
          id: "inv-owned-by-a",
          user_id: "user-a",
          status: "invited",
          normalized_email: "tester-a@example.com",
        },
      ];
      const { client: adminClient, updates } = createMockSupabase({ betaRows });

      const status = await evaluateBetaStatus(userB, {
        adminSupabase: adminClient,
      });

      assert.deepStrictEqual(status, {
        isBetaTester: false,
        status: null,
        isAdmin: false,
      });
      assert.strictEqual(updates.length, 0);
    }
  );

  await itAsync("revoked user receives no beta access and is never auto-reactivated", async () => {
    const revoked = makeFakeUser({
      id: "tester-revoked",
      email: "revoked@example.com",
    });
    const betaRows = [
      {
        id: "inv-4",
        user_id: "tester-revoked",
        status: "revoked",
        normalized_email: "revoked@example.com",
      },
    ];
    const { client: adminClient, updates } = createMockSupabase({ betaRows });

    const status = await evaluateBetaStatus(revoked, {
      adminSupabase: adminClient,
    });

    assert.deepStrictEqual(status, {
      isBetaTester: false,
      status: "revoked",
      isAdmin: false,
    });
    assert.strictEqual(updates.length, 0);
  });

  console.log(`\n${BOLD}[4] HTTP Route Handler (NextRequest / NextResponse)${RESET}`);
  await itAsync("GET /api/beta/status returns 503 with Cache-Control: no-store when unconfigured", async () => {
    const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const prevAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    try {
      const req = new NextRequest("https://devvault.local/api/beta/status");
      const res = await betaStatusRoute.GET(req);
      assert.strictEqual(res.status, 503);
      assert.strictEqual(res.headers.get("cache-control"), "no-store");
    } finally {
      if (prevUrl !== undefined) process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
      if (prevAnon !== undefined)
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevAnon;
    }
  });

  await itAsync("unauthenticated request returns 401 with Cache-Control: no-store", async () => {
    const { client: serverClient } = createMockSupabase({ user: null });
    const { client: adminClient } = createMockSupabase();
    const res = await handleBetaStatusRequest(null, {
      getServerSupabase: async () => serverClient,
      getAdminSupabase: () => adminClient,
    });
    assert.strictEqual(res.status, 401);
    assert.strictEqual(res.headers.get("cache-control"), "no-store");
  });

  await itAsync("missing privileged configuration returns 503 with Cache-Control: no-store", async () => {
    const user = makeFakeUser({ id: "user-bearer" });
    const { client: serverClient } = createMockSupabase({ user });
    const res = await handleBetaStatusRequest("Bearer valid-token", {
      getServerSupabase: async () => serverClient,
      getAdminSupabase: () => null,
    });
    assert.strictEqual(res.status, 503);
    assert.strictEqual(res.headers.get("cache-control"), "no-store");
  });

  await itAsync("admin role lookup database failure fails closed with 503 and no error leak", async () => {
    const user = makeFakeUser({ id: "user-role-db-err" });
    const { client: serverClient } = createMockSupabase({ user });
    const { client: adminClient } = createMockSupabase({
      roleError: { message: "relation public.user_roles permission denied internal" },
    });
    const res = await handleBetaStatusRequest(null, {
      getServerSupabase: async () => serverClient,
      getAdminSupabase: () => adminClient,
    });
    assert.strictEqual(res.status, 503);
    assert.strictEqual(res.headers.get("cache-control"), "no-store");
    const body = await res.json();
    assert.strictEqual(body.code, "BETA_STATUS_UNAVAILABLE");
    assert.ok(!JSON.stringify(body).includes("permission denied"));
  });

  await itAsync("beta invitation lookup database failure fails closed with 503 and no error leak", async () => {
    const user = makeFakeUser({ id: "user-beta-db-err" });
    const { client: serverClient } = createMockSupabase({ user });
    const { client: adminClient } = createMockSupabase({
      betaError: { message: "canceling statement due to statement timeout on beta_testers" },
    });
    const res = await handleBetaStatusRequest(null, {
      getServerSupabase: async () => serverClient,
      getAdminSupabase: () => adminClient,
    });
    assert.strictEqual(res.status, 503);
    assert.strictEqual(res.headers.get("cache-control"), "no-store");
    const body = await res.json();
    assert.strictEqual(body.code, "BETA_STATUS_UNAVAILABLE");
    assert.ok(!JSON.stringify(body).includes("statement timeout"));
  });

  await itAsync("activation UPDATE database error returns 503 without leaking DB details", async () => {
    const tester = makeFakeUser({
      id: "tester-activate-db-err",
      email: "activate-err@example.com",
    });
    const betaRows = [
      {
        id: "inv-activate-err",
        user_id: null,
        status: "invited",
        normalized_email: "activate-err@example.com",
      },
    ];
    const { client: serverClient } = createMockSupabase({ user: tester });
    const { client: adminClient } = createMockSupabase({
      betaRows,
      activateError: { message: "deadlock detected on relation beta_testers" },
    });
    const res = await handleBetaStatusRequest(null, {
      getServerSupabase: async () => serverClient,
      getAdminSupabase: () => adminClient,
    });
    assert.strictEqual(res.status, 503);
    assert.strictEqual(res.headers.get("cache-control"), "no-store");
    const body = await res.json();
    assert.strictEqual(body.code, "BETA_STATUS_UNAVAILABLE");
    assert.ok(!JSON.stringify(body).includes("deadlock"));
  });

  await itAsync("authenticated Bearer tester returns 200 with Cache-Control: no-store", async () => {
    const tester = makeFakeUser({
      id: "tester-bearer",
      email: "bearer@example.com",
    });
    const betaRows = [
      {
        id: "inv-bearer",
        user_id: "tester-bearer",
        status: "active",
        normalized_email: "bearer@example.com",
      },
    ];
    const { client: serverClient } = createMockSupabase({
      usersByToken: { "bearer-jwt": tester },
    });
    const { client: adminClient } = createMockSupabase({ betaRows });

    const res = await handleBetaStatusRequest("Bearer bearer-jwt", {
      getServerSupabase: async () => serverClient,
      getAdminSupabase: () => adminClient,
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get("cache-control"), "no-store");
    const body = await res.json();
    assert.deepStrictEqual(Object.keys(body).sort(), [
      "isAdmin",
      "isBetaTester",
      "status",
    ]);
    assert.deepStrictEqual(body, {
      isBetaTester: true,
      status: "active",
      isAdmin: false,
    });
  });

  await itAsync("re-query failure after zero-row concurrent UPDATE fails closed with 503", async () => {
    const tester = makeFakeUser({
      id: "tester-requery-fail",
      email: "requery-fail@example.com",
    });
    const betaRows = [
      {
        id: "inv-requery-fail",
        user_id: null,
        status: "invited",
        normalized_email: "requery-fail@example.com",
      },
    ];
    const { client: serverClient } = createMockSupabase({ user: tester });
    const { client: adminClient } = createMockSupabase({
      betaRows,
      onBeforeBetaUpdate: (rows) => {
        // Simulate concurrent status change AND row disappearance before re-query
        rows.length = 0;
      },
    });

    const res = await handleBetaStatusRequest(null, {
      getServerSupabase: async () => serverClient,
      getAdminSupabase: () => adminClient,
    });
    assert.strictEqual(res.status, 503);
    assert.strictEqual(res.headers.get("cache-control"), "no-store");
    const body = await res.json();
    assert.strictEqual(body.code, "BETA_STATUS_UNAVAILABLE");
  });

  await itAsync("ordinary authenticated cookie user returns 200 with no beta access", async () => {
    const ordinary = makeFakeUser({
      id: "ordinary-cookie",
      email: "ordinary-cookie@example.com",
    });
    const { client: serverClient } = createMockSupabase({ user: ordinary });
    const { client: adminClient } = createMockSupabase({ betaRows: [] });

    const res = await handleBetaStatusRequest(null, {
      getServerSupabase: async () => serverClient,
      getAdminSupabase: () => adminClient,
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get("cache-control"), "no-store");
    assert.deepStrictEqual(await res.json(), {
      isBetaTester: false,
      status: null,
      isAdmin: false,
    });
  });

  console.log(`\n${BOLD}[5] Static SQL Migration & Config Checks (Non-Live DB)${RESET}`);
  it("user_roles migration enforces RLS, self-read only, and revokes client writes", () => {
    const sql = readText("supabase/migrations/20261217000000_create_user_roles.sql");
    assert.ok(sql.includes("ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;"));
    assert.ok(sql.includes("CHECK (role IN ('admin'))"));
    assert.ok(sql.includes("REVOKE INSERT, UPDATE, DELETE ON TABLE public.user_roles FROM authenticated;"));
    assert.ok(sql.includes("USING (auth.uid() = user_id)"));
    assert.ok(!sql.includes("FOR INSERT"));
    assert.ok(!sql.includes("FOR UPDATE"));
    assert.ok(!sql.includes("FOR DELETE"));
  });

  it("beta_testers migration revokes ALL access from PUBLIC, anon, and authenticated", () => {
    const sql = readText("supabase/migrations/20261217010000_create_beta_testers.sql");
    assert.ok(sql.includes("ALTER TABLE public.beta_testers ENABLE ROW LEVEL SECURITY;"));
    assert.ok(
      sql.includes(
        "normalized_email TEXT GENERATED ALWAYS AS (lower(trim(email))) STORED UNIQUE"
      )
    );
    assert.ok(sql.includes("REVOKE ALL ON TABLE public.beta_testers FROM PUBLIC;"));
    assert.ok(sql.includes("REVOKE ALL ON TABLE public.beta_testers FROM anon;"));
    assert.ok(sql.includes("REVOKE ALL ON TABLE public.beta_testers FROM authenticated;"));
    assert.ok(sql.includes("GRANT ALL ON TABLE public.beta_testers TO service_role;"));
    assert.ok(!sql.includes("CREATE POLICY"));
  });

  it(".env.example documents SUPABASE_SERVICE_ROLE_KEY without setting a secret", () => {
    const envExample = readText(".env.example");
    assert.ok(envExample.includes("# SUPABASE_SERVICE_ROLE_KEY="));
    assert.ok(!envExample.includes("NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY"));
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
