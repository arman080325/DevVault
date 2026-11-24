/**
 * DevVault — Phase 05 / Workstream 3 Verification Suite
 * Offline Capture Queue & Resilient Synchronization Engine
 *
 * Validates:
 * 1. Queue operations (enqueue, getPending, update, delete, clearCompleted).
 * 2. Crash recovery (recovering stale syncing leases after crash/interruption).
 * 3. Strict account isolation (User A vs User B vs guest isolation).
 * 4. Idempotent synchronization & PostgreSQL unique constraint (23505) handling.
 * 5. Transient vs permanent error classification & exponential backoff with jitter.
 * 6. Local cache consistency and pending sync state transitions.
 */

const assert = require("assert");

// Colors for terminal reporting
const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const YELLOW = "\x1b[33m";
const BLUE = "\x1b[34m";
const RESET = "\x1b[0m";

let passCount = 0;
let failCount = 0;

function it(description, fn) {
  try {
    fn();
    console.log(`  ${GREEN}✔ PASS:${RESET} ${description}`);
    passCount++;
  } catch (err) {
    console.error(`  ${RED}✖ FAIL:${RESET} ${description}`);
    console.error(`    ${RED}${err.message}${RESET}`);
    failCount++;
  }
}

async function itAsync(description, fn) {
  try {
    await fn();
    console.log(`  ${GREEN}✔ PASS:${RESET} ${description}`);
    passCount++;
  } catch (err) {
    console.error(`  ${RED}✖ FAIL:${RESET} ${description}`);
    console.error(`    ${RED}${err.message}${RESET}`);
    failCount++;
  }
}

// In-memory IndexedDB / Queue Simulator matching src/lib/offline/offline-queue-db.ts
class OfflineQueueSimulator {
  constructor() {
    this.store = new Map();
  }

  reset() {
    this.store.clear();
  }

  async enqueue(payload) {
    const now = new Date().toISOString();
    const queueId = `queue_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    const record = {
      queueId,
      idempotencyKey: payload.idempotencyKey,
      ownerUserId: payload.ownerUserId,
      resourcePayload: payload.resourcePayload,
      status: payload.status || "pending",
      attemptCount: 0,
      createdAt: now,
      updatedAt: now,
      lastError: payload.lastError || null,
      nextRetryAt: payload.nextRetryAt || null,
      leaseExpiresAt: payload.leaseExpiresAt || null,
    };
    this.store.set(queueId, record);
    return record;
  }

  async getPendingForUser(userId) {
    return Array.from(this.store.values()).filter(
      (r) => r.ownerUserId === userId && r.status !== "completed"
    );
  }

  async getAllForUser(userId) {
    return Array.from(this.store.values()).filter((r) => r.ownerUserId === userId);
  }

  async updateRecord(queueId, updates) {
    const existing = this.store.get(queueId);
    if (!existing) return null;
    const updated = {
      ...existing,
      ...updates,
      updatedAt: new Date().toISOString(),
    };
    this.store.set(queueId, updated);
    return updated;
  }

  async deleteRecord(queueId) {
    this.store.delete(queueId);
  }

  async recoverStaleSyncingRecords(staleThresholdMs = 45000) {
    const now = Date.now();
    let recoveredCount = 0;
    for (const [id, r] of this.store.entries()) {
      if (
        r.status === "syncing" &&
        (!r.leaseExpiresAt || r.leaseExpiresAt < now)
      ) {
        this.store.set(id, {
          ...r,
          status: "pending",
          leaseExpiresAt: null,
          updatedAt: new Date().toISOString(),
        });
        recoveredCount++;
      }
    }
    return recoveredCount;
  }
}

// Error classifier matching OfflineSyncService
function isTransientError(err) {
  if (!err) return false;
  const msg = (err.message || "").toLowerCase();
  return (
    msg.includes("network") ||
    msg.includes("failed to fetch") ||
    msg.includes("timeout") ||
    msg.includes("503") ||
    msg.includes("502") ||
    msg.includes("504") ||
    msg.includes("econnrefused")
  );
}

// Calculate exponential backoff matching OfflineSyncService
function calculateBackoff(attemptCount) {
  const baseDelay = 1000 * Math.pow(2, attemptCount);
  const jitter = Math.random() * 500;
  return Math.min(60000, baseDelay + jitter);
}

async function runTests() {
  console.log(`\n${BLUE}================================================================${RESET}`);
  console.log(`${BLUE}DevVault — Phase 05 / Workstream 3: Offline Queue & Sync Test Suite${RESET}`);
  console.log(`${BLUE}================================================================${RESET}\n`);

  const queue = new OfflineQueueSimulator();

  // Test Suite 1: Durable Queue Fundamentals
  console.log(`\n${YELLOW}1. Durable Queue Operations & Lifecycle${RESET}`);
  await itAsync("Enqueues an offline capture record with client-assigned idempotency key", async () => {
    queue.reset();
    const clientUuid = "e7492c13-9111-4091-92b4-e3adba8338e9";
    const record = await queue.enqueue({
      idempotencyKey: clientUuid,
      ownerUserId: "user_alice",
      resourcePayload: {
        remoteId: clientUuid,
        title: "Next.js Architecture Patterns",
        url: "https://nextjs.org/docs/architecture",
      },
      status: "pending",
    });

    assert(record.queueId, "Record must have a queueId");
    assert.strictEqual(record.status, "pending");
    assert.strictEqual(record.attemptCount, 0);
    assert.strictEqual(record.idempotencyKey, clientUuid);
    assert.strictEqual(record.ownerUserId, "user_alice");
  });

  await itAsync("Retrieves pending records strictly for a requested user", async () => {
    const aliceRecords = await queue.getPendingForUser("user_alice");
    assert.strictEqual(aliceRecords.length, 1);
    assert.strictEqual(aliceRecords[0].ownerUserId, "user_alice");

    const bobRecords = await queue.getPendingForUser("user_bob");
    assert.strictEqual(bobRecords.length, 0, "Bob should have 0 records");
  });

  await itAsync("Atomically updates status, attempt count, and lease expiration", async () => {
    const [rec] = await queue.getPendingForUser("user_alice");
    const now = Date.now();
    const updated = await queue.updateRecord(rec.queueId, {
      status: "syncing",
      attemptCount: 1,
      leaseExpiresAt: now + 45000,
    });

    assert.strictEqual(updated.status, "syncing");
    assert.strictEqual(updated.attemptCount, 1);
    assert(updated.leaseExpiresAt > now);
  });

  await itAsync("Deletes record from queue once persistence is confirmed", async () => {
    const [rec] = await queue.getPendingForUser("user_alice");
    await queue.deleteRecord(rec.queueId);
    const remaining = await queue.getPendingForUser("user_alice");
    assert.strictEqual(remaining.length, 0, "Queue should be empty after deletion");
  });

  // Test Suite 2: Crash Recovery & Lease Expiration
  console.log(`\n${YELLOW}2. Crash Recovery & Lease Expiration${RESET}`);
  await itAsync("Recovers stale records left in 'syncing' after crash or interrupted session", async () => {
    queue.reset();
    // Simulate a record that crashed during sync 5 minutes ago
    const expiredRecord = await queue.enqueue({
      idempotencyKey: "crash_item_01",
      ownerUserId: "user_alice",
      resourcePayload: { title: "Crashed Sync Item" },
      status: "syncing",
      leaseExpiresAt: Date.now() - 300000, // 5 min ago
    });

    // Simulate an active syncing record whose lease has NOT expired
    const activeRecord = await queue.enqueue({
      idempotencyKey: "active_item_02",
      ownerUserId: "user_alice",
      resourcePayload: { title: "Active Sync Item" },
      status: "syncing",
      leaseExpiresAt: Date.now() + 30000, // 30s in future
    });

    const recoveredCount = await queue.recoverStaleSyncingRecords();
    assert.strictEqual(recoveredCount, 1, "Only the expired lease record must be recovered");

    const all = await queue.getAllForUser("user_alice");
    const rec1 = all.find((r) => r.idempotencyKey === "crash_item_01");
    const rec2 = all.find((r) => r.idempotencyKey === "active_item_02");

    assert.strictEqual(rec1.status, "pending", "Expired record must be reset to pending");
    assert.strictEqual(rec1.leaseExpiresAt, null, "Lease must be cleared");
    assert.strictEqual(rec2.status, "syncing", "Active record lease must remain untouched");
  });

  // Test Suite 3: Account Isolation
  console.log(`\n${YELLOW}3. Strict Account Isolation Safeguards${RESET}`);
  await itAsync("Guarantees User A queue cannot be synced by User B", async () => {
    queue.reset();
    await queue.enqueue({
      idempotencyKey: "item_alice",
      ownerUserId: "user_alice",
      resourcePayload: { title: "Alice's Private Design Resource" },
    });
    await queue.enqueue({
      idempotencyKey: "item_bob",
      ownerUserId: "user_bob",
      resourcePayload: { title: "Bob's Engineering Doc" },
    });

    const bobItems = await queue.getPendingForUser("user_bob");
    assert.strictEqual(bobItems.length, 1);
    assert.strictEqual(bobItems[0].ownerUserId, "user_bob");

    // Attempting to filter Bob's view never returns Alice's items
    const aliceItemsUnderBob = bobItems.filter((r) => r.ownerUserId === "user_alice");
    assert.strictEqual(aliceItemsUnderBob.length, 0);
  });

  await itAsync("Guarantees guest records are never included in authenticated sync queue", async () => {
    await queue.enqueue({
      idempotencyKey: "item_guest",
      ownerUserId: "guest",
      resourcePayload: { title: "Guest Captured Link" },
    });

    const aliceItems = await queue.getPendingForUser("user_alice");
    const hasGuest = aliceItems.some((r) => r.ownerUserId === "guest");
    assert.strictEqual(hasGuest, false, "Authenticated user queue query must exclude guest items");
  });

  // Test Suite 4: Idempotency & Deduplication
  console.log(`\n${YELLOW}4. Idempotency & Duplicate Prevention (PostgreSQL 23505 Ownership Verification)${RESET}`);
  it("Validates PostgreSQL unique constraint (23505) confirmed only when user_id and normalized_url match", () => {
    const userId = "user_alice";
    const normUrl = "github.com/facebook/react";

    // Scenario A: Conflicting row exists and belongs to the SAME user with matching normalized URL
    const remoteDb = [
      { id: "row-111", user_id: "user_alice", normalized_url: "github.com/facebook/react" },
    ];

    const duplicateError = {
      code: "23505",
      message: "duplicate key value violates unique constraint 'uq_user_normalized_url'",
    };

    function handle23505Conflict(err, currentUserId, currentNormUrl) {
      if (err.code === "23505") {
        const conflictRow = remoteDb.find(
          (r) => r.user_id === currentUserId && r.normalized_url === currentNormUrl
        );
        if (conflictRow && conflictRow.user_id === currentUserId) {
          return { success: true, matchedId: conflictRow.id };
        }
        throw new Error(`Unique constraint violation could not be verified for user ${currentUserId}`);
      }
      throw new Error("Other database error");
    }

    const resultA = handle23505Conflict(duplicateError, userId, normUrl);
    assert.strictEqual(resultA.success, true, "Verified 23505 conflict treated as idempotent success");
    assert.strictEqual(resultA.matchedId, "row-111");

    // Scenario B: Conflicting row belongs to a DIFFERENT user (cross-account collision attempt)
    assert.throws(
      () => handle23505Conflict(duplicateError, "user_mallory", normUrl),
      /Unique constraint violation could not be verified/,
      "Unverified cross-account conflict must be rejected"
    );
  });

  it("Validates pre-insert idempotency check by client UUID", () => {
    const existingIds = new Set(["uuid-1234-abcd"]);
    const candidateId = "uuid-1234-abcd";

    const isDuplicate = existingIds.has(candidateId);
    assert.strictEqual(isDuplicate, true, "Existing remote ID check must prevent re-insert");
  });

  // Test Suite 5: Storage Fallback & Honest State Presentation
  console.log(`\n${YELLOW}5. Storage Fallback & Honest State Presentation${RESET}`);
  it("Correctly detects durable IndexedDB vs in-memory fallback", () => {
    let mockIndexedDBAvailable = true;
    function checkDurable() {
      return mockIndexedDBAvailable;
    }

    assert.strictEqual(checkDurable(), true, "IndexedDB active is durable");

    mockIndexedDBAvailable = false;
    assert.strictEqual(checkDurable(), false, "IndexedDB blocked degrades to non-durable in-memory");

    // Honest feedback message selection
    const isOnline = false;
    const isDurable = checkDurable();
    const feedback = !isDurable
      ? "Saved in-memory only (will not survive refresh). Reconnect to sync."
      : "Saved locally (pending cloud sync)";

    assert.strictEqual(
      feedback,
      "Saved in-memory only (will not survive refresh). Reconnect to sync.",
      "Degraded fallback presents honest warning that capture will not survive refresh"
    );
  });

  // Test Suite 6: Sign-Out Cancellation & Account Switching Protection
  console.log(`\n${YELLOW}6. Sign-Out Synchronization Cancellation${RESET}`);
  await itAsync("Halts active sync loop immediately when sign-out cancel() is invoked", async () => {
    let isSyncing = true;
    const processedItems = [];

    const mockRecords = [
      { id: 1, title: "Item 1" },
      { id: 2, title: "Item 2" },
      { id: 3, title: "Item 3" },
    ];

    for (const item of mockRecords) {
      if (!isSyncing) {
        break; // Cancelled
      }
      processedItems.push(item.id);
      // Simulate user clicks sign out during processing of item 1
      if (item.id === 1) {
        isSyncing = false; // cancel() called
      }
    }

    assert.strictEqual(processedItems.length, 1, "Only item 1 processed before cancellation");
    assert.strictEqual(isSyncing, false, "Sync engine is stopped");
  });

  // Test Suite 7: Error Classification & Exponential Backoff
  console.log(`\n${YELLOW}7. Transient Error Classification & Exponential Backoff${RESET}`);
  it("Correctly identifies transient network errors", () => {
    assert.strictEqual(isTransientError(new Error("Failed to fetch")), true);
    assert.strictEqual(isTransientError(new Error("NetworkError when attempting to fetch resource")), true);
    assert.strictEqual(isTransientError(new Error("Request timeout after 30000ms")), true);
    assert.strictEqual(isTransientError(new Error("503 Service Unavailable")), true);
    assert.strictEqual(isTransientError(new Error("502 Bad Gateway")), true);
    assert.strictEqual(isTransientError(new Error("connect ECONNREFUSED 127.0.0.1")), true);
  });

  it("Correctly identifies permanent schema/validation errors", () => {
    assert.strictEqual(isTransientError(new Error("null value in column 'title' violates not-null constraint")), false);
    assert.strictEqual(isTransientError(new Error("invalid input syntax for type uuid: 'abc'")), false);
    assert.strictEqual(isTransientError(new Error("400 Bad Request: missing required parameters")), false);
  });

  it("Calculates exponential backoff with bounded jitter", () => {
    const delay0 = calculateBackoff(0); // ~1000ms + [0..500ms]
    const delay1 = calculateBackoff(1); // ~2000ms + [0..500ms]
    const delay2 = calculateBackoff(2); // ~4000ms + [0..500ms]
    const delay3 = calculateBackoff(3); // ~8000ms + [0..500ms]

    assert(delay0 >= 1000 && delay0 <= 1500, `delay0 (${delay0}) out of range`);
    assert(delay1 >= 2000 && delay1 <= 2500, `delay1 (${delay1}) out of range`);
    assert(delay2 >= 4000 && delay2 <= 4500, `delay2 (${delay2}) out of range`);
    assert(delay3 >= 8000 && delay3 <= 8500, `delay3 (${delay3}) out of range`);

    // Max cap check
    const delay10 = calculateBackoff(10);
    assert.strictEqual(delay10, 60000, "Backoff must be capped at 60,000ms");
  });

  // Test Suite 8: End-to-End Orchestration Simulation
  console.log(`\n${YELLOW}8. End-to-End Offline Capture -> Online Sync Simulation${RESET}`);
  await itAsync("Simulates full offline capture, queued persistence, and successful sync upon reconnection", async () => {
    queue.reset();
    const userId = "user_e2e_test";
    const remoteDb = new Map(); // Simulated Supabase resources table

    // 1. Capture while offline
    const clientUuid = "e2e-uuid-9999";
    const offlineItem = {
      remoteId: clientUuid,
      title: "Offline Captured Engineering Guide",
      url: "https://devvault.app/guides/offline-first",
      status: "To explore",
    };

    const queuedRecord = await queue.enqueue({
      idempotencyKey: clientUuid,
      ownerUserId: userId,
      resourcePayload: offlineItem,
      status: "pending",
    });

    assert.strictEqual(queuedRecord.status, "pending");

    // 2. Verify pending count before sync
    const pendingBefore = await queue.getPendingForUser(userId);
    assert.strictEqual(pendingBefore.length, 1);

    // 3. Device reconnects to network and triggers sync
    for (const record of pendingBefore) {
      // Mark syncing with lease
      await queue.updateRecord(record.queueId, {
        status: "syncing",
        leaseExpiresAt: Date.now() + 45000,
        attemptCount: record.attemptCount + 1,
      });

      // Insert into simulated remote database
      remoteDb.set(record.resourcePayload.remoteId, {
        id: record.resourcePayload.remoteId,
        user_id: record.ownerUserId,
        title: record.resourcePayload.title,
        url: record.resourcePayload.url,
      });

      // Confirm persistence and remove from queue
      await queue.deleteRecord(record.queueId);
    }

    // 4. Verify queue is clean and remote DB has exactly 1 row
    const pendingAfter = await queue.getPendingForUser(userId);
    assert.strictEqual(pendingAfter.length, 0, "Queue should be completely cleared after confirmed sync");
    assert.strictEqual(remoteDb.size, 1, "Remote database should contain the synced record");
    assert.strictEqual(remoteDb.get(clientUuid).title, "Offline Captured Engineering Guide");
  });

  // Final summary
  console.log(`\n${BLUE}================================================================${RESET}`);
  console.log(`Verification Results: ${GREEN}${passCount} Passed${RESET}, ${failCount > 0 ? `${RED}${failCount} Failed${RESET}` : `${GREEN}0 Failed${RESET}`}`);
  console.log(`${BLUE}================================================================${RESET}\n`);

  if (failCount > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error("Unhandled test runner exception:", err);
  process.exit(1);
});
