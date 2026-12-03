/**
 * DevVault — Phase 08 Workstream 3 Verification Suite
 * IndexedDB Resilience, Offline Queue Integrity & Cross-Tab Coordination
 * (LS-04, LS-05, NET-01, NET-02, NET-03, NET-04, DB-05 deferred)
 *
 * Test classifications are explicitly tagged per assertion:
 *   [Static]                  — Source code contract / wiring check
 *   [Unit]                    — Direct execution of TS helpers via jiti
 *   [Mocked IDB]              — Execution against in-memory IDBFactory with failure injection
 *   [Mocked localStorage]     — Execution against in-memory Storage + storage events
 *   [Mocked Supabase]         — Execution against mocked Supabase Auth / PostgREST / RPC client
 *   [Cross-Tab Sim]           — Multi-instance CrossTabSyncEngine / OfflineSyncService race tests
 *
 * Note: Live browser E2E, real multi-tab browser processes, and live hosted Supabase calls
 * were NOT performed on this machine.
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const Module = require("module");

const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const CYAN = "\x1b[36m";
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

// ─── Storage & Window Environment Mock ────────────────────────────────────────

function createStorageMock() {
  const store = new Map();
  return {
    get length() {
      return store.size;
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null;
    },
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(String(key), String(value));
    },
    removeItem(key) {
      store.delete(String(key));
    },
    clear() {
      store.clear();
    },
  };
}

const windowListeners = new Map();
const localStorageMock = createStorageMock();
const sessionStorageMock = createStorageMock();

global.window = {
  localStorage: localStorageMock,
  sessionStorage: sessionStorageMock,
  addEventListener(type, listener) {
    if (!windowListeners.has(type)) windowListeners.set(type, new Set());
    windowListeners.get(type).add(listener);
  },
  removeEventListener(type, listener) {
    windowListeners.get(type)?.delete(listener);
  },
  dispatchEvent(event) {
    const listeners = windowListeners.get(event.type);
    if (!listeners) return true;
    for (const fn of Array.from(listeners)) {
      fn(event);
    }
    return true;
  },
};
global.localStorage = localStorageMock;
global.sessionStorage = sessionStorageMock;
global.navigator = { onLine: true };

// ─── Simulated BroadcastChannel Hub ───────────────────────────────────────────

const bcChannels = new Map();
class MockBroadcastChannel {
  constructor(name) {
    this.name = name;
    this.onmessage = null;
    this.closed = false;
    if (!bcChannels.has(name)) bcChannels.set(name, new Set());
    bcChannels.get(name).add(this);
  }
  postMessage(data) {
    if (this.closed) return;
    const peers = bcChannels.get(this.name) || new Set();
    for (const peer of peers) {
      if (peer !== this && !peer.closed && typeof peer.onmessage === "function") {
        peer.onmessage({ data });
      }
    }
  }
  close() {
    this.closed = true;
    bcChannels.get(this.name)?.delete(this);
  }
}
global.BroadcastChannel = MockBroadcastChannel;

// ─── In-Memory IndexedDB Mock with Failure Injection ──────────────────────────

function createMockIndexedDB() {
  const storesData = new Map(); // storeName -> Map<key, record>
  const state = {
    openCount: 0,
    deleteDatabaseCalls: 0,
    failNextOpen: null,
    blockNextOpen: false,
    failNextTxMode: null, // "error" | "abort" | null
    deferredOpen: null,
    activeConnections: [],
  };

  function makeRequest(executor) {
    const req = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
      onblocked: null,
    };
    setTimeout(() => executor(req), 0);
    return req;
  }

  function buildDB(name, version) {
    const objectStoreNames = {
      contains: (storeName) => storesData.has(storeName),
    };

    let rwLock = Promise.resolve();
    const db = {
      name,
      version,
      objectStoreNames,
      onversionchange: null,
      onclose: null,
      closed: false,
      createObjectStore(storeName) {
        if (!storesData.has(storeName)) storesData.set(storeName, new Map());
        return {
          createIndex() {
            return {};
          },
        };
      },
      close() {
        db.closed = true;
      },
      transaction(storeName, mode) {
        if (db.closed) {
          throw new Error("InvalidStateError: database connection is closing");
        }
        let releaseLock = null;
        let readyPromise = Promise.resolve();
        if (mode === "readwrite") {
          const prev = rwLock;
          let nextResolve;
          rwLock = new Promise((r) => {
            nextResolve = r;
          });
          releaseLock = nextResolve;
          readyPromise = prev;
        }
        const tx = {
          mode,
          error: null,
          oncomplete: null,
          onerror: null,
          onabort: null,
          _aborted: false,
          _pendingOps: 0,
          _scheduledComplete: false,
          abort() {
            tx._aborted = true;
            tx.error = new Error("Transaction aborted");
            setTimeout(() => {
              if (releaseLock) releaseLock();
              if (typeof tx.onabort === "function") tx.onabort({ target: tx });
            }, 0);
          },
          objectStore(targetStore) {
            if (!storesData.has(targetStore)) {
              storesData.set(targetStore, new Map());
            }
            const map = storesData.get(targetStore);
            // Snapshot for rollback on abort/error
            const snapshot = new Map();
            for (const [k, v] of map.entries()) {
              snapshot.set(k, JSON.parse(JSON.stringify(v)));
            }

            const scheduleComplete = () => {
              if (tx._scheduledComplete || tx._aborted) return;
              tx._scheduledComplete = true;
              setTimeout(() => {
                if (tx._aborted) return;
                if (state.failNextTxMode === "abort") {
                  state.failNextTxMode = null;
                  storesData.set(targetStore, snapshot);
                  tx._aborted = true;
                  tx.error = new Error("Injected transaction abort");
                  if (releaseLock) releaseLock();
                  if (typeof tx.onabort === "function") tx.onabort({ target: tx });
                  return;
                }
                if (state.failNextTxMode === "error") {
                  state.failNextTxMode = null;
                  storesData.set(targetStore, snapshot);
                  tx.error = new Error("Injected transaction error");
                  if (releaseLock) releaseLock();
                  if (typeof tx.onerror === "function") tx.onerror({ target: tx });
                  return;
                }
                if (releaseLock) releaseLock();
                if (typeof tx.oncomplete === "function") tx.oncomplete({ target: tx });
              }, 2);
            };

            const wrapOp = (fn) => {
              const req = { result: undefined, error: null, onsuccess: null, onerror: null };
              readyPromise.then(() => {
                setTimeout(() => {
                  if (tx._aborted) return;
                  try {
                    req.result = fn();
                    if (typeof req.onsuccess === "function") req.onsuccess({ target: req });
                    scheduleComplete();
                  } catch (err) {
                    req.error = err;
                    if (typeof req.onerror === "function") req.onerror({ target: req });
                  }
                }, 0);
              });
              return req;
            };

            return {
              put(val) {
                return wrapOp(() => {
                  const key = val.queueId ?? val.id;
                  map.set(key, JSON.parse(JSON.stringify(val)));
                  return key;
                });
              },
              get(id) {
                return wrapOp(() => {
                  const found = map.get(id);
                  return found ? JSON.parse(JSON.stringify(found)) : undefined;
                });
              },
              delete(id) {
                return wrapOp(() => {
                  map.delete(id);
                  return undefined;
                });
              },
              clear() {
                return wrapOp(() => {
                  map.clear();
                  return undefined;
                });
              },
              getAll() {
                return wrapOp(() =>
                  Array.from(map.values()).map((v) => JSON.parse(JSON.stringify(v)))
                );
              },
              index(indexName) {
                return {
                  getAll(key) {
                    return wrapOp(() =>
                      Array.from(map.values())
                        .filter((v) => v[indexName] === key)
                        .map((v) => JSON.parse(JSON.stringify(v)))
                    );
                  },
                };
              },
            };
          },
        };
        return tx;
      },
    };
    state.activeConnections.push(db);
    return db;
  }

  const factory = {
    _state: state,
    _storesData: storesData,
    reset() {
      storesData.clear();
      state.openCount = 0;
      state.deleteDatabaseCalls = 0;
      state.failNextOpen = null;
      state.blockNextOpen = false;
      state.failNextTxMode = null;
      state.deferredOpen = null;
      state.activeConnections = [];
    },
    triggerVersionChange() {
      for (const conn of state.activeConnections) {
        if (!conn.closed && typeof conn.onversionchange === "function") {
          conn.onversionchange({});
        }
      }
    },
    open(name, version) {
      state.openCount += 1;
      return makeRequest((req) => {
        if (state.deferredOpen) {
          const d = state.deferredOpen;
          state.deferredOpen = null;
          d.promise.then(() => {
            const db = buildDB(name, version);
            req.result = db;
            if (!storesData.has("capture_queue") && typeof req.onupgradeneeded === "function") {
              req.onupgradeneeded({ target: { result: db } });
            }
            if (typeof req.onsuccess === "function") req.onsuccess({ target: req });
          });
          return;
        }
        if (state.blockNextOpen) {
          state.blockNextOpen = false;
          if (typeof req.onblocked === "function") req.onblocked({ target: req });
          return;
        }
        if (state.failNextOpen) {
          req.error = state.failNextOpen;
          state.failNextOpen = null;
          if (typeof req.onerror === "function") req.onerror({ target: req });
          return;
        }
        const db = buildDB(name, version);
        req.result = db;
        if (!storesData.has("capture_queue") && typeof req.onupgradeneeded === "function") {
          req.onupgradeneeded({ target: { result: db } });
        }
        if (typeof req.onsuccess === "function") req.onsuccess({ target: req });
      });
    },
    deleteDatabase() {
      state.deleteDatabaseCalls += 1;
      return makeRequest((req) => {
        if (typeof req.onsuccess === "function") req.onsuccess({ target: req });
      });
    },
  };

  return factory;
}

const mockIDB = createMockIndexedDB();
global.indexedDB = mockIDB;
global.window.indexedDB = mockIDB;
global.IDBKeyRange = { only: (val) => val };

// ─── Supabase Mock Setup ──────────────────────────────────────────────────────

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://mock-devvault.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "mock-anon-key-ws3";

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
    getUser: () =>
      activeSupabaseMock?.auth?.getUser
        ? activeSupabaseMock.auth.getUser()
        : Promise.resolve({ data: { user: null }, error: null }),
    getSession: () =>
      activeSupabaseMock?.auth?.getSession
        ? activeSupabaseMock.auth.getSession()
        : Promise.resolve({ data: { session: null }, error: null }),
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

const {
  offlineQueueDB,
  generateStableUuid,
  normalizeQueueStatus,
} = jiti("@/lib/offline/offline-queue-db");
const {
  CrossTabSyncEngine,
  crossTabSync,
  CROSS_TAB_STORAGE_SIGNAL_KEY,
} = jiti("@/lib/sync/cross-tab-sync");
const { partitionedStorage } = jiti("@/lib/storage/partitioned-storage");
const { resourceCache } = jiti("@/lib/cache/resource-cache");
const { OfflineSyncService, offlineSyncService } = jiti("@/services/offline-sync-service");
const { resourceService } = jiti("@/services/resource-service");
const { collectionService } = jiti("@/services/collection-service");
const { parseAndNormalizeVaultBackup } = jiti("@/lib/storage/backup-codec");

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";

async function resetAllState() {
  localStorageMock.clear();
  sessionStorageMock.clear();
  mockIDB.reset();
  global.indexedDB = mockIDB;
  global.window.indexedDB = mockIDB;
  global.navigator.onLine = true;
  activeSupabaseMock = null;
  offlineSyncService.cancel();
  offlineQueueDB.resetRecoveryState();
  await offlineQueueDB.clear();
  resourceCache.clear();
}

function makeResource(overrides = {}) {
  return {
    id: generateStableUuid(),
    title: "Test Resource",
    url: "https://example.com/article",
    domain: "example.com",
    kind: "article",
    tags: ["react"],
    collection: "Reading",
    createdAt: "2026-12-03",
    summary: "Summary",
    ...overrides,
  };
}

function makeCollection(overrides = {}) {
  return {
    id: generateStableUuid(),
    name: "Reading",
    description: "Offline collection",
    tone: "rust",
    ...overrides,
  };
}

async function run() {
  console.log(`\n${BOLD}${CYAN}=== Phase 08 Workstream 3 Verification Suite ===${RESET}\n`);

  // ─── WS3-A (LS-04): IndexedDB Lifecycle Resilience ──────────────────────────
  console.log(`${BOLD}WS3-A (LS-04): IndexedDB Lifecycle Resilience${RESET}`);

  await itAsync("[Mocked IDB] Falls back cleanly when indexedDB is unavailable without throwing", async () => {
    await resetAllState();
    global.indexedDB = undefined;
    global.window.indexedDB = undefined;
    offlineQueueDB.resetRecoveryState();

    const rec = await offlineQueueDB.enqueue({
      ownerUserId: USER_A,
      operationType: "resource_create",
      resourcePayload: makeResource(),
    });
    assert.ok(rec.queueId);
    assert.strictEqual(offlineQueueDB.isDurable(), false);
    assert.strictEqual(offlineQueueDB.getStorageHealth().mode, "unsupported");
    const pending = await offlineQueueDB.getPendingForUser(USER_A);
    assert.strictEqual(pending.length, 1);
    assert.strictEqual(pending[0].queueId, rec.queueId);
  });

  await itAsync("[Mocked IDB] Initial open failure enters temporary cooldown and recovers cleanly once IDB heals", async () => {
    await resetAllState();
    mockIDB._state.failNextOpen = new Error("Transient IDB open failure");

    const rec1 = await offlineQueueDB.enqueue({
      ownerUserId: USER_A,
      operationType: "resource_create",
      resourcePayload: makeResource({ title: "During outage" }),
    });
    assert.strictEqual(offlineQueueDB.isDurable(), false);
    assert.strictEqual(offlineQueueDB.getStorageHealth().mode, "memory-fallback");
    assert.ok((offlineQueueDB.getStorageHealth().retryAfterMs ?? 0) > 0);

    // Reset cooldown / simulate recovery window elapsed
    offlineQueueDB.resetRecoveryState();
    const rec2 = await offlineQueueDB.enqueue({
      ownerUserId: USER_A,
      operationType: "resource_create",
      resourcePayload: makeResource({ title: "After recovery" }),
    });

    assert.strictEqual(offlineQueueDB.isDurable(), true);
    assert.strictEqual(offlineQueueDB.getStorageHealth().mode, "indexeddb");
    // Merged read returns BOTH memory-fallback rec1 and IDB rec2
    const pending = await offlineQueueDB.getPendingForUser(USER_A);
    assert.strictEqual(pending.length, 2);
    assert.ok(pending.some((p) => p.queueId === rec1.queueId));
    assert.ok(pending.some((p) => p.queueId === rec2.queueId));
    assert.strictEqual(mockIDB._state.deleteDatabaseCalls, 0);
  });

  await itAsync("[Mocked IDB] Blocked open & onversionchange close connection safely without deleteDatabase", async () => {
    await resetAllState();
    mockIDB._state.blockNextOpen = true;

    await offlineQueueDB.enqueue({
      ownerUserId: USER_A,
      operationType: "resource_create",
      resourcePayload: makeResource({ title: "Blocked open" }),
    });
    assert.strictEqual(offlineQueueDB.getStorageHealth().mode, "memory-fallback");
    assert.strictEqual(offlineQueueDB.getStorageHealth().blocked, true);

    offlineQueueDB.resetRecoveryState();
    await offlineQueueDB.getPendingForUser(USER_A);
    assert.strictEqual(offlineQueueDB.isDurable(), true);

    // Simulate another tab upgrading DB version
    mockIDB.triggerVersionChange();
    const health = offlineQueueDB.getStorageHealth();
    assert.strictEqual(health.lastError, null);
    assert.strictEqual(mockIDB._state.deleteDatabaseCalls, 0);
  });

  await itAsync("[Mocked IDB] Concurrent openDB calls share a single in-flight open request", async () => {
    await resetAllState();
    mockIDB._state.openCount = 0;
    let resolveDeferred;
    mockIDB._state.deferredOpen = {
      promise: new Promise((r) => {
        resolveDeferred = r;
      }),
    };

    const p1 = offlineQueueDB.getPendingForUser(USER_A);
    const p2 = offlineQueueDB.getPendingForUser(USER_A);
    const p3 = offlineQueueDB.getPendingForUser(USER_A);

    setTimeout(() => resolveDeferred(), 5);
    await Promise.all([p1, p2, p3]);
    assert.strictEqual(mockIDB._state.openCount, 1);
  });

  await itAsync("[Mocked IDB] Transaction abort and transaction error fall back safely without data loss", async () => {
    await resetAllState();
    // Warm up DB
    await offlineQueueDB.getPendingForUser(USER_A);

    mockIDB._state.failNextTxMode = "abort";
    const r1 = await offlineQueueDB.enqueue({
      ownerUserId: USER_A,
      operationType: "resource_create",
      resourcePayload: makeResource({ title: "Aborted tx" }),
    });
    assert.strictEqual(offlineQueueDB.getStorageHealth().mode, "memory-fallback");

    offlineQueueDB.resetRecoveryState();
    mockIDB._state.failNextTxMode = "error";
    const r2 = await offlineQueueDB.enqueue({
      ownerUserId: USER_A,
      operationType: "resource_create",
      resourcePayload: makeResource({ title: "Errored tx" }),
    });
    assert.strictEqual(offlineQueueDB.getStorageHealth().mode, "memory-fallback");

    const all = await offlineQueueDB.getPendingForUser(USER_A);
    assert.ok(all.some((r) => r.queueId === r1.queueId));
    assert.ok(all.some((r) => r.queueId === r2.queueId));
  });

  // ─── WS3-B (LS-05): Cross-Tab Synchronization ───────────────────────────────
  console.log(`\n${BOLD}WS3-B (LS-05): Cross-Tab Synchronization${RESET}`);

  await itAsync("[Cross-Tab Sim] Two tabs receive same-user mutations, suppress self-loops, and enforce user/epoch isolation", async () => {
    await resetAllState();
    const tab1 = new CrossTabSyncEngine("tab-1");
    const tab2 = new CrossTabSyncEngine("tab-2");
    const tab1Events = [];
    const tab2Events = [];

    let tab2User = USER_A;
    let tab2Epoch = 1;

    const unsub1 = tab1.subscribe({
      getActiveUserId: () => USER_A,
      getAuthEpoch: () => 1,
      onEvent: (ev) => tab1Events.push(ev),
    });
    const unsub2 = tab2.subscribe({
      getActiveUserId: () => tab2User,
      getAuthEpoch: () => tab2Epoch,
      onEvent: (ev) => tab2Events.push(ev),
    });

    // Tab 1 publishes mutation for USER_A: Tab 2 receives, Tab 1 ignores self
    tab1.publish("RESOURCES_MUTATED", USER_A, 1);
    assert.strictEqual(tab1Events.length, 0);
    assert.strictEqual(tab2Events.length, 1);
    assert.strictEqual(tab2Events[0].type, "RESOURCES_MUTATED");

    // User isolation: Tab 1 publishes for USER_B, Tab 2 (signed in as USER_A) ignores it
    tab1.publish("COLLECTIONS_MUTATED", USER_B, 1);
    assert.strictEqual(tab2Events.length, 1);

    // Guest isolation: Tab 1 publishes for null (guest), Tab 2 (USER_A) ignores it
    tab1.publish("RESOURCES_MUTATED", null, 0);
    assert.strictEqual(tab2Events.length, 1);

    // Duplicate eventId dedupe & stale timestamp guard
    const rawEvent = {
      eventId: "fixed-evt-1",
      seq: 1,
      sourceTabId: "tab-1",
      ownerUserId: USER_A,
      authEpoch: 1,
      type: "QUEUE_UPDATED",
      timestamp: Date.now() + 5000,
    };
    tab2.handleIncomingRaw(rawEvent);
    tab2.handleIncomingRaw(rawEvent); // duplicate ignored
    assert.strictEqual(tab2Events.length, 2);

    // Out-of-order stale timestamp on same stream ignored
    tab2.handleIncomingRaw({
      eventId: "fixed-evt-2",
      seq: 2,
      sourceTabId: "tab-1",
      ownerUserId: USER_A,
      authEpoch: 1,
      type: "QUEUE_UPDATED",
      timestamp: Date.now() - 1000,
    });
    assert.strictEqual(tab2Events.length, 2);

    // Cleanup via destroy()
    unsub1();
    unsub2();
    tab1.destroy();
    tab2.destroy();
  });

  await itAsync("[Mocked localStorage] Falls back to storage event when BroadcastChannel is unavailable", async () => {
    await resetAllState();
    const savedBC = global.BroadcastChannel;
    global.BroadcastChannel = undefined;

    try {
      const tab1 = new CrossTabSyncEngine("tab-ls-1");
      const tab2 = new CrossTabSyncEngine("tab-ls-2");
      const received = [];

      tab2.subscribe({
        getActiveUserId: () => USER_A,
        getAuthEpoch: () => 2,
        onEvent: (ev) => received.push(ev),
      });

      tab1.publish("CACHE_INVALIDATED", USER_A, 2);
      const raw = localStorageMock.getItem(CROSS_TAB_STORAGE_SIGNAL_KEY);
      assert.ok(raw, "Signal written to localStorage");

      // Simulate browser firing StorageEvent in Tab 2
      global.window.dispatchEvent({
        type: "storage",
        key: CROSS_TAB_STORAGE_SIGNAL_KEY,
        newValue: raw,
      });

      assert.strictEqual(received.length, 1);
      assert.strictEqual(received[0].type, "CACHE_INVALIDATED");

      tab1.destroy();
      tab2.destroy();
    } finally {
      global.BroadcastChannel = savedBC;
    }
  });

  // ─── WS3-C (NET-01): Atomic IndexedDB Queue Leases ─────────────────────────
  console.log(`\n${BOLD}WS3-C (NET-01): Atomic IndexedDB Queue Leases${RESET}`);

  await itAsync("[Cross-Tab Sim] Two tabs compete for lease: only one wins; expired lease can be taken over", async () => {
    await resetAllState();
    const rec = await offlineQueueDB.enqueue({
      ownerUserId: USER_A,
      operationType: "resource_create",
      resourcePayload: makeResource({ title: "Lease race" }),
    });

    const [lease1, lease2] = await Promise.all([
      offlineQueueDB.acquireLease(rec.queueId, "tab-alpha", 30_000),
      offlineQueueDB.acquireLease(rec.queueId, "tab-beta", 30_000),
    ]);

    const acquiredCount = [lease1.acquired, lease2.acquired].filter(Boolean).length;
    assert.strictEqual(acquiredCount, 1, "Only one tab may acquire the lease");

    const winner = lease1.acquired
      ? { tab: "tab-alpha", token: lease1.record.leaseToken }
      : { tab: "tab-beta", token: lease2.record.leaseToken };
    const loserTab = lease1.acquired ? "tab-beta" : "tab-alpha";

    // Renew succeeds for winner, fails for loser
    const renewedWinner = await offlineQueueDB.renewLease(rec.queueId, winner.tab, winner.token, 30_000);
    assert.strictEqual(renewedWinner, true);
    const renewedLoser = await offlineQueueDB.renewLease(rec.queueId, loserTab, "wrong-token", 30_000);
    assert.strictEqual(renewedLoser, false);

    // Stale owner acknowledge fails with lease_lost
    const staleAck = await offlineQueueDB.acknowledgeLease(rec.queueId, loserTab, "wrong-token", {
      status: "completed",
    });
    assert.strictEqual(staleAck.ok, false);
    assert.strictEqual(staleAck.reason, "lease_lost");

    // Simulate expired lease
    await offlineQueueDB.updateRecord(rec.queueId, {
      leaseExpiresAt: Date.now() - 5000,
    });

    // Another tab can now take over expired lease while preserving idempotencyKey
    const takeover = await offlineQueueDB.acquireLease(rec.queueId, loserTab, 30_000);
    assert.strictEqual(takeover.acquired, true);
    assert.strictEqual(takeover.record.idempotencyKey, rec.idempotencyKey);
    assert.strictEqual(takeover.record.operationId, rec.operationId);

    const validAck = await offlineQueueDB.acknowledgeLease(
      rec.queueId,
      loserTab,
      takeover.record.leaseToken,
      { status: "completed" }
    );
    assert.strictEqual(validAck.ok, true);
  });

  await itAsync("[Mocked IDB] Crash recovery resets stale processing records to pending without dropping idempotencyKey", async () => {
    await resetAllState();
    const rec = await offlineQueueDB.enqueue({
      ownerUserId: USER_A,
      operationType: "resource_create",
      resourcePayload: makeResource({ title: "Crashed tab item" }),
    });
    await offlineQueueDB.updateRecord(rec.queueId, {
      status: "processing",
      leaseOwnerId: "dead-tab",
      leaseToken: "dead-token",
      leaseExpiresAt: Date.now() - 10_000,
      updatedAt: Date.now() - 10_000,
    });

    const recovered = await offlineQueueDB.recoverStaleSyncingRecords();
    assert.strictEqual(recovered, 1);

    const pending = await offlineQueueDB.getPendingForUser(USER_A);
    assert.strictEqual(pending.length, 1);
    assert.strictEqual(pending[0].status, "pending");
    assert.strictEqual(pending[0].idempotencyKey, rec.idempotencyKey);
  });

  // ─── WS3-D (NET-02): Authoritative Queue Status & Summary ──────────────────
  console.log(`\n${BOLD}WS3-D (NET-02): Authoritative Queue Status & Summary${RESET}`);

  await itAsync("[Mocked IDB] Queue summary separates active vs failed_permanent and supports manual retry", async () => {
    await resetAllState();
    assert.strictEqual(normalizeQueueStatus("syncing"), "processing");
    assert.strictEqual(normalizeQueueStatus("failed"), "failed_permanent");
    assert.strictEqual(normalizeQueueStatus("failed_retryable"), "failed_retryable");

    const rPending = await offlineQueueDB.enqueue({
      ownerUserId: USER_A,
      operationType: "resource_create",
      resourcePayload: makeResource({ title: "Pending item" }),
    });
    const rRetryable = await offlineQueueDB.enqueue({
      ownerUserId: USER_A,
      operationType: "resource_create",
      resourcePayload: makeResource({ title: "Retryable item" }),
    });
    const rPermanent = await offlineQueueDB.enqueue({
      ownerUserId: USER_A,
      operationType: "resource_create",
      resourcePayload: makeResource({ title: "Permanent failure item" }),
    });
    const rCompleted = await offlineQueueDB.enqueue({
      ownerUserId: USER_A,
      operationType: "resource_create",
      resourcePayload: makeResource({ title: "Completed item" }),
    });

    await offlineQueueDB.updateRecord(rRetryable.queueId, { status: "failed_retryable" });
    await offlineQueueDB.updateRecord(rPermanent.queueId, { status: "failed_permanent", lastError: "42501 RLS" });
    await offlineQueueDB.updateRecord(rCompleted.queueId, { status: "completed" });

    const summary = await offlineQueueDB.getQueueSummary(USER_A);
    assert.strictEqual(summary.pending, 1);
    assert.strictEqual(summary.failedRetryable, 1);
    assert.strictEqual(summary.failedPermanent, 1);
    assert.strictEqual(summary.completed, 1);
    assert.strictEqual(summary.activePendingTotal, 2, "failed_permanent must NOT inflate activePendingTotal");

    const pendingCount = await offlineSyncService.getPendingCount(USER_A);
    assert.strictEqual(pendingCount, 2);

    // Manual retry resets failed_permanent back to pending
    await offlineSyncService.retryFailedItem(USER_A, rPermanent.queueId);
    const afterRetry = await offlineQueueDB.getQueueSummary(USER_A);
    assert.strictEqual(afterRetry.failedPermanent, 0);
    assert.strictEqual(afterRetry.activePendingTotal, 3);
    assert.ok(rPending.queueId);
  });

  // ─── WS3-E & WS3-G (NET-03 & DB-05 Deferred): Durable Offline Mutations ─────
  console.log(`\n${BOLD}WS3-E & WS3-G (NET-03 & DB-05 Deferred): Offline Mutations & Reconciliation${RESET}`);

  await itAsync("[Mocked Supabase] Offline collection_create + resource_create + collection_link reconcile in dependency order", async () => {
    await resetAllState();
    global.navigator.onLine = false;

    const col = await collectionService.createCollection(USER_A, makeCollection({ name: "Offline Reads" }));
    assert.ok(UUID_REGEX.test(col.id), "Offline collection gets RFC 4122 UUID");

    const createdRes = await resourceService.createResource(
      USER_A,
      makeResource({ title: "Offline Book", collection: "Offline Reads" })
    );
    assert.ok(UUID_REGEX.test(createdRes.id), "Offline resource gets RFC 4122 UUID");

    // Also update that offline resource while still offline
    await resourceService.updateResource(USER_A, createdRes.id, {
      title: "Offline Book v2",
    });

    // Now go online and configure mocked Supabase
    global.navigator.onLine = true;
    const canonicalCollectionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const callOrder = [];

    activeSupabaseMock = {
      auth: {
        getUser: () => Promise.resolve({ data: { user: { id: USER_A } }, error: null }),
        getSession: () => Promise.resolve({ data: { session: { user: { id: USER_A } } }, error: null }),
      },
      from: (table) => {
        if (table === "collections") {
          return {
            upsert: (payload) => {
              callOrder.push(`collections.upsert:${payload.name}`);
              return {
                select: () => ({
                  single: () =>
                    Promise.resolve({
                      data: { id: canonicalCollectionId, name: payload.name, description: payload.description, tone: payload.tone },
                      error: null,
                    }),
                }),
              };
            },
          };
        }
        if (table === "resources") {
          return {
            update: (payload) => ({
              eq: () => ({
                eq: () => {
                  callOrder.push(`resources.update:${payload.title}`);
                  return Promise.resolve({ error: null });
                },
              }),
            }),
          };
        }
        return {};
      },
      rpc: (fnName, params) => {
        callOrder.push(`rpc:${fnName}`);
        if (fnName === "create_resource_atomic") {
          // Verify collection_create reconciled canonicalCollectionId before resource_create
          assert.strictEqual(params.p_collection_id, canonicalCollectionId);
          assert.strictEqual(params.p_id, createdRes.id);
          return Promise.resolve({
            data: {
              status: "created",
              resource: {
                id: createdRes.id,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              },
            },
            error: null,
          });
        }
        return Promise.resolve({ data: null, error: null });
      },
    };

    let lastEvent = null;
    const unsub = offlineSyncService.subscribe((ev) => {
      if (ev.userId === USER_A && !ev.isSyncing) lastEvent = ev;
    });
    await offlineSyncService.synchronize(USER_A);
    unsub();

    assert.ok(lastEvent, "Received final sync event");
    assert.strictEqual(lastEvent.syncedCount, 3);
    assert.strictEqual(lastEvent.failedCount, 0);
    assert.deepStrictEqual(callOrder, [
      "collections.upsert:Offline Reads",
      "rpc:create_resource_atomic",
      "resources.update:Offline Book v2",
    ]);

    // Verify partitionedStorage reconciled the collection ID to canonicalCollectionId
    const storedCols = partitionedStorage.getUserCollections(USER_A);
    assert.ok(storedCols.some((c) => c.id === canonicalCollectionId));
  });

  await itAsync("[Mocked IDB] Create-then-delete offline coalesces and removes unsynced queue operations", async () => {
    await resetAllState();
    global.navigator.onLine = false;

    const res = await resourceService.createResource(
      USER_A,
      makeResource({ title: "Ephemeral Offline Item" })
    );
    let summary = await offlineQueueDB.getQueueSummary(USER_A);
    assert.strictEqual(summary.pending, 1);

    await resourceService.deleteResource(USER_A, res.id);
    summary = await offlineQueueDB.getQueueSummary(USER_A);
    assert.strictEqual(summary.activePendingTotal, 0, "Unsynced create+delete coalesced cleanly");
  });

  await itAsync("[Mocked Supabase] Permanent RLS/validation error (42501) rejects immediately without offline queueing", async () => {
    await resetAllState();
    global.navigator.onLine = true;

    activeSupabaseMock = {
      auth: {
        getUser: () => Promise.resolve({ data: { user: { id: USER_A } }, error: null }),
        getSession: () => Promise.resolve({ data: { session: { user: { id: USER_A } } }, error: null }),
      },
      from: (table) => {
        if (table === "resources") {
          return {
            update: () => ({
              eq: () => ({
                eq: () =>
                  Promise.resolve({
                    error: { code: "42501", message: "new row violates row-level security policy" },
                  }),
              }),
            }),
          };
        }
        return {};
      },
    };

    await assert.rejects(
      () => resourceService.updateResource(USER_A, generateStableUuid(), { title: "Forbidden Update" }),
      /row-level security/i
    );

    const summary = await offlineQueueDB.getQueueSummary(USER_A);
    assert.strictEqual(summary.activePendingTotal, 0, "Permanent RLS error must NOT queue offline");
  });

  // ─── WS3-F (NET-04): Strict UUIDs & Offline Deep-Link Contracts ────────────
  console.log(`\n${BOLD}WS3-F (NET-04): Strict RFC 4122 UUIDs & Offline Deep-Link Contracts${RESET}`);

  await itAsync("[Unit] Backup normalization, partitionedStorage, and offlineQueueDB produce strict RFC 4122 UUIDs", async () => {
    await resetAllState();
    const id1 = generateStableUuid();
    assert.ok(UUID_REGEX.test(id1), `Expected valid RFC 4122 UUID, got ${id1}`);

    const parsed = parseAndNormalizeVaultBackup(
      JSON.stringify({
        schemaVersion: 1,
        resources: [
          {
            id: "legacy_non_uuid_id",
            title: "Legacy Resource",
            url: "https://example.com/legacy",
            kind: "article",
          },
        ],
        collections: [
          {
            id: "legacy_col",
            name: "Legacy Col",
          },
        ],
      }),
      [],
      []
    );
    assert.ok(UUID_REGEX.test(parsed.resources[0].id), "Backup resource gets RFC 4122 UUID");
    assert.ok(UUID_REGEX.test(parsed.collections[0].id), "Backup collection gets RFC 4122 UUID");
  });

  it("[Static] offline/page.tsx prevents offline navigation loop and page.tsx resolves ?resource=<id> locally", () => {
    const offlinePageSrc = readSource("src/app/offline/page.tsx");
    assert.ok(
      offlinePageSrc.includes("!navigator.onLine") && offlinePageSrc.includes("event.preventDefault()"),
      "offline/page.tsx guards Return to Vault against offline loop"
    );

    const pageSrc = readSource("src/app/page.tsx");
    assert.ok(
      pageSrc.includes('searchParams.get("resource")') && pageSrc.includes("resolvedUrlResourceRef"),
      "page.tsx resolves ?resource=<id> locally without redirect loop"
    );
    assert.ok(
      pageSrc.includes("crossTabSync.subscribe") && pageSrc.includes('crossTabSync.publish("AUTH_SIGNED_OUT"'),
      "page.tsx subscribes to crossTabSync and publishes AUTH_SIGNED_OUT"
    );
  });

  // ─── WS3.1: Degraded-Mode Lease Fail-Closed & Queue Durability ───────────────
  console.log(`\n${BOLD}WS3.1: Degraded-Mode Lease Fail-Closed & Queue Durability${RESET}`);

  await itAsync("[Mocked IDB] 1. IndexedDB unavailable: acquireLease fails closed with storage_unavailable", async () => {
    await resetAllState();
    global.indexedDB = undefined;
    global.window.indexedDB = undefined;
    offlineQueueDB.resetRecoveryState();

    const rec = await offlineQueueDB.enqueue({
      ownerUserId: USER_A,
      idempotencyKey: generateStableUuid(),
      operationType: "resource_create",
      resourcePayload: makeResource({ title: "Memory-only item" }),
    });
    const lease = await offlineQueueDB.acquireLease(rec.queueId, "tab-1", 30_000);
    assert.strictEqual(lease.acquired, false);
    assert.strictEqual(lease.reason, "storage_unavailable");
  });

  await itAsync("[Mocked IDB] 2. IndexedDB transaction failure: acquireLease fails closed with lease_storage_error", async () => {
    await resetAllState();
    const rec = await offlineQueueDB.enqueue({
      ownerUserId: USER_A,
      idempotencyKey: generateStableUuid(),
      operationType: "resource_create",
      resourcePayload: makeResource({ title: "IDB tx failure item" }),
    });
    assert.strictEqual(rec.durable, true);

    mockIDB._state.failNextTxMode = "error";
    const lease = await offlineQueueDB.acquireLease(rec.queueId, "tab-1", 30_000);
    assert.strictEqual(lease.acquired, false);
    assert.strictEqual(lease.reason, "lease_storage_error");
  });

  await itAsync("[Cross-Tab Sim] 3. Two tab instances cannot independently obtain memory-only leases", async () => {
    await resetAllState();
    offlineQueueDB.setDegradedMode(true);
    const rec = await offlineQueueDB.enqueue({
      ownerUserId: USER_A,
      idempotencyKey: generateStableUuid(),
      operationType: "resource_create",
      resourcePayload: makeResource({ title: "No memory lease" }),
    });

    const [l1, l2] = await Promise.all([
      offlineQueueDB.acquireLease(rec.queueId, "tab-one", 30_000),
      offlineQueueDB.acquireLease(rec.queueId, "tab-two", 30_000),
    ]);
    assert.strictEqual(l1.acquired, false);
    assert.strictEqual(l2.acquired, false);
    assert.strictEqual(l1.reason, "storage_unavailable");
    assert.strictEqual(l2.reason, "storage_unavailable");
  });

  await itAsync("[Mocked Supabase] 4. Synchronization stops safely when durable lease acquisition fails", async () => {
    await resetAllState();
    offlineQueueDB.setDegradedMode(true);
    await offlineQueueDB.enqueue({
      ownerUserId: USER_A,
      idempotencyKey: generateStableUuid(),
      operationType: "resource_create",
      resourcePayload: makeResource({ title: "Blocked sync item" }),
    });

    let rpcCalls = 0;
    activeSupabaseMock = {
      auth: {
        getUser: () => Promise.resolve({ data: { user: { id: USER_A } }, error: null }),
        getSession: () => Promise.resolve({ data: { session: { user: { id: USER_A } } }, error: null }),
      },
      rpc: () => {
        rpcCalls++;
        return Promise.resolve({ data: null, error: null });
      },
    };

    const events = [];
    const unsub = offlineSyncService.subscribe((ev) => {
      if (ev.userId === USER_A) events.push(ev);
    });
    const result = await offlineSyncService.synchronize(USER_A);
    unsub();

    assert.strictEqual(rpcCalls, 0, "Must NOT call Supabase without durable lease");
    assert.strictEqual(result.synced, 0);
    const finalEv = events[events.length - 1];
    assert.strictEqual(finalEv.storageDegraded, true);
    assert.ok(finalEv.storageWarning && finalEv.storageWarning.length > 0);
  });

  await itAsync("[Mocked IDB] 5 & 6. Lease renewal and acknowledgement cannot succeed using memory-only state", async () => {
    await resetAllState();
    const rec = await offlineQueueDB.enqueue({
      ownerUserId: USER_A,
      idempotencyKey: generateStableUuid(),
      operationType: "resource_create",
      resourcePayload: makeResource({ title: "Renew/Ack fail-closed" }),
    });
    const lease = await offlineQueueDB.acquireLease(rec.queueId, "tab-1", 30_000);
    assert.strictEqual(lease.acquired, true);

    // Drop into degraded/unavailable storage mode
    offlineQueueDB.setDegradedMode(true);
    const renewed = await offlineQueueDB.renewLease(rec.queueId, "tab-1", lease.leaseToken, 30_000);
    assert.strictEqual(renewed, false);

    const ackUnavailable = await offlineQueueDB.acknowledgeLease(rec.queueId, "tab-1", lease.leaseToken, {
      action: "complete",
    });
    assert.strictEqual(ackUnavailable.ok, false);
    assert.strictEqual(ackUnavailable.reason, "storage_unavailable");

    // Re-enable IDB and inject transaction error on ack
    offlineQueueDB.setDegradedMode(false);
    mockIDB._state.failNextTxMode = "error";
    const ackTxErr = await offlineQueueDB.acknowledgeLease(rec.queueId, "tab-1", lease.leaseToken, {
      action: "complete",
    });
    assert.strictEqual(ackTxErr.ok, false);
    assert.strictEqual(ackTxErr.reason, "lease_storage_error");
  });

  await itAsync("[Mocked IDB] 7 & 8. Enqueue result and callers explicitly identify non-durable memory-only writes", async () => {
    await resetAllState();
    const durableRec = await offlineQueueDB.enqueue({
      ownerUserId: USER_A,
      idempotencyKey: generateStableUuid(),
      operationType: "resource_create",
      resourcePayload: makeResource({ title: "Durable item" }),
    });
    assert.strictEqual(durableRec.durable, true);
    assert.strictEqual(durableRec.persistenceMode, "indexeddb");

    // Degraded mode -> enqueue & resourceService.createResource report memory-only
    offlineQueueDB.setDegradedMode(true);
    global.navigator.onLine = false;

    const degradedEvents = [];
    const unsub = offlineSyncService.subscribe((ev) => {
      if (ev.userId === USER_A && ev.storageDegraded) degradedEvents.push(ev);
    });
    const created = await resourceService.createResource(
      USER_A,
      makeResource({ title: "Volatile memory resource" })
    );
    await new Promise((r) => setTimeout(r, 5));
    unsub();

    assert.strictEqual(created.isPendingSync, true);
    assert.strictEqual(created.isMemoryOnlyPending, true);
    assert.ok(degradedEvents.length >= 1, "UI listener notified of degraded memory-only write");
    assert.ok(degradedEvents[0].storageWarning);
  });

  await itAsync("[Mocked IDB] 9. Recovery after IndexedDB returns preserves original operationId and idempotencyKey", async () => {
    await resetAllState();
    offlineQueueDB.setDegradedMode(true);
    const fixedIdem = generateStableUuid();
    const fixedOpId = generateStableUuid();
    const memRec = await offlineQueueDB.enqueue({
      ownerUserId: USER_A,
      operationId: fixedOpId,
      idempotencyKey: fixedIdem,
      operationType: "resource_create",
      resourcePayload: makeResource({ id: fixedIdem, title: "Recoverable memory item" }),
    });
    assert.strictEqual(memRec.durable, false);

    // Storage recovers
    offlineQueueDB.resetRecoveryState();
    const promoted = await offlineQueueDB.promoteMemoryFallbackToIDB();
    assert.strictEqual(promoted, 1);

    const pending = await offlineQueueDB.getPendingForUser(USER_A);
    assert.strictEqual(pending.length, 1);
    assert.strictEqual(pending[0].queueId, memRec.queueId);
    assert.strictEqual(pending[0].operationId, fixedOpId);
    assert.strictEqual(pending[0].idempotencyKey, fixedIdem);
    assert.strictEqual(pending[0].durable, true);
    assert.strictEqual(pending[0].persistenceMode, "indexeddb");

    // Durable lease & sync now succeed with original idempotencyKey
    let syncedKey = null;
    activeSupabaseMock = {
      auth: {
        getUser: () => Promise.resolve({ data: { user: { id: USER_A } }, error: null }),
        getSession: () => Promise.resolve({ data: { session: { user: { id: USER_A } } }, error: null }),
      },
      rpc: (fn, params) => {
        if (fn === "create_resource_atomic") {
          syncedKey = params.p_id;
          return Promise.resolve({
            data: { status: "created", resource: { id: fixedIdem, created_at: new Date().toISOString() } },
            error: null,
          });
        }
        return Promise.resolve({ data: null, error: null });
      },
    };

    const res = await offlineSyncService.synchronize(USER_A);
    assert.strictEqual(res.synced, 1);
    assert.strictEqual(syncedKey, fixedIdem);
  });

  console.log(`\n${BOLD}Results:${RESET} ${GREEN}${passCount} passed${RESET}, ${failCount > 0 ? RED : GREEN}${failCount} failed${RESET}\n`);
  process.exit(failCount > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
