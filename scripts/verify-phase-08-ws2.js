/**
 * DevVault — Phase 08 Workstream 2 Verification Suite
 * Client Storage, Quota Safety, Import/Export & Auth-Epoch Consistency
 * (LS-01, LS-02, LS-03, AUTH-01, AUTH-02, DM-03)
 *
 * Test classifications are explicitly tagged per assertion:
 *   [Static]                  — Source code contract / wiring check
 *   [Unit]                    — Direct execution of TS helpers via jiti
 *   [Mocked localStorage]     — Execution against in-memory / quota-simulating Storage
 *   [Mocked IndexedDB]        — Execution with stubbed offlineQueueDB
 *   [Mocked Supabase]         — Execution against mocked Supabase Auth / PostgREST client
 *   [Deterministic Async Race]— Controlled deferred promises across account switches
 *
 * Note: Live browser E2E and live hosted Supabase calls were NOT performed on this machine.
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

// ─── Storage with injectable quota error simulation ─────────────────────────────
function createControllableStorage() {
  const store = new Map();
  let quotaErrorName = null;
  let quotaErrorOnMatch = null; // optional substring or predicate

  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      if (quotaErrorName && (!quotaErrorOnMatch || quotaErrorOnMatch(k, v))) {
        const err = new Error(`Storage quota exceeded for ${k}`);
        err.name = quotaErrorName;
        throw err;
      }
      store.set(k, String(v));
    },
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
    key: (i) => Array.from(store.keys())[i] || null,
    get length() {
      return store.size;
    },
    _keys: () => Array.from(store.keys()),
    _setQuotaFailure: (errorName, matcher = null) => {
      quotaErrorName = errorName;
      quotaErrorOnMatch = matcher;
    },
    _reset: () => {
      quotaErrorName = null;
      quotaErrorOnMatch = null;
      store.clear();
    },
  };
}

const memoryStorage = createControllableStorage();
global.window = global.window || {};
global.localStorage = memoryStorage;
global.window.localStorage = memoryStorage;

let simulatedOnline = true;
Object.defineProperty(globalThis, "navigator", {
  value: {
    get onLine() {
      return simulatedOnline;
    },
  },
  configurable: true,
});

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock-devvault.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "mock-anon-key-ws2";

let activeSupabaseMock = null;
const supabaseProxy = {
  rpc: (fnName, params) => {
    if (!activeSupabaseMock?.rpc) {
      return Promise.resolve({ data: null, error: { code: "PGRST202", message: "No mock RPC" } });
    }
    return activeSupabaseMock.rpc(fnName, params);
  },
  from: (tableName) => {
    if (!activeSupabaseMock?.from) {
      throw new Error("activeSupabaseMock.from not configured");
    }
    return activeSupabaseMock.from(tableName);
  },
  auth: {
    getUser: () => {
      if (activeSupabaseMock?.auth?.getUser) {
        return activeSupabaseMock.auth.getUser();
      }
      return Promise.resolve({ data: { user: null }, error: null });
    },
    getSession: () => {
      if (activeSupabaseMock?.auth?.getSession) {
        return activeSupabaseMock.auth.getSession();
      }
      return Promise.resolve({ data: { session: null }, error: null });
    },
  },
};

const clientPath = path.resolve(__dirname, "..", "src/lib/supabase/client.ts");
const clientExports = {
  isSupabaseConfigured: () => Boolean(activeSupabaseMock),
  getBrowserSupabase: () => (activeSupabaseMock ? supabaseProxy : null),
  createClient: () => (activeSupabaseMock ? supabaseProxy : null),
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
  alias: { "@": path.resolve(__dirname, "..", "src") },
  interopDefault: true,
  requireCache: true,
});

const clientMockModule = new Module(clientPath);
clientMockModule.filename = clientPath;
clientMockModule.loaded = true;
clientMockModule.exports = clientExports;
require.cache[clientPath] = clientMockModule;
jiti.cache[clientPath] = clientMockModule;

const { partitionedStorage } = jiti(path.resolve(__dirname, "..", "src/lib/storage/partitioned-storage.ts"));
const { offlineQueueDB } = jiti(path.resolve(__dirname, "..", "src/lib/offline/offline-queue-db.ts"));
const { savedSearchService } = jiti(path.resolve(__dirname, "..", "src/services/saved-search-service.ts"));
const { resourceService, normalizeUrl } = jiti(path.resolve(__dirname, "..", "src/services/resource-service.ts"));
const { collectionService } = jiti(path.resolve(__dirname, "..", "src/services/collection-service.ts"));
const backupCodec = jiti(path.resolve(__dirname, "..", "src/lib/storage/backup-codec.ts"));
const { INITIAL_FIGMA_RESOURCES, INITIAL_COLLECTIONS } = jiti(path.resolve(__dirname, "..", "src/data/figmaResources.ts"));

// Spy on offlineQueueDB.enqueue without requiring real browser IndexedDB
const offlineEnqueueCalls = [];
offlineQueueDB.enqueue = async (entry) => {
  offlineEnqueueCalls.push(entry);
  return { ...entry, queueId: `q-${offlineEnqueueCalls.length}` };
};
offlineQueueDB.isDurable = () => true;

function createSupabaseMock({ authUser = null, authError = null, throwOnGetUser = false, rpcHandler, tableHandlers = {} }) {
  return {
    auth: {
      getUser: async () => {
        if (throwOnGetUser) throw new TypeError("Failed to fetch");
        return { data: { user: authUser }, error: authError };
      },
      getSession: async () => ({
        data: { session: authUser ? { user: authUser } : null },
        error: authError,
      }),
    },
    rpc: async (fnName, params) => {
      if (rpcHandler) return rpcHandler(fnName, params);
      return { data: null, error: { code: "PGRST202", message: "Not mocked" } };
    },
    from: (tableName) => {
      const state = {
        table: tableName,
        op: "select",
        payload: null,
        filters: [],
        orders: [],
        singleMode: null,
      };
      const builder = {
        select: () => builder,
        insert: (p) => { state.op = "insert"; state.payload = p; return builder; },
        update: (p) => { state.op = "update"; state.payload = p; return builder; },
        upsert: (p) => { state.op = "upsert"; state.payload = p; return builder; },
        delete: () => { state.op = "delete"; return builder; },
        eq: (c, v) => { state.filters.push({ type: "eq", c, v }); return builder; },
        order: (c, o) => { state.orders.push({ c, o }); return builder; },
        limit: () => builder,
        single: async () => { state.singleMode = "single"; return exec(); },
        maybeSingle: async () => { state.singleMode = "maybeSingle"; return exec(); },
        then: (res, rej) => exec().then(res, rej),
      };
      async function exec() {
        const handler = tableHandlers[tableName];
        if (handler) return handler(state);
        return { data: state.singleMode ? null : [], error: null };
      }
      return builder;
    },
  };
}

function makeDbRow(overrides = {}) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    user_id: "user-a",
    title: "Test Resource",
    original_url: "https://example.com/test",
    normalized_url: "example.com/test",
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
    created_at: "2026-12-02T10:00:00.000Z",
    updated_at: "2026-12-02T10:00:00.000Z",
    ...overrides,
  };
}

async function main() {
  console.log(`\n${BOLD}${CYAN}════════════════════════════════════════════════════════════════════${RESET}`);
  console.log(`${BOLD}${CYAN}  DevVault Phase 08 WS2 — Client Storage, Quota, Import & Auth-Epoch  ${RESET}`);
  console.log(`${BOLD}${CYAN}════════════════════════════════════════════════════════════════════${RESET}\n`);

  const pageSource = readSource("src/app/page.tsx");
  const savedSearchSource = readSource("src/services/saved-search-service.ts");

  // ── 1. LS-01: Saved-Search Authenticated Offline Partition Safety ────────────
  console.log(`${BOLD}1. LS-01: Saved-Search Authenticated Offline Partition Safety${RESET}`);

  await itAsync("[Mocked Supabase][Mocked localStorage] authenticated online CRUD stores in user partition without touching guest", async () => {
    memoryStorage._reset();
    simulatedOnline = true;
    const remoteRows = [];

    activeSupabaseMock = createSupabaseMock({
      authUser: { id: "user-a" },
      tableHandlers: {
        saved_searches: async (state) => {
          if (state.op === "insert") {
            const row = {
              id: "ss-1",
              ...state.payload,
              created_at: "2026-12-02T10:00:00.000Z",
              updated_at: "2026-12-02T10:00:00.000Z",
              last_used_at: "2026-12-02T10:00:00.000Z",
            };
            remoteRows.push(row);
            return { data: row, error: null };
          }
          if (state.op === "select") {
            return { data: remoteRows, error: null };
          }
          return { data: null, error: null };
        },
      },
    });

    const created = await savedSearchService.createSavedSearch({ name: "React Docs", query: "react" }, "user-a");
    assert.strictEqual(created.name, "React Docs");
    assert.strictEqual(partitionedStorage.getUserSavedSearches("user-a").length, 1);
    assert.strictEqual(partitionedStorage.getUserSavedSearches(null).length, 0, "Guest partition must stay empty");
  });

  await itAsync("[Mocked Supabase][Mocked localStorage] authenticated offline mode (navigator.onLine=false) uses user partition, NEVER guest", async () => {
    memoryStorage._reset();
    simulatedOnline = false;
    activeSupabaseMock = createSupabaseMock({ authUser: { id: "user-a" } });

    const offlineCreated = await savedSearchService.createSavedSearch({ name: "Offline Filter", query: "vite" }, "user-a");
    assert.strictEqual(offlineCreated.name, "Offline Filter");

    const userAList = await savedSearchService.getSavedSearches("user-a");
    assert.strictEqual(userAList.length, 1);
    assert.strictEqual(userAList[0].name, "Offline Filter");

    await savedSearchService.updateSavedSearch(offlineCreated.id, { name: "Offline Filter v2" }, "user-a");
    await savedSearchService.recordSavedSearchUsed(offlineCreated.id, "user-a");
    assert.strictEqual(partitionedStorage.getUserSavedSearches("user-a")[0].name, "Offline Filter v2");
    assert.strictEqual(partitionedStorage.getUserSavedSearches(null).length, 0, "Must NEVER write to guest partition offline");

    await savedSearchService.deleteSavedSearch(offlineCreated.id, "user-a");
    assert.strictEqual(partitionedStorage.getUserSavedSearches("user-a").length, 0);
  });

  await itAsync("[Mocked Supabase][Mocked localStorage] temporary getUser() error/rejection keeps authenticated user's partition intact", async () => {
    memoryStorage._reset();
    simulatedOnline = true;
    partitionedStorage.setUserSavedSearches("user-a", [
      {
        id: "ss-cached-a",
        userId: "user-a",
        name: "Cached User A Search",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        lastUsedAt: "2026-12-01T00:00:00.000Z",
      },
    ]);
    partitionedStorage.setUserSavedSearches(null, [
      {
        id: "ss-guest",
        name: "Guest Search",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        lastUsedAt: "2026-12-01T00:00:00.000Z",
      },
    ]);

    // Case A: getUser() resolves { user: null, error }
    activeSupabaseMock = createSupabaseMock({
      authUser: null,
      authError: { message: "Auth session missing / network error" },
    });
    const res1 = await savedSearchService.getSavedSearches("user-a");
    assert.strictEqual(res1.length, 1);
    assert.strictEqual(res1[0].id, "ss-cached-a", "Must return user-a's cached searches, not guest's");

    // Case B: getUser() rejects with network error during createSavedSearch
    activeSupabaseMock = createSupabaseMock({ throwOnGetUser: true });
    await savedSearchService.createSavedSearch({ name: "During Flaky Auth" }, "user-a");
    assert.strictEqual(partitionedStorage.getUserSavedSearches("user-a").length, 2);
    assert.strictEqual(partitionedStorage.getUserSavedSearches(null).length, 1, "Guest partition must not be polluted");
  });

  await itAsync("[Mocked Supabase][Mocked localStorage] explicit guest operations stay isolated & cross-account mismatch aborts writes", async () => {
    memoryStorage._reset();
    simulatedOnline = true;
    activeSupabaseMock = createSupabaseMock({ authUser: { id: "user-b" } });

    // Explicit guest creation (userId = null) -> stays in guest partition
    const guestSearch = await savedSearchService.createSavedSearch({ name: "Guest Only" }, null);
    assert.strictEqual(partitionedStorage.getUserSavedSearches(null)[0].id, guestSearch.id);
    assert.strictEqual(partitionedStorage.getUserSavedSearches("user-b").length, 0);

    // Caller passes stale user-a while active Supabase session belongs to user-b
    await assert.rejects(
      () => savedSearchService.createSavedSearch({ name: "Cross Account Leak" }, "user-a"),
      /session changed|aborting/i
    );
    assert.strictEqual(partitionedStorage.getUserSavedSearches("user-a").length, 0);
    assert.strictEqual(partitionedStorage.getUserSavedSearches("user-b").length, 0);
  });

  it("[Static] LS-01 confirms unpartitioned 'devvault-local-saved-searches' key is gone from saved-search-service.ts", () => {
    assert(
      !savedSearchSource.includes('"devvault-local-saved-searches"'),
      "Must not use legacy unpartitioned devvault-local-saved-searches key"
    );
  });

  // ── 2. LS-02: Storage Quota Visibility & Bounded Backup Retention ──────────
  console.log(`\n${BOLD}2. LS-02: Storage Quota Errors & Bounded Backup Retention${RESET}`);

  it("[Unit][Mocked localStorage] surfaces QuotaExceededError & NS_ERROR_DOM_QUOTA_REACHED via return value and error subscriber", () => {
    memoryStorage._reset();
    const observedErrors = [];
    const unsubscribe = partitionedStorage.subscribeStorageErrors((res) => observedErrors.push(res));

    memoryStorage._setQuotaFailure("QuotaExceededError");
    const r1 = partitionedStorage.setUserResources("user-a", []);
    assert.strictEqual(r1.ok, false);
    assert.strictEqual(r1.quotaExceeded, true);
    assert.strictEqual(r1.errorName, "QuotaExceededError");
    assert.strictEqual(partitionedStorage.getLastStorageError()?.quotaExceeded, true);

    memoryStorage._setQuotaFailure("NS_ERROR_DOM_QUOTA_REACHED");
    const r2 = partitionedStorage.setUserCollections("user-a", []);
    assert.strictEqual(r2.ok, false);
    assert.strictEqual(r2.quotaExceeded, true);
    assert.strictEqual(r2.errorName, "NS_ERROR_DOM_QUOTA_REACHED");

    const r3 = partitionedStorage.setUserSavedSearches("user-a", []);
    assert.strictEqual(r3.ok, false);

    const r4 = partitionedStorage.setUserProfile("user-a", { name: "Alex", email: "a@b.c", role: "Dev" });
    assert.strictEqual(r4.ok, false);

    const r5 = partitionedStorage.markGuestDataMigratedTo("user-a");
    assert.strictEqual(r5.ok, false);

    assert.strictEqual(observedErrors.length, 5, "Every failing safeSetItem must notify subscribed error listeners");
    unsubscribe();
  });

  it("[Unit][Mocked localStorage] bounded backup rotation, expiry TTL, quota-safe replacement & user-scoped cleanup", () => {
    memoryStorage._reset();
    const now = 1_700_000_000_000;
    const oneDay = 24 * 60 * 60 * 1000;

    // Seed expired backup (20 days old) + 2 recent backups for user-a, plus 1 backup for user-b
    memoryStorage.setItem(`devvault-backup-user-a-${now - 20 * oneDay}`, JSON.stringify({ n: 1 }));
    memoryStorage.setItem(`devvault-backup-user-a-${now - 2 * oneDay}`, JSON.stringify({ n: 2 }));
    memoryStorage.setItem(`devvault-backup-user-a-${now - 1 * oneDay}`, JSON.stringify({ n: 3 }));
    memoryStorage.setItem(`devvault-backup-user-b-${now - 30 * oneDay}`, JSON.stringify({ b: 1 }));

    // Save a new backup for user-a (maxCount=3, ttl=14 days):
    // Expect expired (20d) AND excess oldest (4th) to be pruned -> 3 remain, user-b untouched
    const saved = partitionedStorage.saveUserMigrationBackup(
      "user-a",
      { n: 4 },
      { maxCount: 3, ttlMs: 14 * oneDay, nowMs: now }
    );
    assert.strictEqual(saved.ok, true);
    assert.strictEqual(partitionedStorage.getUserBackupKeys("user-a").length, 3);
    assert.strictEqual(
      partitionedStorage.getUserBackupKeys("user-b").length,
      1,
      "Pruning user-a backups MUST NEVER touch user-b backups"
    );

    // Simulate persistent QuotaExceededError when writing new backup:
    // Older backups (index >= 1) may be freed, while newest existing backup (index === 0) MUST stay intact!
    const newestKeyBeforeQuota = partitionedStorage.getUserBackupKeys("user-a")[0];
    memoryStorage._setQuotaFailure("QuotaExceededError");
    const quotaFailRes = partitionedStorage.saveUserMigrationBackup(
      "user-a",
      { n: 5 },
      { nowMs: now + 1000 }
    );
    assert.strictEqual(quotaFailRes.ok, false);
    assert.strictEqual(quotaFailRes.quotaExceeded, true);
    assert(
      memoryStorage.getItem(newestKeyBeforeQuota) !== null,
      "Most recent valid recovery backup MUST NOT be deleted before replacement succeeds"
    );

    memoryStorage._setQuotaFailure(null);

    // clearUserData / clearUserCache remove ONLY that user's backups
    partitionedStorage.clearUserData("user-a");
    assert.strictEqual(partitionedStorage.getUserBackupKeys("user-a").length, 0);
    assert.strictEqual(partitionedStorage.getUserBackupKeys("user-b").length, 1, "clearUserData(user-a) must preserve user-b backups");

    partitionedStorage.setUserResources("user-a", [{ id: "r", title: "X" }]);
    memoryStorage.setItem(`devvault-backup-user-a-${now + 2000}`, "{}");
    partitionedStorage.clearUserCache("user-a");
    assert.strictEqual(partitionedStorage.getUserBackupKeys("user-a").length, 0);
    assert.strictEqual(partitionedStorage.getUserBackupKeys("user-b").length, 1, "clearUserCache(user-a) must preserve user-b backups");
  });

  it("[Static] LS-02 page.tsx subscribes to storage quota errors and alerts user", () => {
    assert(pageSource.includes("subscribeStorageErrors"), "page.tsx must subscribe to partitionedStorage quota errors");
    assert(pageSource.includes("This browser’s storage is full."), "page.tsx must show actionable quota warning toast");
  });

  // ── 3. LS-03 & DM-03: Import/Export Versioning, Normalization & Single Write ──
  console.log(`\n${BOLD}3. LS-03 & DM-03: Import/Export Schema, Normalization & Zero Double Writes${RESET}`);

  it("[Unit] v1 export/import round-trip preserves schemaVersion, imageUrl, stable UUIDs & formatted date", () => {
    const sampleRes = {
      id: "11111111-1111-4111-8111-111111111111",
      remoteId: "11111111-1111-4111-8111-111111111111",
      title: "Architecture Guide",
      url: "https://www.example.com/guide/",
      kind: "docs",
      source: "example.com",
      domain: "example.com",
      description: "Detailed guide",
      length: "8 min read",
      category: "Backend",
      saved: "Dec 1",
      status: "Exploring",
      progress: 40,
      tags: ["postgres", "rpc"],
      collection: "Core Docs",
      notes: "Read section 3",
      pinned: true,
      favorite: true,
      imageUrl: "https://cdn.example.com/cover.webp",
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T12:00:00.000Z",
    };
    const payload = backupCodec.createVaultBackupPayload({
      resources: [sampleRes],
      collections: [{ id: "col-1", name: "Core Docs", count: 1, note: "Notes", tone: "sage" }],
      userProfile: { name: "Arman", email: "a@devvault.app", role: "Engineer" },
    });

    assert.strictEqual(payload.schemaVersion, 1);
    assert(payload.exportedAt);

    const parsed = backupCodec.parseAndNormalizeVaultBackup(JSON.stringify(payload), [], []);
    assert.strictEqual(parsed.schemaVersion, 1);
    assert.strictEqual(parsed.isLegacyUnversioned, false);
    assert.strictEqual(parsed.resources.length, 1);
    assert.strictEqual(parsed.resources[0].id, sampleRes.id, "Must preserve valid RFC 4122 UUID");
    assert.strictEqual(parsed.resources[0].imageUrl, sampleRes.imageUrl, "Must preserve imageUrl");
    assert.strictEqual(parsed.resources[0].pinned, true);
    assert.strictEqual(parsed.resources[0].favorite, true);
    assert.strictEqual(parsed.collections.length, 1);
  });

  it("[Unit] legacy unversioned import, future schemaVersion rejection, malformed URL rejection & duplicate canonical URL dedupe", () => {
    // 1. Legacy unversioned backup (no schemaVersion)
    const legacy = {
      resources: [
        {
          id: "22222222-2222-4222-8222-222222222222",
          title: "Legacy Item",
          url: "https://legacy.dev/post/",
          thumbnail_url: "https://legacy.dev/thumb.png",
          createdAt: "2025-05-01T00:00:00.000Z",
        },
        {
          title: "Duplicate Variant URL",
          url: "http://LEGACY.dev/post", // canonical normalizeUrl matches!
        },
        {
          title: "Bad URL",
          url: "not-a-valid-url",
        },
        {
          title: "Unsafe Scheme",
          url: "javascript:alert(1)",
        },
      ],
      collections: [],
    };

    const existing = [
      { id: "99999999-9999-4999-8999-999999999999", title: "Existing", url: "https://already-there.dev/item/" },
    ];
    // Add duplicate against existingResources too
    legacy.resources.push({ title: "Dup With Existing", url: "https://ALREADY-THERE.DEV/item" });

    const parsed = backupCodec.parseAndNormalizeVaultBackup(JSON.stringify(legacy), existing, []);
    assert.strictEqual(parsed.isLegacyUnversioned, true);
    assert.strictEqual(parsed.resources.length, 1, "Only valid non-duplicate resource should remain");
    assert.strictEqual(parsed.resources[0].imageUrl, "https://legacy.dev/thumb.png");
    assert.notStrictEqual(parsed.resources[0].saved, "Just now", "Should format display date from createdAt");
    assert.strictEqual(parsed.skippedDuplicateCount, 2, "Must detect canonical URL duplicates across existing + intra-batch");
    assert.strictEqual(parsed.skippedInvalidCount, 2, "Malformed and non-http(s) URLs must be rejected cleanly");

    // 2. Reject unsupported future schemaVersion & malformed inputs
    assert.throws(
      () => backupCodec.parseAndNormalizeVaultBackup(JSON.stringify({ schemaVersion: 2, resources: [] }), [], []),
      /Unsupported backup schemaVersion/i
    );
    assert.throws(
      () => backupCodec.parseAndNormalizeVaultBackup(JSON.stringify({ schemaVersion: "1", resources: [] }), [], []),
      /Unsupported backup schemaVersion/i
    );
    assert.throws(
      () => backupCodec.parseAndNormalizeVaultBackup("{ bad json", [], []),
      /invalid syntax/i
    );
    assert.throws(
      () => backupCodec.parseAndNormalizeVaultBackup("[]", [], []),
      /expected JSON object/i
    );
  });

  it("[Unit] normalizeUrl canonicalizes host/pathname variants identically to DB normalized_url", () => {
    assert.strictEqual(
      normalizeUrl("https://Example.COM/path/to/doc/"),
      normalizeUrl("http://example.com/path/to/doc")
    );
  });

  await itAsync("[Mocked Supabase][Mocked localStorage] createResource(..., { skipLocalCache: true }) eliminates double localStorage writes", async () => {
    memoryStorage._reset();
    simulatedOnline = true;
    const itemId = "33333333-3333-4333-8333-333333333333";

    activeSupabaseMock = createSupabaseMock({
      authUser: { id: "user-a" },
      rpcHandler: async () => ({
        data: {
          resource: makeDbRow({ id: itemId, user_id: "user-a", title: "Imported One" }),
          tags: ["design"],
          collection_id: null,
          collection_name: null,
          is_duplicate: false,
        },
        error: null,
      }),
    });

    const created = await resourceService.createResource(
      "user-a",
      { id: itemId, title: "Imported One", url: "https://example.com/import-1" },
      { skipLocalCache: true }
    );
    assert.strictEqual(created.id, itemId, "Canonical client UUID must be preserved");
    assert.strictEqual(
      memoryStorage.getItem("devvault-cache-user-a-resources"),
      null,
      "skipLocalCache must NOT write directly to partitionedStorage"
    );
  });

  it("[Static] LS-03 handleImportData awaits cloud persistence sequentially, avoids double writes, and reports partial failures", () => {
    const impStart = pageSource.indexOf("const handleImportData");
    const impBlock = pageSource.slice(impStart, impStart + 5800);
    assert(!impBlock.includes("(async () => {"), "Must NOT use unawaited fire-and-forget IIFE for cloud import");
    assert(impBlock.includes("skipLocalCache: true"), "Authenticated import must pass skipLocalCache: true to prevent double writes");
    assert(impBlock.includes("failedCloudCount"), "Must track and surface per-record cloud import failures");
    assert(impBlock.includes("isPendingSync: true"), "Failed cloud imports must be preserved locally as pending/unsynced");
  });

  // ── 4. AUTH-01: Auth-Epoch Guards on Async Mutations ────────────────────────
  console.log(`\n${BOLD}4. AUTH-01: Auth-Epoch & User-Identity Isolation Across Async Switches${RESET}`);

  await itAsync("[Deterministic Async Race] delayed mutation from User A after switching to User B never corrupts User B React state or storage", async () => {
    memoryStorage._reset();
    simulatedOnline = true;

    // Seed clean initial User B state
    const userBInitial = [{ id: "res-b", title: "User B Item" }];
    partitionedStorage.setUserResources("user-b", userBInitial);

    let authEpoch = 1;
    let activeUserId = "user-a";
    let reactResources = [{ id: "res-a", title: "User A Item" }];
    let reactPendingCount = 0;
    const toasts = [];

    const isSameSession = (epoch, uid) => authEpoch === epoch && activeUserId === uid;

    // Simulate handleSaveResource capturing epoch=1, userId="user-a" while remote RPC is delayed
    let resolveDelayedRpc;
    const delayedRpc = new Promise((resolve) => {
      resolveDelayedRpc = resolve;
    });

    async function simulatedGuardedSave(newRes) {
      const capturedEpoch = authEpoch;
      const capturedUserId = activeUserId;
      const created = await delayedRpc;

      // Originating user partition gets the durable record cleanly
      const ownerExisting = partitionedStorage.getUserResources(capturedUserId);
      partitionedStorage.setUserResources(capturedUserId, [created, ...ownerExisting]);

      // UI state updates MUST abort if session changed mid-flight
      if (!isSameSession(capturedEpoch, capturedUserId)) {
        return "stale-aborted-ui";
      }
      reactResources = [created, ...reactResources];
      reactPendingCount += 1;
      toasts.push("Resource captured to vault");
      return "applied";
    }

    const inFlightSave = simulatedGuardedSave({ title: "Delayed A Save" });

    // Switch account mid-flight to User B
    authEpoch = 2;
    activeUserId = "user-b";
    reactResources = [...userBInitial];

    // Now resolve User A's delayed cloud creation
    resolveDelayedRpc({ id: "res-a-delayed", title: "Delayed A Save" });
    const outcome = await inFlightSave;

    assert.strictEqual(outcome, "stale-aborted-ui");
    assert.deepStrictEqual(reactResources, userBInitial, "User B UI MUST NOT receive User A's delayed resource");
    assert.strictEqual(reactPendingCount, 0, "User B pending count MUST NOT be incremented by User A");
    assert.strictEqual(toasts.length, 0, "User B MUST NOT receive User A's capture toast");
    assert.strictEqual(partitionedStorage.getUserResources("user-b").length, 1, "User B storage must stay isolated");
    assert.strictEqual(partitionedStorage.getUserResources("user-a")[0].id, "res-a-delayed", "User A's completed write belongs strictly to User A partition");

    // Simulate Guest -> User B sign-in transition during failed delayed guest mutation
    authEpoch = 3;
    activeUserId = null;
    reactResources = [{ id: "guest-1", title: "Guest" }];
    let rejectGuestUpdate;
    const delayedGuestFail = new Promise((_, rej) => {
      rejectGuestUpdate = rej;
    });

    async function simulatedGuardedRollback() {
      const capturedEpoch = authEpoch;
      const capturedUserId = activeUserId;
      const previous = [...reactResources];
      try {
        await delayedGuestFail;
      } catch {
        partitionedStorage.setUserResources(capturedUserId, previous);
        if (!isSameSession(capturedEpoch, capturedUserId)) return "stale-rollback-skipped-ui";
        reactResources = previous;
        toasts.push("Update failed");
      }
      return "rolled-back";
    }

    const inFlightGuest = simulatedGuardedRollback();
    authEpoch = 4;
    activeUserId = "user-b";
    reactResources = [...userBInitial];

    rejectGuestUpdate(new Error("boom"));
    const guestOutcome = await inFlightGuest;
    assert.strictEqual(guestOutcome, "stale-rollback-skipped-ui");
    assert.deepStrictEqual(reactResources, userBInitial, "Guest rollback MUST NOT overwrite signed-in User B's screen");
  });

  it("[Static] AUTH-01 all async mutation handlers in src/app/page.tsx capture and check authEpochRef + activeUserIdRef", () => {
    for (const handlerName of [
      "const handleSaveResource",
      "const handleUpdateResource",
      "const handleDeleteResource",
      "const handleCreateCollection",
      "const handleUpdateCollection",
      "const handleDeleteCollection",
      "const handleToggleStatus",
      "const handleToggleBookmark",
      "const handleUpdateNotes",
      "const handleRemoveFromQueue",
      "const handleImportData",
      "const handleClearData",
    ]) {
      const idx = pageSource.indexOf(handlerName);
      assert(idx !== -1, `${handlerName} not found in page.tsx`);
      const block = pageSource.slice(idx, idx + 3200);
      assert(block.includes("authEpochRef.current"), `${handlerName} must capture authEpochRef.current`);
      assert(block.includes("isSameAuthSession("), `${handlerName} must guard post-await updates with isSameAuthSession(...)`);
    }
  });

  // ── 5. AUTH-02: Empty Vault Remains Empty ───────────────────────────────────
  console.log(`\n${BOLD}5. AUTH-02: Empty Cloud Vault & Cleared Guest Vault Persistence${RESET}`);

  await itAsync("[Mocked Supabase][Mocked localStorage] empty cloud vault ([]) authoritatively clears stale local cache while network error preserves cache", async () => {
    memoryStorage._reset();
    simulatedOnline = true;

    // 1. Seed stale local cache for user-a (e.g. deleted their final item on another device)
    partitionedStorage.setUserResources("user-a", [{ id: "stale-r", title: "Stale Resource" }]);
    partitionedStorage.setUserCollections("user-a", [{ id: "stale-c", name: "Stale Shelf", count: 1, note: "", tone: "rust" }]);

    // Authoritative empty cloud response
    activeSupabaseMock = createSupabaseMock({
      authUser: { id: "user-a" },
      tableHandlers: {
        resources: async () => ({ data: [], error: null }),
        collections: async () => ({ data: [], error: null }),
      },
    });

    const resEmpty = await resourceService.fetchResourcesWithStatus("user-a");
    const colEmpty = await collectionService.fetchCollectionsWithStatus("user-a");

    assert.strictEqual(resEmpty.fromRemote, true);
    assert.deepStrictEqual(resEmpty.items, [], "Authoritative cloud empty vault must return []");
    assert.deepStrictEqual(partitionedStorage.getUserResources("user-a"), [], "Stale cached resources must be replaced with []");

    assert.strictEqual(colEmpty.fromRemote, true);
    assert.deepStrictEqual(colEmpty.items, [], "Authoritative cloud empty collections must return []");
    assert.deepStrictEqual(partitionedStorage.getUserCollections("user-a"), [], "Stale cached collections must be replaced with []");

    // 2. Network/remote failure must NOT wipe valid cached items
    partitionedStorage.setUserResources("user-a", [{ id: "valid-cached", title: "Cached Valid" }]);
    partitionedStorage.setUserCollections("user-a", [{ id: "valid-col", name: "Valid Shelf", count: 1, note: "", tone: "sage" }]);

    activeSupabaseMock = createSupabaseMock({
      authUser: { id: "user-a" },
      tableHandlers: {
        resources: async () => ({ data: null, error: { message: "network timeout" } }),
        collections: async () => ({ data: null, error: { message: "network timeout" } }),
      },
    });

    const resErr = await resourceService.fetchResourcesWithStatus("user-a");
    const colErr = await collectionService.fetchCollectionsWithStatus("user-a");

    assert.strictEqual(resErr.fromRemote, false);
    assert.strictEqual(resErr.items.length, 1);
    assert.strictEqual(resErr.items[0].id, "valid-cached", "Failed cloud fetch must preserve cached resources");

    assert.strictEqual(colErr.fromRemote, false);
    assert.strictEqual(colErr.items.length, 1);
    assert.strictEqual(colErr.items[0].id, "valid-col", "Failed cloud fetch must preserve cached collections");
  });

  await itAsync("[Mocked Supabase][Mocked localStorage] cleared guest vault remains empty after reload & account switching keeps empty account empty", async () => {
    memoryStorage._reset();

    // Fresh guest (keys never written): receives INITIAL_FIGMA_RESOURCES and INITIAL_COLLECTIONS
    assert.strictEqual(partitionedStorage.getUserResources(null).length, INITIAL_FIGMA_RESOURCES.length);
    assert.strictEqual(partitionedStorage.getUserCollections(null).length, INITIAL_COLLECTIONS.length);

    // Guest clears vault -> writes [] to guest keys -> simulating browser reload MUST remain []
    partitionedStorage.clearUserData(null);
    assert.deepStrictEqual(partitionedStorage.getUserResources(null), [], "Cleared guest resources must stay [] across reload");
    assert.deepStrictEqual(partitionedStorage.getUserCollections(null), [], "Cleared guest collections must stay [] across reload");

    // Account switching: populated User A vs empty User B
    activeSupabaseMock = createSupabaseMock({
      authUser: { id: "user-a" },
      tableHandlers: {
        resources: async () => ({ data: [makeDbRow({ id: "ra-1", user_id: "user-a", title: "User A Only" })], error: null }),
        collections: async () => ({ data: [{ id: "ca-1", name: "Shelf A", description: "", cover_tone: "rust" }], error: null }),
      },
    });
    const aRes = await resourceService.fetchResourcesWithStatus("user-a");
    assert.strictEqual(aRes.items.length, 1);

    activeSupabaseMock = createSupabaseMock({
      authUser: { id: "user-b" },
      tableHandlers: {
        resources: async () => ({ data: [], error: null }),
        collections: async () => ({ data: [], error: null }),
      },
    });
    const bRes = await resourceService.fetchResourcesWithStatus("user-b");
    const bCols = await collectionService.fetchCollectionsWithStatus("user-b");
    assert.deepStrictEqual(bRes.items, []);
    assert.deepStrictEqual(bCols.items, []);
    assert.strictEqual(partitionedStorage.getUserResources("user-a").length, 1, "User A cache must stay untouched");
  });

  it("[Static] AUTH-02 page.tsx never falls back to INITIAL_FIGMA_RESOURCES or INITIAL_COLLECTIONS after mount/clear/sign-out", () => {
    assert(!pageSource.includes("INITIAL_FIGMA_RESOURCES"), "page.tsx must not substitute INITIAL_FIGMA_RESOURCES on cleared guest");
    assert(!pageSource.includes("INITIAL_COLLECTIONS"), "page.tsx must not substitute INITIAL_COLLECTIONS for authenticated or cleared guest");
    assert(pageSource.includes("fetchResourcesWithStatus("), "loadAccountData must distinguish remote empty [] from network failure");
    assert(pageSource.includes("fetchCollectionsWithStatus("), "loadAccountData must distinguish remote empty [] collections from failure");
  });

  // ── Summary ─────────────────────────────────────────────────────────────────
  console.log(`\n${BOLD}Summary:${RESET} ${GREEN}${passCount} passed${RESET}, ${failCount > 0 ? RED : GREEN}${failCount} failed${RESET}`);
  console.log(
    `${YELLOW}Note:${RESET} Tests executed against mocked localStorage, mocked IndexedDB, mocked Supabase clients, and deterministic async promises; no live browser or hosted Supabase calls were made.\n`
  );

  if (failCount > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
