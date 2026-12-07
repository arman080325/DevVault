/**
 * DevVault — Phase 09 Workstream 3 Verification Suite
 * Offline Degraded-Storage Visibility & Persistence Reliability (OPS-06)
 *
 * Test classifications:
 *   [Unit]       — Direct execution of storageReliability & queue/storage modules via jiti
 *   [Mocked IDB] — Simulated IndexedDB unavailability & localStorage QuotaExceededError
 *   [Static]     — Banner accessibility, AppShell wiring, and CollectionItem contract
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const CYAN = "\x1b[36m";
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";

let passCount = 0;
let failCount = 0;

const rootDir = path.resolve(__dirname, "..");
const jiti = require("jiti")(__filename, {
  alias: {
    "@": path.resolve(rootDir, "src"),
  },
  interopDefault: true,
});

function readText(relPath) {
  return fs.readFileSync(path.resolve(rootDir, relPath), "utf-8");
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

async function main() {
  console.log(`\n${BOLD}${CYAN}Phase 09 WS3 — Offline Degraded-Storage Visibility Verification${RESET}\n`);

  const { storageReliability } = jiti("@/lib/storage/storage-reliability");
  const { offlineQueueDB } = jiti("@/lib/offline/offline-queue-db");
  const partitionedStorage = jiti("@/lib/storage/partitioned-storage");

  const userA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const userB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

  it("[Unit] Storage reliability state supports all 5 states and complete recovery lifecycle", () => {
    storageReliability.resetForTests();
    const emitted = [];
    const unsubTel = storageReliability.subscribeTelemetry((e) => emitted.push(e));

    try {
      storageReliability.setActiveUser(userA, 1);
      assert.strictEqual(storageReliability.getSnapshot().status, "healthy");

      storageReliability.reportMemoryFallback(userA, 2, { authEpoch: 1 });
      assert.strictEqual(storageReliability.getSnapshot().status, "memory_fallback");
      assert.strictEqual(storageReliability.getSnapshot().memoryOnlyCount, 2);

      storageReliability.beginRecovery(userA, { authEpoch: 1 });
      assert.strictEqual(storageReliability.getSnapshot().status, "recovery_pending");

      // Partial recovery (1 item still in memory) must NOT clear warning
      storageReliability.completeRecovery(userA, 1, { authEpoch: 1 });
      assert.strictEqual(storageReliability.getSnapshot().status, "memory_fallback");

      // Full recovery (0 items remaining) transitions to recovered -> healthy on ack
      storageReliability.completeRecovery(userA, 0, { authEpoch: 1 });
      assert.strictEqual(storageReliability.getSnapshot().status, "recovered");

      storageReliability.acknowledgeRecovery(userA);
      assert.strictEqual(storageReliability.getSnapshot().status, "healthy");

      const eventNames = emitted.map((e) => e.event);
      assert.ok(eventNames.includes("storage.degraded"));
      assert.ok(eventNames.includes("storage.recovery.started"));
      assert.ok(eventNames.includes("storage.recovery.completed"));

      // Ensure no raw user UUID appears in telemetry events
      const serialized = JSON.stringify(emitted);
      assert.ok(!serialized.includes(userA));
    } finally {
      unsubTel();
      storageReliability.resetForTests();
    }
  });

  it("[Unit] Failed recovery preserves degraded warning and emits storage.recovery.failed", () => {
    storageReliability.resetForTests();
    const emitted = [];
    const unsubTel = storageReliability.subscribeTelemetry((e) => emitted.push(e));

    try {
      storageReliability.setActiveUser(userA, 1);
      storageReliability.reportMemoryFallback(userA, 1, { authEpoch: 1 });
      storageReliability.beginRecovery(userA, { authEpoch: 1 });
      storageReliability.failRecovery(userA, "indexeddb_promotion_failed", 1, { authEpoch: 1 });

      const snap = storageReliability.getSnapshot(userA);
      assert.strictEqual(snap.status, "memory_fallback");
      assert.strictEqual(snap.memoryOnlyCount, 1);
      assert.strictEqual(snap.lastError, "indexeddb_promotion_failed");
      assert.ok(emitted.some((e) => e.event === "storage.recovery.failed"));
    } finally {
      unsubTel();
      storageReliability.resetForTests();
    }
  });

  it("[Unit] Account isolation prevents User A degraded state and stale authEpoch from leaking to User B", () => {
    storageReliability.resetForTests();
    try {
      storageReliability.setActiveUser(userA, 1);
      storageReliability.reportMemoryFallback(userA, 3, { authEpoch: 1 });
      assert.strictEqual(storageReliability.getSnapshot().status, "memory_fallback");

      // Switch to User B (epoch 2)
      storageReliability.setActiveUser(userB, 2);
      const snapB = storageReliability.getSnapshot();
      assert.strictEqual(snapB.userId, userB);
      assert.strictEqual(snapB.status, "healthy");
      assert.strictEqual(snapB.memoryOnlyCount, 0);

      // Stale event for User B with old epoch 1 is ignored
      storageReliability.reportMemoryFallback(userB, 1, { authEpoch: 1 });
      assert.strictEqual(storageReliability.getSnapshot(userB).status, "healthy");
    } finally {
      storageReliability.resetForTests();
    }
  });

  await itAsync("[Mocked IDB] IndexedDB unavailable triggers memory fallback enqueue and updates shared reliability state", async () => {
    storageReliability.resetForTests();
    const prevWindow = global.window;
    const prevIDB = global.indexedDB;

    try {
      global.window = {};
      delete global.indexedDB;
      storageReliability.setActiveUser(userA, 1);

      const enq = await offlineQueueDB.enqueue({
        idempotencyKey: "col-mem-only-1",
        operationType: "collection_create",
        ownerUserId: userA,
        resourcePayload: { title: "Offline Collection" },
        mutationPayload: { collectionId: "col-mem-only-1", name: "Offline Collection" },
        status: "pending",
      });

      assert.strictEqual(enq.durable, false);
      assert.strictEqual(enq.persistenceMode, "memory-fallback");
      assert.strictEqual(offlineQueueDB.getMemoryFallbackCountForUser(userA), 1);

      const snap = storageReliability.getSnapshot(userA);
      assert.strictEqual(snap.status, "memory_fallback");
      assert.strictEqual(snap.memoryOnlyCount, 1);

      // Failed promotion when IDB is still unavailable preserves memory record and warning
      const promoted = await offlineQueueDB.promoteMemoryFallbackToIDB(userA);
      assert.strictEqual(promoted, 0);
      assert.strictEqual(offlineQueueDB.getMemoryFallbackCountForUser(userA), 1);
      assert.strictEqual(storageReliability.getSnapshot(userA).status, "memory_fallback");

      await offlineQueueDB.clearAllForUser(userA);
    } finally {
      if (prevWindow !== undefined) global.window = prevWindow;
      else delete global.window;
      if (prevIDB !== undefined) global.indexedDB = prevIDB;
      storageReliability.resetForTests();
    }
  });

  it("[Mocked IDB] localStorage QuotaExceededError propagates failure and sets quota_exceeded state", () => {
    storageReliability.resetForTests();
    const prevWindow = global.window;
    const prevLocalStorage = global.localStorage;
    const store = new Map();
    let shouldThrowQuota = true;

    try {
      const mockLocalStorage = {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => {
          if (shouldThrowQuota && k.includes("devvault-cache-")) {
            const err = new Error("Quota exceeded");
            err.name = "QuotaExceededError";
            throw err;
          }
          store.set(k, v);
        },
        removeItem: (k) => store.delete(k),
        key: (i) => Array.from(store.keys())[i] ?? null,
        get length() {
          return store.size;
        },
      };
      global.window = { localStorage: mockLocalStorage };
      global.localStorage = mockLocalStorage;

      storageReliability.setActiveUser(userA, 1);
      const failRes = partitionedStorage.setUserCollections(userA, [
        { id: "c1", name: "Test", count: 0, note: "", tone: "rust" },
      ]);

      assert.strictEqual(failRes.ok, false);
      assert.strictEqual(failRes.quotaExceeded, true);
      assert.strictEqual(storageReliability.getSnapshot(userA).status, "quota_exceeded");

      // Once quota is freed and a subsequent write succeeds, state recovers cleanly
      shouldThrowQuota = false;
      const okRes = partitionedStorage.setUserCollections(userA, [
        { id: "c1", name: "Test", count: 0, note: "", tone: "rust" },
      ]);
      assert.strictEqual(okRes.ok, true);
      assert.strictEqual(storageReliability.getSnapshot(userA).status, "recovered");
    } finally {
      if (prevWindow !== undefined) global.window = prevWindow;
      else delete global.window;
      if (prevLocalStorage !== undefined) global.localStorage = prevLocalStorage;
      else delete global.localStorage;
      storageReliability.resetForTests();
    }
  });

  it("[Static] CollectionItem supports isMemoryOnlyPending and collectionService propagates it", () => {
    const typesSrc = readText("src/data/figmaResources.ts");
    const colSvcSrc = readText("src/services/collection-service.ts");
    const resSvcSrc = readText("src/services/resource-service.ts");
    const syncSvcSrc = readText("src/services/offline-sync-service.ts");

    assert.ok(typesSrc.includes("isMemoryOnlyPending?: boolean;"));
    assert.ok(colSvcSrc.includes("createdItem.isPendingSync = true;"));
    assert.ok(colSvcSrc.includes("createdItem.isMemoryOnlyPending = true;"));
    assert.ok(colSvcSrc.includes("const writeRes = partitionedStorage.setUserCollections(userId, updated);"));
    assert.ok(resSvcSrc.includes("const writeRes = partitionedStorage.setUserResources(userId, [created, ...existing]);"));
    assert.ok(syncSvcSrc.includes("attemptStorageRecovery"));
  });

  it("[Static] DegradedStorageBanner is accessible, non-dismissible while unresolved, and wired in AppShell", () => {
    const bannerSrc = readText("src/components/shared/degraded-storage-banner.tsx");
    const shellSrc = readText("src/components/layout/app-shell.tsx");
    const pageSrc = readText("src/app/page.tsx");

    assert.ok(bannerSrc.includes('role={isCritical ? "alert" : "status"}'));
    assert.ok(bannerSrc.includes('aria-live={isCritical ? "assertive" : "polite"}'));
    assert.ok(bannerSrc.includes("Retry recovery"));
    assert.ok(bannerSrc.includes("{isRecovered && ("));
    assert.ok(shellSrc.includes("<DegradedStorageBanner />"));
    assert.ok(pageSrc.includes("storageReliability.setActiveUser"));
  });

  console.log(`\n${BOLD}Results:${RESET} ${GREEN}${passCount} passed${RESET}, ${failCount > 0 ? RED : GREEN}${failCount} failed${RESET}\n`);
  process.exit(failCount > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

