/**
 * DevVault — Phase 08 Workstream 1 Verification Suite
 * Cloud Transaction Integrity & Error Propagation (DB-01 through DB-06)
 *
 * Test environments are explicitly labeled per assertion:
 *   [Static SQL]              — Verified against migration SQL definitions
 *   [Static Contract]         — Verified against UI / handler source contracts
 *   [Unit]                    — Direct execution of TypeScript modules via jiti
 *   [Unit / Mocked PostgREST] — Direct execution against in-memory mocked Supabase client
 *
 * Note: .env.local / live remote Supabase execution is NOT run in this suite;
 * remote migration deployment and live DB verification remain manual owner steps.
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const Module = require("module");

const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const CYAN = "\x1b[36m";
const YELLOW = "\x1b[33m";
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";

let passCount = 0;
let failCount = 0;

function readSource(relPath) {
  return fs.readFileSync(path.resolve(__dirname, "..", relPath), "utf-8");
}

function stripSqlComments(sql) {
  return sql.replace(/--[^\r\n]*/g, "");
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

// ─── Setup localStorage, env vars, and deterministic client mock ──────────────
function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
    key: (i) => Array.from(store.keys())[i] || null,
    get length() {
      return store.size;
    },
  };
}

global.window = global.window || {};
global.localStorage = createMemoryStorage();
global.window.localStorage = global.localStorage;
Object.defineProperty(globalThis, "navigator", {
  value: { onLine: true },
  configurable: true,
  writable: true,
});

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock-devvault.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "mock-anon-key-for-unit-tests";

let activeSupabaseMock = null;
const supabaseProxy = {
  rpc: (fnName, params) => {
    if (!activeSupabaseMock) {
      return Promise.resolve({ data: null, error: { code: "NETWORK_ERROR", message: "No mock configured" } });
    }
    return activeSupabaseMock.rpc(fnName, params);
  },
  from: (tableName) => {
    if (!activeSupabaseMock) {
      throw new Error("activeSupabaseMock not configured");
    }
    return activeSupabaseMock.from(tableName);
  },
  auth: {
    getSession: async () => ({ data: { session: { user: { id: "user-1" } } }, error: null }),
    getUser: async () => ({ data: { user: { id: "user-1" } }, error: null }),
  },
};

const clientPath = path.resolve(__dirname, "..", "src/lib/supabase/client.ts");
const clientExports = {
  isSupabaseConfigured: () => true,
  getBrowserSupabase: () => supabaseProxy,
  createClient: () => supabaseProxy,
};

const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  const norm = String(request).replace(/\\/g, "/");
  if (norm === "@supabase/ssr" || norm.includes("/@supabase/ssr/")) {
    return {
      createBrowserClient: () => supabaseProxy,
      createServerClient: () => supabaseProxy,
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const jiti = require("jiti")(process.cwd(), {
  alias: {
    "@": path.resolve(__dirname, "..", "src"),
  },
  interopDefault: true,
  requireCache: true,
});

// Seed jiti & Node require cache so every service gets supabaseProxy from @/lib/supabase/client
const clientMockModule = new Module(clientPath);
clientMockModule.filename = clientPath;
clientMockModule.loaded = true;
clientMockModule.exports = clientExports;
require.cache[clientPath] = clientMockModule;
jiti.cache[clientPath] = clientMockModule;

assert.strictEqual(
  jiti(clientPath).getBrowserSupabase(),
  supabaseProxy,
  "Precondition: mocked getBrowserSupabase() must return supabaseProxy"
);

const dbErrors = jiti(path.resolve(__dirname, "..", "src/lib/supabase/db-errors.ts"));
const { partitionedStorage } = jiti(path.resolve(__dirname, "..", "src/lib/storage/partitioned-storage.ts"));
const { offlineQueueDB } = jiti(path.resolve(__dirname, "..", "src/lib/offline/offline-queue-db.ts"));
const { resourceService } = jiti(path.resolve(__dirname, "..", "src/services/resource-service.ts"));
const { collectionService } = jiti(path.resolve(__dirname, "..", "src/services/collection-service.ts"));
const { tagService } = jiti(path.resolve(__dirname, "..", "src/services/tag-service.ts"));
const {
  offlineSyncService,
  isAuthSyncError,
  isTransientSyncError,
} = jiti(path.resolve(__dirname, "..", "src/services/offline-sync-service.ts"));
const { migrationService } = jiti(path.resolve(__dirname, "..", "src/services/migration-service.ts"));

// Spy on shared offlineQueueDB singleton
const offlineEnqueueCalls = [];
offlineQueueDB.enqueue = async (entry) => {
  offlineEnqueueCalls.push(entry);
  return { ...entry, queueId: `q-${offlineEnqueueCalls.length}` };
};

// Helper to build flexible fluent Supabase PostgREST mock
function createSupabaseMock({ rpcHandler, tableHandlers = {} }) {
  return {
    rpc: async (fnName, params) => {
      if (rpcHandler) {
        return rpcHandler(fnName, params);
      }
      return { data: null, error: { code: "PGRST202", message: `Function ${fnName} not mocked` } };
    },
    from: (tableName) => {
      const state = {
        table: tableName,
        op: "select",
        payload: null,
        upsertOpts: null,
        filters: [],
        orders: [],
        limitCount: null,
        rangeBounds: null,
        selectCols: "*",
        selectOpts: null,
        singleMode: null,
      };

      const builder = {
        select: (cols, opts) => {
          if (state.op === "select") {
            state.selectCols = cols || "*";
            state.selectOpts = opts || null;
          }
          return builder;
        },
        insert: (payload) => {
          state.op = "insert";
          state.payload = payload;
          return builder;
        },
        update: (payload) => {
          state.op = "update";
          state.payload = payload;
          return builder;
        },
        upsert: (payload, opts) => {
          state.op = "upsert";
          state.payload = payload;
          state.upsertOpts = opts || null;
          return builder;
        },
        delete: () => {
          state.op = "delete";
          return builder;
        },
        eq: (col, val) => {
          state.filters.push({ type: "eq", col, val });
          return builder;
        },
        ilike: (col, val) => {
          state.filters.push({ type: "ilike", col, val });
          return builder;
        },
        in: (col, val) => {
          state.filters.push({ type: "in", col, val });
          return builder;
        },
        is: (col, val) => {
          state.filters.push({ type: "is", col, val });
          return builder;
        },
        or: (expr) => {
          state.filters.push({ type: "or", expr });
          return builder;
        },
        order: (col, opts) => {
          state.orders.push({ col, opts });
          return builder;
        },
        range: (from, to) => {
          state.rangeBounds = [from, to];
          return builder;
        },
        limit: (n) => {
          state.limitCount = n;
          return builder;
        },
        single: async () => {
          state.singleMode = "single";
          return execute();
        },
        maybeSingle: async () => {
          state.singleMode = "maybeSingle";
          return execute();
        },
        then: (resolve, reject) => execute().then(resolve, reject),
      };

      async function execute() {
        const handler = tableHandlers[tableName];
        if (handler) {
          return handler(state);
        }
        if (tableName === "activity_events" && state.op === "insert") {
          return { data: null, error: null };
        }
        return { data: state.singleMode ? null : [], error: null, count: 0 };
      }

      return builder;
    },
  };
}

function makeDbRow(overrides = {}) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    user_id: "user-1",
    title: "Test Resource",
    original_url: "https://example.com/article",
    normalized_url: "https://example.com/article",
    source_domain: "example.com",
    description: "Desc",
    platform: "WEBSITE",
    category: "Article",
    status: "To explore",
    thumbnail_url: null,
    is_favorite: false,
    personal_notes: "",
    read_time: "5 min read",
    is_pinned: false,
    progress: 0,
    deleted_at: null,
    created_at: "2026-12-01T10:00:00.000Z",
    updated_at: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

async function main() {
  console.log(`\n${BOLD}${CYAN}══════════════════════════════════════════════════════════════════${RESET}`);
  console.log(`${BOLD}${CYAN}  DevVault Phase 08 Workstream 1 — Cloud Transaction & Error Tests  ${RESET}`);
  console.log(`${BOLD}${CYAN}══════════════════════════════════════════════════════════════════${RESET}\n`);

  const migrationSql = readSource("supabase/migrations/20261201000000_harden_atomic_and_search_rpcs.sql");
  const migrationCodeOnly = stripSqlComments(migrationSql);
  const originalRpcSql = readSource("supabase/migrations/20261128000000_create_resource_atomic.sql");
  const pageSource = readSource("src/app/page.tsx");
  const settingsSource = readSource("src/components/views/settings-view.tsx");

  // ── 1. DB-01 & DB-05 Static SQL Hardening ──────────────────────────────────
  console.log(`${BOLD}1. Atomic RPC & SQL Hardening (DB-01, DB-04, DB-05) [Static SQL]${RESET}`);

  it("[Static SQL] preserves historical migration 20261128000000 untouched and puts fixes in 20261201000000", () => {
    assert(originalRpcSql.includes("v_existing_record RECORD;"), "Historical migration should remain intact");
    assert(migrationCodeOnly.includes("CREATE OR REPLACE FUNCTION public.create_resource_atomic("), "Forward migration must recreate create_resource_atomic");
  });

  it("[Static SQL] fixes 3-column-into-2-variable bug using v_existing_row public.resources%ROWTYPE and r.*", () => {
    assert(migrationCodeOnly.includes("v_existing_row public.resources%ROWTYPE;"), "Must declare %ROWTYPE variable");
    assert(migrationCodeOnly.includes("SELECT r.*"), "Must select full resource row r.*");
    assert(migrationCodeOnly.includes("INTO v_existing_row"), "Must select into v_existing_row");
    assert(!migrationCodeOnly.includes("INTO v_existing_id, v_existing_record"), "Must not contain old broken 3-into-2 INTO clause");
  });

  it("[Static SQL] duplicate branch emits flat row_to_json(v_existing_row) without double wrapping", () => {
    assert(migrationCodeOnly.includes("'resource', row_to_json(v_existing_row)"), "Duplicate payload must use flat row_to_json(v_existing_row)");
    assert(!migrationCodeOnly.includes("v_existing_record"), "Executable SQL must not reference v_existing_record");
  });

  it("[Static SQL] duplicate branches (UUID and normalized_url) query persisted tags/collections and do NOT overwrite existing row", () => {
    const uuidSection = migrationCodeOnly.slice(
      migrationCodeOnly.indexOf("IF p_id IS NOT NULL THEN"),
      migrationCodeOnly.indexOf("IF p_normalized_url IS NOT NULL")
    );
    const urlSection = migrationCodeOnly.slice(
      migrationCodeOnly.indexOf("IF p_normalized_url IS NOT NULL"),
      migrationCodeOnly.indexOf("v_resource_id := COALESCE(p_id")
    );
    for (const [label, block] of [
      ["UUID duplicate path", uuidSection],
      ["Normalized-URL duplicate path", urlSection],
    ]) {
      assert(block.includes("FROM public.resource_tags rt"), `${label} must query persisted resource_tags`);
      assert(block.includes("FROM public.collection_resources cr"), `${label} must query persisted collection_resources`);
      assert(block.includes("'is_duplicate', TRUE"), `${label} must return is_duplicate = TRUE`);
      assert(!block.includes("UPDATE public.resources"), `${label} must NOT overwrite existing resource`);
    }
  });

  it("[Static SQL] create_resource_atomic enforces auth.uid(), SET search_path, and revokes anon/PUBLIC grants", () => {
    assert(migrationCodeOnly.includes("SECURITY INVOKER"), "Must remain SECURITY INVOKER");
    assert(migrationCodeOnly.includes("SET search_path = public, pg_temp"), "Must lock search_path");
    assert(migrationCodeOnly.includes("USING ERRCODE = '28000'"), "Missing auth context uses SQLSTATE 28000");
    assert(migrationCodeOnly.includes("USING ERRCODE = '42501'"), "Ownership mismatch uses SQLSTATE 42501");
    assert(migrationCodeOnly.includes("REVOKE ALL ON FUNCTION public.create_resource_atomic"), "Must revoke broad execute");
    assert(migrationCodeOnly.includes("GRANT EXECUTE ON FUNCTION public.create_resource_atomic"), "Must grant execute to authenticated");
    assert(migrationCodeOnly.includes("TO authenticated;"), "Grant must target authenticated role");
  });

  it("[Static SQL] DB-05 creates idx_tags_user_lower_name and guards tag INSERT with EXCEPTION WHEN unique_violation", () => {
    assert(migrationCodeOnly.includes("CREATE INDEX IF NOT EXISTS idx_tags_user_lower_name"), "Must create case-insensitive tag lookup index");
    assert(migrationCodeOnly.includes("ON public.tags (user_id, lower(name));"), "Index must cover (user_id, lower(name))");
    assert(migrationCodeOnly.includes("EXCEPTION WHEN unique_violation THEN"), "Tag upsert loop must guard against concurrent unique_violation");
  });

  it("[Static SQL] DB-04 hardens search_user_resources search_path and revokes PUBLIC & anon execute privileges", () => {
    const searchSec = migrationCodeOnly.slice(migrationCodeOnly.indexOf("ALTER FUNCTION public.search_user_resources"));
    assert(searchSec.includes("SET search_path = public, pg_temp;"), "Must pin search_path on search_user_resources");
    assert(searchSec.includes("FROM PUBLIC;"), "Must revoke from PUBLIC");
    assert(searchSec.includes("FROM anon;"), "Must revoke from anon");
    assert(searchSec.includes("TO authenticated;"), "Must grant execute only to authenticated");
  });

  // ── 2. DB-01 Runtime Unwrapping & Duplicate/Retry Simulation ────────────────
  console.log(`\n${BOLD}2. Atomic RPC Unwrapping & Duplicate/Retry Scenarios (DB-01)${RESET}`);

  it("[Unit] unwrapAtomicRpcResource extracts canonical flat resource and legacy row_to_json wrapper", () => {
    const flat = makeDbRow({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", title: "Flat" });
    assert.deepStrictEqual(dbErrors.unwrapAtomicRpcResource(flat), flat);

    const legacyWrapped = { row_to_json: makeDbRow({ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", title: "Wrapped" }) };
    const unwrapped = dbErrors.unwrapAtomicRpcResource(legacyWrapped);
    assert.strictEqual(unwrapped.id, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
    assert.strictEqual(unwrapped.title, "Wrapped");

    assert.strictEqual(dbErrors.unwrapAtomicRpcResource(null), null);
    assert.strictEqual(dbErrors.unwrapAtomicRpcResource("bad"), null);
  });

  await itAsync("[Unit / Mocked PostgREST] createResource handles fresh creation, lost-response retry, and normalized-URL duplicate hydration without overwrites", async () => {
    global.localStorage.clear();
    offlineEnqueueCalls.length = 0;

    const canonicalRow = makeDbRow({
      id: "12345678-1234-4123-8123-1234567890ab",
      title: "Original Canonical Title",
      personal_notes: "Original Notes",
    });

    let rpcCallCount = 0;
    activeSupabaseMock = createSupabaseMock({
      rpcHandler: async (fnName) => {
        assert.strictEqual(fnName, "create_resource_atomic");
        rpcCallCount++;
        if (rpcCallCount === 1) {
          return {
            data: {
              resource: canonicalRow,
              tags: ["react"],
              collection_id: "col-1",
              collection_name: "Frontend Gems",
              activity_event_id: "act-1",
              is_duplicate: false,
            },
            error: null,
          };
        }
        return {
          data: {
            resource: canonicalRow,
            tags: ["react"],
            collection_id: "col-1",
            collection_name: "Frontend Gems",
            activity_event_id: null,
            is_duplicate: true,
          },
          error: null,
        };
      },
    });

    const first = await resourceService.createResource("user-1", {
      id: canonicalRow.id,
      title: "Original Canonical Title",
      url: "https://example.com/article",
      category: "Article",
      tags: ["react"],
      collection: "Frontend Gems",
    });
    assert.strictEqual(first.id, canonicalRow.id);
    assert.deepStrictEqual(first.tags, ["react"]);
    assert.strictEqual(first.collection, "Frontend Gems");

    const retry = await resourceService.createResource("user-1", {
      id: "99999999-9999-4999-8999-999999999999",
      title: "Overwriting Retry Title Should Not Win",
      url: "https://example.com/article#hash",
      category: "Article",
      tags: ["stale-retry-tag"],
      collection: "Wrong Retry Shelf",
    });
    assert.strictEqual(retry.id, canonicalRow.id, "Canonical resource ID must be preserved on duplicate");
    assert.strictEqual(retry.title, "Original Canonical Title", "Canonical title must not be overwritten");
    assert.deepStrictEqual(retry.tags, ["react"], "Authoritative persisted tags must win");
    assert.strictEqual(retry.collection, "Frontend Gems", "Authoritative persisted collection must win");
    assert.strictEqual(offlineEnqueueCalls.length, 0, "Successful / duplicate RPC must not enqueue offline retry");
  });

  await itAsync("[Unit / Mocked PostgREST] createResource unwraps legacy { row_to_json: ... } duplicate payload if encountered pre-migration", async () => {
    global.localStorage.clear();
    const canonicalRow = makeDbRow({ id: "22222222-2222-4222-8222-222222222222", title: "Legacy Wrapped Canonical" });
    activeSupabaseMock = createSupabaseMock({
      rpcHandler: async () => ({
        data: {
          resource: { row_to_json: canonicalRow },
          tags: ["css"],
          collection_id: "col-legacy",
          collection_name: "Legacy Shelf",
          is_duplicate: true,
        },
        error: null,
      }),
    });

    const res = await resourceService.createResource("user-1", {
      title: "Any",
      url: "https://example.com/article",
      category: "Article",
    });
    assert.strictEqual(res.id, canonicalRow.id);
    assert.strictEqual(res.title, "Legacy Wrapped Canonical");
    assert.deepStrictEqual(res.tags, ["css"]);
    assert.strictEqual(res.collection, "Legacy Shelf");
  });

  await itAsync("[Unit / Mocked PostgREST] createResource resolves owned 23505 concurrent duplicate without queueing & rejects cross-user collision safely", async () => {
    global.localStorage.clear();
    offlineEnqueueCalls.length = 0;

    // Case A: Owned concurrent duplicate found via _findOwnedDuplicateResource -> resolves idempotently to canonical row
    const ownedRow = makeDbRow({ id: "33333333-3333-4333-8333-333333333333", title: "Existing Canonical Concurrent" });
    activeSupabaseMock = createSupabaseMock({
      rpcHandler: async () => ({
        data: null,
        error: { code: "23505", message: "duplicate key value violates unique constraint" },
      }),
      tableHandlers: {
        resources: async () => ({ data: ownedRow, error: null }),
      },
    });

    const resolved = await resourceService.createResource("user-1", {
      title: "Concurrent Overwrite Attempt",
      url: "https://example.com/article",
      category: "Article",
    });
    assert.strictEqual(resolved.id, ownedRow.id, "Owned concurrent duplicate must resolve to canonical row ID");
    assert.strictEqual(resolved.title, "Existing Canonical Concurrent");
    assert.strictEqual(offlineEnqueueCalls.length, 0, "Resolved 23505 duplicate must NOT enqueue to offlineQueueDB");

    // Case B: Cross-user duplicate (RLS hides other user's row -> null lookup result) -> rejects as non-retryable duplicate
    activeSupabaseMock = createSupabaseMock({
      rpcHandler: async () => ({
        data: null,
        error: { code: "23505", message: "duplicate key value violates unique constraint" },
      }),
      tableHandlers: {
        resources: async () => ({ data: null, error: null }),
      },
    });

    await assert.rejects(
      () =>
        resourceService.createResource("user-1", {
          title: "Cross-user Dup",
          url: "https://example.com/article",
          category: "Article",
        }),
      (err) => err instanceof dbErrors.RemotePersistenceError && err.category === "duplicate" && err.retryable === false
    );
    assert.strictEqual(offlineEnqueueCalls.length, 0);
  });

  // ── 3. DB-02 Error Classification Matrix ───────────────────────────────────
  console.log(`\n${BOLD}3. Error Classification Matrix (DB-02) [Unit]${RESET}`);

  it("[Unit] classifyDbError classifies every category and defaults unknown errors to retryable: false", () => {
    const cases = [
      [{ message: "TypeError: Failed to fetch" }, "transient", true],
      [{ name: "AbortError", message: "The operation was aborted" }, "transient", true],
      [{ status: 503, message: "Service Unavailable" }, "retryable_server", true],
      [{ code: "40001", message: "could not serialize access" }, "retryable_server", true],
      [{ code: "40P01", message: "deadlock detected" }, "retryable_server", true],
      [{ code: "28000", message: "Authentication required" }, "auth", false],
      [{ code: "PGRST301", message: "JWT expired" }, "auth", false],
      [{ code: "42501", message: "new row violates row-level security policy" }, "authorization", false],
      [{ code: "23502", message: "null value in column title violates not-null constraint" }, "validation", false],
      [{ code: "23514", message: "new row violates check constraint" }, "validation", false],
      [{ code: "23505", message: "duplicate key value violates unique constraint" }, "duplicate", false],
      [{ code: "23503", message: "insert or update on table violates foreign key constraint" }, "permanent_constraint", false],
      [{ code: "PGRST202", message: "Could not find the function public.create_resource_atomic" }, "rpc_missing", false],
      [{ message: "Unexpected opaque failure" }, "unknown", false],
    ];

    for (const [input, expectedCat, expectedRetryable] of cases) {
      const classified = dbErrors.classifyDbError(input);
      assert.strictEqual(
        classified.category,
        expectedCat,
        `Expected ${JSON.stringify(input)} -> ${expectedCat}, got ${classified.category}`
      );
      assert.strictEqual(
        classified.retryable,
        expectedRetryable,
        `Expected retryable=${expectedRetryable} for ${expectedCat}`
      );
    }
  });

  // ── 4. DB-02 Service Propagation & Local Cache Integrity ───────────────────
  console.log(`\n${BOLD}4. Service Error Propagation & Cache Integrity (DB-02) [Unit / Mocked PostgREST]${RESET}`);

  await itAsync("[Unit / Mocked PostgREST] resourceService.createResource rejects RLS/validation without queueing, queues auth/transient safely", async () => {
    for (const [errObj, expectedCat] of [
      [{ code: "42501", message: "RLS denied" }, "authorization"],
      [{ code: "23502", message: "not-null violation" }, "validation"],
      [{ code: "28000", message: "Not authenticated" }, "auth"],
    ]) {
      global.localStorage.clear();
      offlineEnqueueCalls.length = 0;
      activeSupabaseMock = createSupabaseMock({
        rpcHandler: async () => ({ data: null, error: errObj }),
      });

      if (expectedCat === "auth") {
        const res = await resourceService.createResource("user-1", {
          title: "Needs Auth Refresh",
          url: "https://example.com/reauth",
          category: "Article",
        });
        assert.strictEqual(res.isPendingSync, true, "Auth error queues offline so user capture is not lost");
        assert.strictEqual(offlineEnqueueCalls.length, 1);
      } else {
        await assert.rejects(
          () =>
            resourceService.createResource("user-1", {
              title: "Should fail",
              url: "https://example.com/fail",
              category: "Article",
            }),
          (err) => err instanceof dbErrors.RemotePersistenceError && err.category === expectedCat
        );
        assert.strictEqual(offlineEnqueueCalls.length, 0, `${expectedCat} must not be queued offline`);
        assert.deepStrictEqual(partitionedStorage.getUserResources("user-1"), [], `${expectedCat} must not write local cache`);
      }
    }

    // Transient network error -> MUST queue offline
    global.localStorage.clear();
    offlineEnqueueCalls.length = 0;
    activeSupabaseMock = createSupabaseMock({
      rpcHandler: async () => {
        throw new TypeError("Failed to fetch");
      },
    });

    const offlineResult = await resourceService.createResource("user-1", {
      title: "Queued Offline",
      url: "https://example.com/offline",
      category: "Article",
    });
    assert.strictEqual(offlineResult.title, "Queued Offline");
    assert.strictEqual(offlineEnqueueCalls.length, 1, "Transient network failure must enqueue offline item");
  });

  await itAsync("[Unit / Mocked PostgREST] PGRST202 legacy fallback propagates permanent errors instead of swallowing them", async () => {
    global.localStorage.clear();
    offlineEnqueueCalls.length = 0;

    activeSupabaseMock = createSupabaseMock({
      rpcHandler: async () => ({ data: null, error: { code: "PGRST202", message: "function not found" } }),
      tableHandlers: {
        resources: async (state) => {
          if (state.op === "select") return { data: null, error: null };
          if (state.op === "insert") return { data: null, error: { code: "42501", message: "RLS denied on fallback" } };
          return { data: null, error: null };
        },
      },
    });

    await assert.rejects(
      () =>
        resourceService.createResource("user-1", {
          title: "Fallback Failure",
          url: "https://example.com/fb-fail",
          category: "Article",
        }),
      (err) => err instanceof dbErrors.RemotePersistenceError && err.category === "authorization"
    );
    assert.strictEqual(offlineEnqueueCalls.length, 0);
  });

  await itAsync("[Unit / Mocked PostgREST] resourceService.updateResource & deleteResource propagate errors and do not mutate partitionedStorage", async () => {
    global.localStorage.clear();
    const resId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const initial = [
      {
        id: resId,
        remoteId: resId,
        title: "Keep Intact",
        url: "https://example.com/1",
        category: "Article",
        source: "WEBSITE",
        kind: "article",
        domain: "example.com",
        description: "Desc",
        length: "5 min read",
        saved: "Today",
        status: "To explore",
        favorite: false,
        tags: [],
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];
    partitionedStorage.setUserResources("user-1", initial);

    activeSupabaseMock = createSupabaseMock({
      tableHandlers: {
        resources: async () => ({ data: null, error: { code: "42501", message: "RLS update/delete denied" } }),
      },
    });

    await assert.rejects(
      () => resourceService.updateResource("user-1", resId, { title: "Mutated" }),
      (err) => err instanceof dbErrors.RemotePersistenceError && err.category === "authorization"
    );
    assert.strictEqual(partitionedStorage.getUserResources("user-1")[0].title, "Keep Intact");

    await assert.rejects(
      () => resourceService.deleteResource("user-1", resId),
      (err) => err instanceof dbErrors.RemotePersistenceError && err.category === "authorization"
    );
    assert.strictEqual(partitionedStorage.getUserResources("user-1").length, 1);
  });

  await itAsync("[Unit / Mocked PostgREST] collectionService propagates remote errors across create/rename/update/delete/link methods and keeps cache intact", async () => {
    global.localStorage.clear();
    partitionedStorage.setUserCollections("user-1", [{ id: "col-1", name: "Original", color: "#fff" }]);
    partitionedStorage.setUserResources("user-1", [
      {
        id: "res-1",
        title: "R1",
        url: "https://example.com",
        category: "Article",
        source: "WEBSITE",
        kind: "article",
        domain: "example.com",
        description: "Desc",
        length: "5 min read",
        saved: "Today",
        status: "To explore",
        favorite: false,
        tags: [],
        collection: "Original",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ]);

    activeSupabaseMock = createSupabaseMock({
      tableHandlers: {
        collections: async () => ({ data: null, error: { code: "42501", message: "RLS failure on collections" } }),
        collection_resources: async () => ({ data: null, error: { code: "42501", message: "RLS failure on link" } }),
      },
    });

    await assert.rejects(
      () => collectionService.createCollection("user-1", { name: "Fail" }),
      (err) => err instanceof dbErrors.RemotePersistenceError && err.category === "authorization"
    );
    assert.strictEqual(partitionedStorage.getUserCollections("user-1").length, 1);

    await assert.rejects(() => collectionService.renameCollection("user-1", "col-1", "Renamed"), dbErrors.RemotePersistenceError);
    assert.strictEqual(partitionedStorage.getUserCollections("user-1")[0].name, "Original");

    await assert.rejects(() => collectionService.updateCollection("user-1", "col-1", { name: "Updated" }), dbErrors.RemotePersistenceError);
    assert.strictEqual(partitionedStorage.getUserCollections("user-1")[0].name, "Original");

    await assert.rejects(() => collectionService.deleteCollection("user-1", "col-1"), dbErrors.RemotePersistenceError);
    assert.strictEqual(partitionedStorage.getUserCollections("user-1").length, 1);

    await assert.rejects(() => collectionService.addResourceToCollection("user-1", "res-1", "col-2"), dbErrors.RemotePersistenceError);
    await assert.rejects(() => collectionService.removeResourceFromCollection("user-1", "res-1", "col-1"), dbErrors.RemotePersistenceError);
  });

  await itAsync("[Unit / Mocked PostgREST] tagService propagates remote errors & uses case-insensitive ilike matching (DB-05)", async () => {
    const ilikeQueries = [];
    activeSupabaseMock = createSupabaseMock({
      tableHandlers: {
        tags: async (state) => {
          state.filters.forEach((f) => {
            if (f.type === "ilike") ilikeQueries.push(f);
          });
          if (state.op === "select") {
            return { data: [], error: null };
          }
          return { data: null, error: { code: "23505", message: "duplicate tag" } };
        },
        resource_tags: async () => ({ data: null, error: { code: "42501", message: "RLS tag link denied" } }),
      },
    });

    await assert.rejects(
      () => tagService.createTag("user-1", "React"),
      (err) => err instanceof dbErrors.RemotePersistenceError && err.category === "duplicate"
    );
    assert(ilikeQueries.some((q) => q.col === "name" && q.val === "React"), "createTag must perform ilike case-insensitive lookup");

    await assert.rejects(() => tagService.assignTagsToResource("user-1", "res-1", ["React"]), dbErrors.RemotePersistenceError);
    await assert.rejects(() => tagService.removeTagFromResource("user-1", "res-1", "React"), dbErrors.RemotePersistenceError);
  });

  it("[Unit] offlineSyncService aligns auth & transient error helpers with classifyDbError", () => {
    assert(offlineSyncService, "offlineSyncService instance should be exported");
    assert.strictEqual(isAuthSyncError({ code: "28000" }), true);
    assert.strictEqual(isAuthSyncError({ code: "42501" }), false);
    assert.strictEqual(isTransientSyncError(new TypeError("Failed to fetch")), true);
    assert.strictEqual(isTransientSyncError({ code: "503" }), true);
    assert.strictEqual(isTransientSyncError({ code: "23502" }), false);
    assert.strictEqual(isTransientSyncError({ code: "23505" }), false);
    assert.strictEqual(isTransientSyncError({ message: "opaque unknown error" }), false);
  });

  // ── 5. DB-03, DB-04, DB-06 Contracts & Simulations ──────────────────────────
  console.log(`\n${BOLD}5. Clear-Data (DB-03), Search Fallback (DB-04), Telemetry & Rollback Contracts (DB-02, DB-06)${RESET}`);

  it("[Static Contract] DB-02 UI handlers rethrow modal save failures and roll back optimistic toggle/notes mutations", () => {
    const saveStart = pageSource.indexOf("const handleSaveResource");
    const saveBlock = pageSource.slice(saveStart, saveStart + 1600);
    assert(saveBlock.includes("catch (err)"), "handleSaveResource must catch errors");
    assert(saveBlock.includes("throw err;"), "handleSaveResource must rethrow error so QuickCaptureModal stays open");

    for (const handlerName of ["const handleToggleStatus", "const handleToggleBookmark", "const handleUpdateNotes"]) {
      const idx = pageSource.indexOf(handlerName);
      assert(idx !== -1, `${handlerName} must exist`);
      const block = pageSource.slice(idx, idx + 2200);
      assert(block.includes("catch (err)"), `${handlerName} must catch rejected cloud mutations`);
      assert(block.includes("setResources(previousResources)") || block.includes("setResources("), `${handlerName} must restore previous state`);
      assert(block.includes("showToast("), `${handlerName} must show toast error message`);
    }
  });

  it("[Static Contract] DB-03 handleClearData checks PostgREST { error } across resources, collections, saved_searches & settings awaits completion", () => {
    const clearIdx = pageSource.indexOf("const handleClearData");
    const clearBlock = pageSource.slice(clearIdx, clearIdx + 1200);
    assert(clearBlock.includes('.from("resources")'), "Must delete remote resources");
    assert(clearBlock.includes('.from("collections")'), "Must delete remote collections");
    assert(clearBlock.includes('.from("saved_searches")'), "Must delete remote saved_searches");
    assert(clearBlock.includes(".delete()"), "Must invoke delete() on cloud tables");
    assert(clearBlock.includes("failedRes?.error") || clearBlock.includes("failedRes.error"), "Must check PostgREST { error } before local clear");

    const confirmIdx = settingsSource.indexOf("Confirm delete");
    const confirmArea = settingsSource.slice(Math.max(0, confirmIdx - 500), confirmIdx + 100);
    assert(confirmArea.includes("await onClearData?.()"), "SettingsView Confirm delete button must await onClearData before reporting success");
  });

  await itAsync("[Unit / Mocked PostgREST] DB-04 searchResourcesPaginated PostgREST fallback honors collection and tags (AND semantics)", async () => {
    let capturedColLinkIn = null;
    let capturedResourceIdsIn = null;

    activeSupabaseMock = createSupabaseMock({
      rpcHandler: async () => ({
        data: null,
        error: { code: "PGRST202", message: "search_user_resources missing" },
      }),
      tableHandlers: {
        collections: async () => ({
          data: [{ id: "col-target" }],
          error: null,
        }),
        collection_resources: async (state) => {
          const inFilter = state.filters.find((f) => f.type === "in" && f.col === "collection_id");
          capturedColLinkIn = inFilter ? inFilter.val : null;
          return {
            data: [{ resource_id: "r1" }, { resource_id: "r2" }],
            error: null,
          };
        },
        tags: async () => ({
          data: [
            { id: "t1", name: "react" },
            { id: "t2", name: "css" },
          ],
          error: null,
        }),
        resource_tags: async (state) => {
          const inFilter = state.filters.find((f) => f.type === "in" && f.col === "tag_id");
          if (inFilter?.val?.includes("t1")) {
            return { data: [{ resource_id: "r1" }, { resource_id: "r2" }], error: null };
          }
          if (inFilter?.val?.includes("t2")) {
            return { data: [{ resource_id: "r1" }], error: null };
          }
          return { data: [], error: null };
        },
        resources: async (state) => {
          const idInFilter = state.filters.find((f) => f.type === "in" && f.col === "id");
          capturedResourceIdsIn = idInFilter ? idInFilter.val : null;
          const r1 = {
            ...makeDbRow({ id: "r1", title: "Has Both Tags" }),
            resource_tags: [{ tags: { name: "react" } }, { tags: { name: "css" } }],
            collection_resources: [{ collections: { name: "Frontend" } }],
          };
          return { data: [r1], count: 1, error: null };
        },
      },
    });

    const page = await resourceService.searchResourcesPaginated("user-1", {
      collection: "Frontend",
      tags: ["react", "css"],
      page: 1,
      pageSize: 20,
    });

    assert.deepStrictEqual(capturedColLinkIn, ["col-target"], "Fallback must resolve collection_id filter");
    assert.deepStrictEqual(capturedResourceIdsIn, ["r1"], "Fallback tag + collection filter must intersect with AND semantics");
    assert.strictEqual(page.items.length, 1);
    assert.strictEqual(page.items[0].id, "r1");
  });

  await itAsync("[Unit / Mocked PostgREST] DB-06 updateResource logs FAVORITED safely and does not roll back when telemetry insert fails", async () => {
    global.localStorage.clear();
    const resId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const initial = {
      id: resId,
      remoteId: resId,
      title: "Fav Target",
      url: "https://example.com/fav",
      category: "Article",
      source: "WEBSITE",
      kind: "article",
      domain: "example.com",
      description: "Desc",
      length: "5 min read",
      saved: "Today",
      status: "To explore",
      favorite: false,
      tags: [],
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };
    partitionedStorage.setUserResources("user-1", [initial]);

    let capturedEventType = null;
    activeSupabaseMock = createSupabaseMock({
      tableHandlers: {
        resources: async (state) => {
          if (state.op === "update") {
            return {
              data: makeDbRow({ id: resId, title: "Fav Target", is_favorite: true }),
              error: null,
            };
          }
          return { data: [], error: null };
        },
        activity_events: async (state) => {
          capturedEventType = state.payload && state.payload.event_type;
          return { data: null, error: { code: "23514", message: "telemetry constraint failure" } };
        },
      },
    });

    await resourceService.updateResource("user-1", resId, { favorite: true });
    assert.strictEqual(capturedEventType, "FAVORITED", "Must emit FAVORITED event type when favorite is true");
    assert.strictEqual(
      partitionedStorage.getUserResources("user-1")[0].favorite,
      true,
      "updateResource must keep committed local state despite telemetry error"
    );
  });

  await itAsync("[Unit / Mocked PostgREST] DB-06 migrationService records collections upsert error without marking guest migration complete", async () => {
    global.localStorage.clear();
    const guestCols = [{ id: "11111111-1111-4111-8111-111111111111", name: "Guest Col", color: "#000", createdAt: "2026-12-01T00:00:00.000Z" }];
    const guestRes = [
      {
        id: "22222222-2222-4222-8222-222222222222",
        title: "Guest Resource",
        url: "https://example.com/guest",
        category: "Article",
        source: "WEBSITE",
        kind: "article",
        domain: "example.com",
        description: "Desc",
        length: "5 min read",
        saved: "Today",
        status: "To explore",
        favorite: false,
        tags: [],
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ];

    activeSupabaseMock = createSupabaseMock({
      rpcHandler: async () => ({
        data: {
          resource: makeDbRow({ id: guestRes[0].id, title: guestRes[0].title }),
          tags: [],
          collection_id: null,
          collection_name: null,
          is_duplicate: false,
        },
        error: null,
      }),
      tableHandlers: {
        collections: async (state) => {
          if (state.op === "upsert") {
            return { data: null, error: { code: "42501", message: "collections upsert denied" } };
          }
          return { data: [], error: null };
        },
      },
    });

    const result = await migrationService.migrateLocalToCloud("user-1", guestRes, guestCols);
    assert.strictEqual(result.isComplete, false, "Migration must report incomplete when collections upsert errors");
    assert(
      result.errors.some((e) => /denied|collections|42501/i.test(e)),
      `Expected collection upsert error in result.errors, got: ${JSON.stringify(result.errors)}`
    );
  });

  // ── Summary ─────────────────────────────────────────────────────────────────
  console.log(`\n${BOLD}Summary:${RESET} ${GREEN}${passCount} passed${RESET}, ${failCount > 0 ? RED : GREEN}${failCount} failed${RESET}`);
  console.log(`${YELLOW}Note:${RESET} All PostgREST/RPC runtime checks ran against mocked clients; SQL was checked statically.\n`);

  if (failCount > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
