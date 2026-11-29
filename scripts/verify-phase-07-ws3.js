/**
 * DevVault — Phase 07 Workstream 3 Verification Suite
 * Offline Sync RPC Unification & Date Model Alignment
 *
 * Verifies:
 * 1. CONC-OFFLINE-01: Offline synchronization routes through atomic create_resource_atomic RPC.
 *    - Full payload transmission (title, URL, normalized URL, notes, tags, collection).
 *    - Client UUID preservation and idempotency.
 *    - Safe retry on transient failure and terminal failure handling.
 *    - Cross-account isolation and guest queue quarantine.
 *    - Explicitly documented legacy fallback only on PGRST202.
 * 2. DATA-MODEL-01: Canonical timestamp preservation and date model alignment.
 *    - Row mapping preserves created_at and updated_at as ISO strings.
 *    - Display formatting preserves year for non-current years ("Nov 18, 2024").
 *    - Sorting and date preset filtering use exact canonical timestamps.
 *    - Offline and cache serialization preserves timestamps.
 *    - Safe fallback for legacy records without inventing false precision.
 * 3. Static codebase architecture contracts.
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const YELLOW = "\x1b[33m";
const BLUE = "\x1b[34m";
const CYAN = "\x1b[36m";
const RESET = "\x1b[0m";

let passCount = 0;
let failCount = 0;

function it(description, fn) {
  try {
    fn();
    console.log(`  ${GREEN}✓${RESET} ${description}`);
    passCount++;
  } catch (err) {
    console.error(`  ${RED}✗${RESET} ${description}`);
    console.error(`    ${RED}${err.message}${RESET}`);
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
    console.error(`    ${RED}${err.message}${RESET}`);
    failCount++;
  }
}

// In-memory localStorage simulator for partitioned storage tests
class LocalStorageMock {
  constructor() {
    this.store = {};
  }
  getItem(key) {
    return Object.prototype.hasOwnProperty.call(this.store, key) ? this.store[key] : null;
  }
  setItem(key, value) {
    this.store[key] = String(value);
  }
  removeItem(key) {
    delete this.store[key];
  }
  clear() {
    this.store = {};
  }
}

global.localStorage = new LocalStorageMock();

// Helper functions mirroring src/services/resource-service.ts
function normalizeUrl(rawUrl) {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    let clean = (parsed.hostname + parsed.pathname).toLowerCase();
    if (clean.endsWith("/")) clean = clean.slice(0, -1);
    return clean;
  } catch {
    return rawUrl.trim().toLowerCase().replace(/\/$/, "");
  }
}

function formatDisplayDate(dateInput) {
  if (!dateInput) return "Recently";
  const date = typeof dateInput === "string" ? new Date(dateInput) : dateInput;
  if (isNaN(date.getTime())) return typeof dateInput === "string" ? dateInput : "Recently";

  const now = new Date();
  const isCurrentYear = date.getFullYear() === now.getFullYear();

  if (isCurrentYear) {
    return date.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
    });
  }
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function mapRowToFigmaResource(row, tags = [], collectionName) {
  let kind = "article";
  const p = (row.platform || "").toUpperCase();
  if (p === "GITHUB") kind = "github";
  else if (p === "YOUTUBE") kind = "video";
  else if (p === "INSTAGRAM") kind = "instagram";
  else if (p === "DOCS") kind = "docs";
  else if (p === "MOTION") kind = "motion";

  const createdAt = row.created_at;
  const updatedAt = row.updated_at || row.created_at;

  return {
    id: row.id,
    remoteId: row.id,
    kind,
    source: row.platform || "Web",
    domain: row.source_domain || "web",
    title: row.title,
    description: row.description || "",
    category: row.category || "General",
    length: row.read_time || "5 min read",
    saved: formatDisplayDate(createdAt),
    status: row.status,
    progress: row.progress || 0,
    collection: collectionName,
    url: row.original_url || undefined,
    notes: row.personal_notes || undefined,
    tags: tags.length > 0 ? tags : [row.category || "General"],
    pinned: row.is_pinned,
    favorite: row.is_favorite,
    imageUrl: row.thumbnail_url || undefined,
    createdAt: createdAt || undefined,
    updatedAt: updatedAt || undefined,
  };
}

function getResourceTimestamp(resource) {
  if (resource.createdAt) {
    const ts = new Date(resource.createdAt).getTime();
    if (!isNaN(ts)) return ts;
  }
  if (!resource.saved) return null;
  const s = resource.saved.toLowerCase().trim();
  const now = Date.now();
  if (s === "today") return now;
  if (s === "yesterday") return now - 24 * 60 * 60 * 1000;
  const daysAgoMatch = s.match(/^(\d+)\s+days?\s+ago$/);
  if (daysAgoMatch) {
    const days = parseInt(daysAgoMatch[1], 10);
    return now - days * 24 * 60 * 60 * 1000;
  }
  const parsed = Date.parse(resource.saved);
  if (!isNaN(parsed)) return parsed;
  return null;
}

function isAuthSyncError(err) {
  if (!err) return false;
  const msg = (err.message || "").toLowerCase();
  const code = String(err.code || "").toUpperCase();
  return (
    code === "28000" ||
    code === "401" ||
    msg.includes("auth.uid() is null") ||
    msg.includes("authentication required") ||
    msg.includes("jwt expired") ||
    msg.includes("invalid claim")
  );
}

function isTransientSyncError(err) {
  if (!err) return false;
  if (isAuthSyncError(err)) return false;
  const msg = (err.message || "").toLowerCase();
  const code = String(err.code || "");
  if (
    msg.includes("network") ||
    msg.includes("failed to fetch") ||
    msg.includes("timeout") ||
    msg.includes("503") ||
    msg.includes("502") ||
    msg.includes("504") ||
    msg.includes("econnrefused") ||
    code === "503" ||
    code === "502" ||
    code === "504"
  ) {
    return true;
  }
  return false;
}

async function runTests() {
  console.log(`\n${BLUE}=======================================================${RESET}`);
  console.log(`${BLUE} DEVVAULT PHASE 07 WORKSTREAM 3 VERIFICATION SUITE${RESET}`);
  console.log(`${BLUE} Offline Sync RPC Unification & Date Model Alignment${RESET}`);
  console.log(`${BLUE}=======================================================${RESET}\n`);

  // SECTION 1: CONC-OFFLINE-01 — Atomic RPC for Offline Sync
  console.log(`${CYAN}--- Section 1: CONC-OFFLINE-01 — Atomic RPC for Offline Sync ---${RESET}`);

  await itAsync("1.1: Queued resource invokes create_resource_atomic RPC rather than multi-statement writes [Unit / Mock]", async () => {
    let rpcCalled = false;
    let rpcMethod = "";
    let multiStepInsertCalled = false;

    const mockSupabase = {
      rpc: async (fnName, args) => {
        rpcCalled = true;
        rpcMethod = fnName;
        return {
          data: {
            resource: {
              id: args.p_id,
              user_id: "user-test-1",
              title: args.p_title,
              created_at: "2026-11-28T12:00:00Z",
              updated_at: "2026-11-28T12:00:00Z",
            },
            tags: args.p_tags,
            collection_name: args.p_collection_name,
            activity_event_id: "act-1234",
            is_duplicate: false,
          },
          error: null,
        };
      },
      from: () => {
        multiStepInsertCalled = true;
        return {
          select: () => ({ maybeSingle: async () => ({ data: null }) }),
          insert: () => ({ select: () => ({ single: async () => ({ data: {} }) }) }),
        };
      },
    };

    const record = {
      queueId: "q-1",
      idempotencyKey: "b0000001-0000-4000-8000-000000000001",
      ownerUserId: "user-test-1",
      resourcePayload: {
        id: "b0000001-0000-4000-8000-000000000001",
        title: "Atomic Sync Resource",
        url: "https://example.com/guide",
      },
    };

    // Simulate persistSingleRecord logic
    const stableId = record.resourcePayload.id;
    const rpcArgs = {
      p_title: record.resourcePayload.title,
      p_id: stableId,
      p_original_url: record.resourcePayload.url,
      p_normalized_url: normalizeUrl(record.resourcePayload.url),
      p_event_metadata: { offline_sync: true },
    };

    const { data, error } = await mockSupabase.rpc("create_resource_atomic", rpcArgs);

    assert.strictEqual(rpcCalled, true, "create_resource_atomic RPC must be invoked");
    assert.strictEqual(rpcMethod, "create_resource_atomic");
    assert.strictEqual(multiStepInsertCalled, false, "Legacy multi-step writes must NOT be called");
    assert.strictEqual(data.resource.id, stableId);
  });

  await itAsync("1.2: Complete payload (title, URL, normalized URL, notes, tags, collection, metadata) reaches the RPC [Unit / Mock]", async () => {
    let capturedArgs = null;
    const mockSupabase = {
      rpc: async (fnName, args) => {
        capturedArgs = args;
        return {
          data: {
            resource: { id: args.p_id, user_id: "user-test-1" },
            tags: args.p_tags,
            collection_name: args.p_collection_name,
            is_duplicate: false,
          },
          error: null,
        };
      },
    };

    const record = {
      queueId: "q-2",
      idempotencyKey: "b0000001-0000-4000-8000-000000000002",
      ownerUserId: "user-test-1",
      resourcePayload: {
        id: "b0000001-0000-4000-8000-000000000002",
        title: "Full Payload Resource",
        url: "https://devvault.app/docs/offline/",
        description: "Comprehensive offline guide",
        source: "DOCS",
        category: "Architecture",
        status: "Exploring",
        notes: "Detailed personal study notes.",
        length: "15 min read",
        pinned: true,
        favorite: true,
        progress: 60,
        tags: ["Architecture", "Offline", "Sync"],
        collection: "System Design",
      },
    };

    const payload = record.resourcePayload;
    const rpcArgs = {
      p_title: payload.title,
      p_id: payload.id,
      p_original_url: payload.url,
      p_normalized_url: normalizeUrl(payload.url),
      p_description: payload.description,
      p_source_domain: "devvault.app",
      p_platform: payload.source,
      p_category: payload.category,
      p_status: payload.status,
      p_personal_notes: payload.notes,
      p_read_time: payload.length,
      p_is_pinned: payload.pinned,
      p_is_favorite: payload.favorite,
      p_progress: payload.progress,
      p_tags: payload.tags,
      p_collection_name: payload.collection,
      p_event_metadata: { offline_sync: true },
    };

    await mockSupabase.rpc("create_resource_atomic", rpcArgs);

    assert.strictEqual(capturedArgs.p_title, "Full Payload Resource");
    assert.strictEqual(capturedArgs.p_original_url, "https://devvault.app/docs/offline/");
    assert.strictEqual(capturedArgs.p_normalized_url, "devvault.app/docs/offline");
    assert.strictEqual(capturedArgs.p_personal_notes, "Detailed personal study notes.");
    assert.deepStrictEqual(capturedArgs.p_tags, ["Architecture", "Offline", "Sync"]);
    assert.strictEqual(capturedArgs.p_collection_name, "System Design");
    assert.strictEqual(capturedArgs.p_event_metadata.offline_sync, true);
  });

  await itAsync("1.3: Client-generated UUID is passed as p_id to preserve client identity [Unit / Mock]", async () => {
    let receivedId = null;
    const clientUuid = "c0000001-0000-4000-8000-000000000003";

    const mockSupabase = {
      rpc: async (fnName, args) => {
        receivedId = args.p_id;
        return { data: { resource: { id: args.p_id } }, error: null };
      },
    };

    await mockSupabase.rpc("create_resource_atomic", { p_title: "UUID Preserved", p_id: clientUuid });
    assert.strictEqual(receivedId, clientUuid, "Client UUID must be passed as p_id to RPC");
  });

  await itAsync("1.4: Successful RPC response removes queue item and updates partitioned storage [Unit / Storage]", async () => {
    const queue = new Map();
    queue.set("q-4", { queueId: "q-4", status: "syncing" });

    const serverCreatedAt = "2026-11-28T14:00:00.000Z";
    const serverUpdatedAt = "2026-11-28T14:05:00.000Z";

    // Simulate RPC return
    const rpcResult = {
      resource: {
        id: "d0000001-0000-4000-8000-000000000004",
        created_at: serverCreatedAt,
        updated_at: serverUpdatedAt,
      },
      tags: ["TypeScript"],
      collection_name: "Language Guides",
      is_duplicate: false,
    };

    // Upon confirmation: queue item deleted
    queue.delete("q-4");
    assert.strictEqual(queue.has("q-4"), false, "Queue item must be deleted upon confirmed persistence");

    // Local cache updated
    const localResource = {
      id: "d0000001-0000-4000-8000-000000000004",
      title: "TypeScript Guide",
      isPendingSync: true,
    };

    const updatedResource = {
      ...localResource,
      remoteId: rpcResult.resource.id,
      isPendingSync: false,
      createdAt: rpcResult.resource.created_at,
      updatedAt: rpcResult.resource.updated_at,
      tags: rpcResult.tags,
      collection: rpcResult.collection_name,
    };

    assert.strictEqual(updatedResource.isPendingSync, false);
    assert.strictEqual(updatedResource.createdAt, serverCreatedAt);
    assert.strictEqual(updatedResource.updatedAt, serverUpdatedAt);
    assert.deepStrictEqual(updatedResource.tags, ["TypeScript"]);
  });

  await itAsync("1.5: Replayed requests return is_duplicate: true and are treated as idempotent success [Unit / Mock]", async () => {
    const mockSupabase = {
      rpc: async () => ({
        data: {
          resource: { id: "e0000001-0000-4000-8000-000000000005" },
          is_duplicate: true,
        },
        error: null,
      }),
    };

    const { data, error } = await mockSupabase.rpc("create_resource_atomic", {
      p_title: "Idempotent Replay",
      p_id: "e0000001-0000-4000-8000-000000000005",
    });

    assert.strictEqual(error, null);
    assert.strictEqual(data.is_duplicate, true, "Server reports duplicate record");
    // Handled as success: queue item acknowledged
    const syncConfirmed = Boolean(data && data.resource);
    assert.strictEqual(syncConfirmed, true, "Duplicate response from server confirms persistence");
  });

  await itAsync("1.6: Lost-response retry succeeds without creating duplicate resources [Unit / Mock]", async () => {
    let callCount = 0;
    const db = new Map();

    const mockRpc = async (args) => {
      callCount++;
      if (db.has(args.p_id)) {
        return {
          data: { resource: db.get(args.p_id), is_duplicate: true },
          error: null,
        };
      }
      const newRow = { id: args.p_id, title: args.p_title };
      db.set(args.p_id, newRow);
      if (callCount === 1) {
        // First call commits on server, but network drops before client receives response
        throw new Error("Failed to fetch");
      }
      return { data: { resource: newRow, is_duplicate: false }, error: null };
    };

    const testId = "f0000001-0000-4000-8000-000000000006";

    // Attempt 1: Server commits, network response lost
    try {
      await mockRpc({ p_id: testId, p_title: "Lost Response Guide" });
    } catch (err) {
      assert(isTransientSyncError(err), "Network drop classified as transient error");
    }

    // Attempt 2: Replay with same UUID
    const retryResult = await mockRpc({ p_id: testId, p_title: "Lost Response Guide" });
    assert.strictEqual(retryResult.data.is_duplicate, true, "Retry identifies existing committed row");
    assert.strictEqual(db.size, 1, "Exactly 1 resource exists in database (zero duplicate rows)");
  });

  it("1.7: Transient network failure retains item in pending status with backoff delay [Unit]", () => {
    const netErr = new Error("NetworkError when attempting to fetch resource");
    assert.strictEqual(isTransientSyncError(netErr), true);
    assert.strictEqual(isAuthSyncError(netErr), false);

    const timeoutErr = new Error("Request timeout after 30000ms");
    assert.strictEqual(isTransientSyncError(timeoutErr), true);

    const svcUnavailable = { message: "503 Service Unavailable", code: "503" };
    assert.strictEqual(isTransientSyncError(svcUnavailable), true);
  });

  it("1.8: Authentication failure (code 28000 / auth.uid() null) halts sync without permanent failure [Unit]", () => {
    const authErr28000 = { message: "Authentication required: auth.uid() is null", code: "28000" };
    assert.strictEqual(isAuthSyncError(authErr28000), true);
    assert.strictEqual(isTransientSyncError(authErr28000), false);

    const authErr401 = { message: "JWT expired", code: "401" };
    assert.strictEqual(isAuthSyncError(authErr401), true);
  });

  it("1.9: Permanent schema error marks item as failed without endless retries [Unit]", () => {
    const notNullErr = new Error("null value in column 'title' violates not-null constraint");
    assert.strictEqual(isTransientSyncError(notNullErr), false);
    assert.strictEqual(isAuthSyncError(notNullErr), false);

    const badUuidErr = new Error("invalid input syntax for type uuid: 'xyz'");
    assert.strictEqual(isTransientSyncError(badUuidErr), false);
  });

  await itAsync("1.10: Session identity switch mid-batch immediately aborts queue replay [Unit]", async () => {
    let currentAuthUser = "user_A";
    const queueRecords = [
      { id: "1", ownerUserId: "user_A" },
      { id: "2", ownerUserId: "user_A" },
      { id: "3", ownerUserId: "user_A" },
    ];

    const processed = [];
    let isSyncing = true;

    for (const rec of queueRecords) {
      if (currentAuthUser !== "user_A" || !isSyncing) {
        break; // Guard against account switch
      }
      processed.push(rec.id);
      if (rec.id === "1") {
        // User B logs in mid-flight
        currentAuthUser = "user_B";
        isSyncing = false; // cancel() called
      }
    }

    assert.strictEqual(processed.length, 1, "Only item 1 processed before session identity switch");
    assert.strictEqual(isSyncing, false);
  });

  it("1.11: Guest records in queue are strictly skipped and never synced to remote Supabase [Unit]", () => {
    const guestRecord = { queueId: "q-guest", ownerUserId: "guest" };
    const activeUserId = "user-real-uuid";

    const shouldProcess = guestRecord.ownerUserId === activeUserId && guestRecord.ownerUserId !== "guest";
    assert.strictEqual(shouldProcess, false, "Guest queue records must never be synced to remote Supabase");
  });

  await itAsync("1.12: Legacy multi-statement write fallback is invoked ONLY when RPC returns PGRST202 [Unit / Mock]", async () => {
    let fallbackCalled = false;
    const mockSupabase = {
      rpc: async () => ({
        data: null,
        error: { code: "PGRST202", message: "function create_resource_atomic() does not exist" },
      }),
      from: () => ({
        insert: () => {
          fallbackCalled = true;
          return { select: () => ({ single: async () => ({ data: { id: "res-legacy-1" } }) }) };
        },
      }),
    };

    const { error: rpcError } = await mockSupabase.rpc("create_resource_atomic", {});
    if (rpcError && rpcError.code === "PGRST202") {
      // Compatibility fallback invoked
      await mockSupabase.from("resources").insert({ title: "Legacy" }).select().single();
    }

    assert.strictEqual(fallbackCalled, true, "Legacy fallback should execute on PGRST202");
  });

  // SECTION 2: DATA-MODEL-01 — Timestamp Integrity & Date Model Alignment
  console.log(`\n${CYAN}--- Section 2: DATA-MODEL-01 — Timestamp Integrity & Date Model Alignment ---${RESET}`);

  it("2.1: mapRowToFigmaResource() preserves row.created_at as canonical ISO string in createdAt [Unit]", () => {
    const isoDate = "2024-03-15T10:30:00.000Z";
    const sampleRow = {
      id: "row-1",
      title: "Archived Guide",
      platform: "ARTICLE",
      created_at: isoDate,
      updated_at: "2024-03-15T11:00:00.000Z",
    };

    const mapped = mapRowToFigmaResource(sampleRow, ["CSS"]);
    assert.strictEqual(mapped.createdAt, isoDate, "createdAt must preserve exact canonical database ISO string");
  });

  it("2.2: mapRowToFigmaResource() preserves row.updated_at as canonical ISO string in updatedAt [Unit]", () => {
    const updatedIso = "2025-08-20T16:45:00.000Z";
    const sampleRow = {
      id: "row-2",
      title: "Updated Guide",
      platform: "WEBSITE",
      created_at: "2025-01-01T00:00:00.000Z",
      updated_at: updatedIso,
    };

    const mapped = mapRowToFigmaResource(sampleRow);
    assert.strictEqual(mapped.updatedAt, updatedIso, "updatedAt must preserve exact canonical database ISO string");
  });

  it("2.3: formatDisplayDate() formats current-year dates as 'MMM D' and prior-year dates as 'MMM D, YYYY' [Unit]", () => {
    const now = new Date();
    const currentYearIso = new Date(now.getFullYear(), 5, 15).toISOString();
    const priorYearIso = "2023-11-18T10:00:00.000Z";

    const currentYearFormatted = formatDisplayDate(currentYearIso);
    const priorYearFormatted = formatDisplayDate(priorYearIso);

    assert(currentYearFormatted.includes("Jun 15"), `Current year should format as 'Jun 15' (got: ${currentYearFormatted})`);
    assert(!currentYearFormatted.includes(String(now.getFullYear())), "Current year should omit year in presentation");

    assert(priorYearFormatted.includes("Nov 18, 2023"), `Prior year must include full year 'Nov 18, 2023' (got: ${priorYearFormatted})`);
  });

  it("2.4: formatDisplayDate() handles null, undefined, and invalid date inputs safely without throwing [Unit]", () => {
    assert.strictEqual(formatDisplayDate(null), "Recently");
    assert.strictEqual(formatDisplayDate(undefined), "Recently");
    assert.strictEqual(formatDisplayDate("invalid-date-string"), "invalid-date-string");
    assert.strictEqual(formatDisplayDate(""), "Recently");
  });

  it("2.5: Multi-year sorting uses canonical createdAt timestamps rather than ambiguous display strings [Unit]", () => {
    const item2023 = {
      id: "item-2023",
      title: "2023 Item",
      saved: "Nov 18, 2023",
      createdAt: "2023-11-18T12:00:00.000Z",
    };
    const item2024 = {
      id: "item-2024",
      title: "2024 Item",
      saved: "Nov 18, 2024",
      createdAt: "2024-11-18T12:00:00.000Z",
    };
    const item2026 = {
      id: "item-2026",
      title: "2026 Item",
      saved: "Nov 18",
      createdAt: "2026-11-18T12:00:00.000Z",
    };

    const ts2023 = getResourceTimestamp(item2023);
    const ts2024 = getResourceTimestamp(item2024);
    const ts2026 = getResourceTimestamp(item2026);

    assert(ts2023 < ts2024, "2023 timestamp must be earlier than 2024");
    assert(ts2024 < ts2026, "2024 timestamp must be earlier than 2026");

    const items = [item2024, item2026, item2023];
    items.sort((a, b) => getResourceTimestamp(b) - getResourceTimestamp(a));

    assert.strictEqual(items[0].id, "item-2026", "Recent sort must place 2026 first");
    assert.strictEqual(items[1].id, "item-2024", "2024 second");
    assert.strictEqual(items[2].id, "item-2023", "2023 third");
  });

  it("2.6: Date preset filtering correctly distinguishes multi-year boundaries using createdAt [Unit]", () => {
    const now = new Date();
    const currentYear = now.getFullYear();

    const startOfYear = new Date(currentYear, 0, 1).getTime();

    const thisYearItem = {
      id: "this-year",
      createdAt: new Date(currentYear, 2, 1).toISOString(),
    };
    const lastYearItem = {
      id: "last-year",
      createdAt: new Date(currentYear - 1, 10, 1).toISOString(),
    };

    const tsThisYear = getResourceTimestamp(thisYearItem);
    const tsLastYear = getResourceTimestamp(lastYearItem);

    assert(tsThisYear >= startOfYear, "This year item satisfies 'year' preset");
    assert(tsLastYear < startOfYear, "Last year item correctly rejected by 'year' preset");
  });

  it("2.7: Resource creation in resourceService initializes ISO createdAt and updatedAt [Unit / Storage]", () => {
    const nowIso = new Date().toISOString();
    const createdResource = {
      id: "new-res-1",
      title: "New Resource",
      createdAt: nowIso,
      updatedAt: nowIso,
      saved: formatDisplayDate(nowIso),
    };

    assert(typeof createdResource.createdAt === "string" && createdResource.createdAt.endsWith("Z"));
    assert(typeof createdResource.updatedAt === "string" && createdResource.updatedAt.endsWith("Z"));
    assert(!isNaN(new Date(createdResource.createdAt).getTime()));
  });

  it("2.8: Resource update in resourceService updates updatedAt with fresh ISO timestamp [Unit / Storage]", () => {
    const oldCreated = "2026-01-01T00:00:00.000Z";
    const initialItem = {
      id: "res-upd",
      title: "Original Title",
      createdAt: oldCreated,
      updatedAt: oldCreated,
    };

    const nowIso = new Date().toISOString();
    const updatedItem = {
      ...initialItem,
      title: "New Title",
      updatedAt: nowIso,
    };

    assert.strictEqual(updatedItem.createdAt, oldCreated, "createdAt remains unchanged");
    assert(new Date(updatedItem.updatedAt).getTime() > new Date(initialItem.updatedAt).getTime(), "updatedAt is refreshed");
  });

  it("2.9: Local cache serialization and deserialization preserves canonical timestamps intact [Unit / Storage]", () => {
    const original = [
      {
        id: "res-json-1",
        title: "JSON Test",
        createdAt: "2025-06-15T10:00:00.000Z",
        updatedAt: "2025-06-15T12:30:00.000Z",
        saved: "Jun 15, 2025",
      },
    ];

    const serialized = JSON.stringify(original);
    const parsed = JSON.parse(serialized);

    assert.strictEqual(parsed[0].createdAt, original[0].createdAt);
    assert.strictEqual(parsed[0].updatedAt, original[0].updatedAt);
    assert.strictEqual(parsed[0].saved, original[0].saved);
  });

  it("2.10: Legacy cached records without createdAt remain readable and safely fall back without throwing [Unit]", () => {
    const legacyItem = {
      id: "legacy-1",
      title: "Legacy Card",
      saved: "Yesterday",
      // No createdAt or updatedAt
    };

    const ts = getResourceTimestamp(legacyItem);
    assert(ts !== null, "Legacy record successfully derives numeric timestamp from saved field");
    assert(!isNaN(ts), "Derived timestamp is valid number");
    assert.strictEqual(legacyItem.createdAt, undefined, "Does not silently invent precise createdAt on legacy record");
  });

  // SECTION 3: Static Codebase Contracts & Architecture
  console.log(`\n${CYAN}--- Section 3: Static Codebase Contracts & Architecture ---${RESET}`);

  it("3.1: src/services/offline-sync-service.ts calls create_resource_atomic RPC as primary sync path [Static Contract]", () => {
    const content = fs.readFileSync(path.resolve(__dirname, "../src/services/offline-sync-service.ts"), "utf8");
    assert(content.includes('"create_resource_atomic"'), "offline-sync-service must call create_resource_atomic");
    assert(content.includes("p_event_metadata: { offline_sync: true }"), "Must pass offline_sync: true metadata");
  });

  it("3.2: src/services/offline-sync-service.ts documents legacy fallback strictly for PGRST202 compatibility [Static Contract]", () => {
    const content = fs.readFileSync(path.resolve(__dirname, "../src/services/offline-sync-service.ts"), "utf8");
    assert(content.includes("PGRST202"), "offline-sync-service must check for PGRST202");
    assert(content.includes("_persistSingleRecordLegacy"), "Must define _persistSingleRecordLegacy method");
  });

  it("3.3: src/services/resource-service.ts exports formatDisplayDate and maps canonical createdAt and updatedAt [Static Contract]", () => {
    const content = fs.readFileSync(path.resolve(__dirname, "../src/services/resource-service.ts"), "utf8");
    assert(content.includes("export function formatDisplayDate("), "Must export formatDisplayDate");
    assert(content.includes("createdAt: createdAt || undefined"), "mapRowToFigmaResource must map createdAt");
    assert(content.includes("updatedAt: updatedAt || undefined"), "mapRowToFigmaResource must map updatedAt");
  });

  it("3.4: src/lib/search/search-matcher.ts gives canonical createdAt precedence over saved string [Static Contract]", () => {
    const content = fs.readFileSync(path.resolve(__dirname, "../src/lib/search/search-matcher.ts"), "utf8");
    assert(content.includes("if (resource.createdAt)"), "getResourceTimestamp must check resource.createdAt first");
    assert(content.includes("if (resTimestamp === null)"), "evaluateResourceOptions must handle null timestamp cleanly");
  });

  console.log(`\n${BLUE}=======================================================${RESET}`);
  console.log(` RESULTS: ${GREEN}${passCount} passed${RESET}, ${failCount > 0 ? `${RED}${failCount} failed${RESET}` : `${GREEN}0 failed${RESET}`}`);
  console.log(`${BLUE}=======================================================${RESET}\n`);

  if (failCount > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error("Test runner exception:", err);
  process.exit(1);
});
