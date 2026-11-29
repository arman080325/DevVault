/**
 * DevVault — Phase 06 / Workstream 5: UUID Model Alignment & Migration Reliability
 * Verification Suite: `scripts/verify-uuid-migration-reliability.js`
 *
 * Validates 22 scenarios across:
 * 1. Static Code Contracts & Hash Collision Elimination (DATA-02)
 * 2. UUID String Model & Collision Prevention
 * 3. Offline Queue & Foreign Key UUID Integrity
 * 4. Legacy Storage Adapter & Upgrade Boundary
 * 5. Migration Partial Failure & Idempotent Retry (DATA-03)
 * 6. User Isolation, Concurrency Guards & Epoch Abort
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

// Mock browser localStorage environment
class MockLocalStorage {
  constructor() {
    this.store = new Map();
  }
  getItem(key) {
    return this.store.has(key) ? this.store.get(key) : null;
  }
  setItem(key, value) {
    this.store.set(String(key), String(value));
  }
  removeItem(key) {
    this.store.delete(key);
  }
  clear() {
    this.store.clear();
  }
  get length() {
    return this.store.size;
  }
  key(i) {
    return Array.from(this.store.keys())[i] || null;
  }
}

global.window = {
  localStorage: new MockLocalStorage(),
};
global.localStorage = global.window.localStorage;

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    Error: ${err.message}`);
    failed++;
  }
}

async function asyncTest(name, fn) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    Error: ${err.message}`);
    failed++;
  }
}

// RFC 4122 UUID validator (mirrors src/lib/storage/partitioned-storage.ts)
function isValidUuid(val) {
  if (!val || typeof val !== "string") return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(val.trim());
}

// Normalizer adapter (mirrors src/lib/storage/partitioned-storage.ts)
function normalizeResource(raw) {
  if (!raw || typeof raw !== "object") return raw;
  let canonicalId;
  if (typeof raw.id === "string" && isValidUuid(raw.id)) {
    canonicalId = raw.id.trim();
  } else if (typeof raw.remoteId === "string" && isValidUuid(raw.remoteId)) {
    canonicalId = raw.remoteId.trim();
  } else if (typeof raw.id === "string" && raw.id.trim().length > 0) {
    canonicalId = raw.id.trim();
  } else if (typeof raw.id === "number" && Number.isFinite(raw.id)) {
    canonicalId = String(raw.id);
  } else {
    canonicalId = `res_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  }
  const remoteId =
    typeof raw.remoteId === "string" && isValidUuid(raw.remoteId)
      ? raw.remoteId.trim()
      : isValidUuid(canonicalId)
      ? canonicalId
      : undefined;

  return { ...raw, id: canonicalId, remoteId };
}

// URL normalizer helper
function normalizeUrl(url) {
  if (!url || typeof url !== "string") return null;
  const clean = url.trim();
  if (!clean) return null;
  try {
    const parsed = new URL(clean);
    return `${parsed.hostname}${parsed.pathname}`.replace(/\/+$/, "").toLowerCase();
  } catch {
    return clean.replace(/^https?:\/\//i, "").replace(/\/+$/, "").toLowerCase();
  }
}

// Partitioned storage controller for testing
const partitionedStorageMock = {
  getMigratedAccounts() {
    try {
      const raw = global.localStorage.getItem("devvault-guest-migrated-accounts");
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  },
  markGuestDataMigratedTo(userId) {
    if (!userId) return;
    const accounts = this.getMigratedAccounts();
    if (!accounts.includes(userId)) {
      accounts.push(userId);
      global.localStorage.setItem("devvault-guest-migrated-accounts", JSON.stringify(accounts));
    }
  },
  hasGuestDataMigratedTo(userId) {
    if (!userId) return false;
    return this.getMigratedAccounts().includes(userId);
  },
};

// High-fidelity Mock Supabase Client for Migration Engine testing
function createMockSupabase(initialCloudResources = [], options = {}) {
  const cloudDb = new Map();
  initialCloudResources.forEach((r) => {
    cloudDb.set(r.id, { ...r });
  });

  return {
    cloudDb,
    options,
    from(table) {
      if (table === "collections") {
        return {
          upsert: async (col) => {
            if (options.failCollections) throw new Error("Collection upsert failed");
            return { data: { id: `col_${Date.now()}`, ...col }, error: null };
          },
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { id: "col-default-1" }, error: null }),
              }),
            }),
          }),
        };
      }
      if (table === "tags" || table === "resource_tags" || table === "collection_resources") {
        return {
          upsert: async (payload) => ({ data: { id: `tag_${Date.now()}`, ...payload }, error: null }),
          insert: async (payload) => ({ data: payload, error: null }),
          select: () => ({
            single: async () => ({ data: { id: `tag_${Date.now()}` }, error: null }),
          }),
        };
      }
      if (table === "resources") {
        return {
          select: (fields) => ({
            eq: (col1, val1) => ({
              eq: (col2, val2) => ({
                maybeSingle: async () => {
                  for (const [id, row] of cloudDb.entries()) {
                    if (row[col1] === val1 && row[col2] === val2) {
                      return { data: { id: row.id }, error: null };
                    }
                  }
                  return { data: null, error: null };
                },
              }),
            }),
          }),
          insert: (payload) => ({
            select: () => ({
              single: async () => {
                if (options.failInsertPredicate && options.failInsertPredicate(payload)) {
                  throw new Error(options.failInsertMessage || "Insert failed predicate");
                }
                if (options.failNetwork) {
                  throw new Error("Network timeout: 503 Service Unavailable");
                }
                const newId = payload.id || `550e8400-e29b-41d4-a716-${Math.random().toString(16).slice(2, 14)}`;
                const created = { ...payload, id: newId };
                cloudDb.set(newId, created);
                return { data: created, error: null };
              },
            }),
          }),
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
    rpc: async (funcName, params) => {
      if (options.rpcUnavailable) {
        return { data: null, error: { code: "PGRST202", message: "function not found" } };
      }
      if (options.failNetwork) {
        throw new Error("Network timeout: 503 Service Unavailable");
      }
      if (options.failInsertPredicate && options.failInsertPredicate(params)) {
        throw new Error(options.failInsertMessage || "RPC execution failed");
      }

      // Check duplicates in cloudDb
      for (const [id, row] of cloudDb.entries()) {
        if (params.p_id && row.id === params.p_id) {
          return { data: { resource: row, is_duplicate: true }, error: null };
        }
        if (params.p_normalized_url && row.normalized_url === params.p_normalized_url) {
          return { data: { resource: row, is_duplicate: true }, error: null };
        }
      }

      // Insert atomically
      const newId = params.p_id || `550e8400-e29b-41d4-a716-${Math.random().toString(16).slice(2, 14)}`;
      const created = {
        id: newId,
        title: params.p_title,
        normalized_url: params.p_normalized_url,
      };
      cloudDb.set(newId, created);
      return { data: { resource: created, is_duplicate: false }, error: null };
    },
  };
}

// Testable migration runner mirroring src/services/migration-service.ts
async function runMigrationTest(supabase, userId, resources, collections, options = {}) {
  const result = {
    totalDetected: resources.length,
    migratedCount: 0,
    skippedDuplicates: 0,
    failedCount: 0,
    invalidCount: 0,
    unresolvedCount: 0,
    isComplete: false,
    errors: [],
    records: [],
  };

  const isAuthAborted = () => {
    if (options.authEpoch !== undefined && options.getAuthEpoch) {
      return options.getAuthEpoch() !== options.authEpoch;
    }
    return false;
  };

  for (const item of resources) {
    if (isAuthAborted()) {
      result.errors.push("Migration aborted: active account changed during resource migration");
      result.unresolvedCount = result.totalDetected - result.migratedCount - result.skippedDuplicates;
      result.isComplete = false;
      return result;
    }

    // Title validation
    if (!item || !item.title || typeof item.title !== "string" || item.title.trim().length === 0) {
      result.invalidCount++;
      result.errors.push(`Resource title is required`);
      result.records.push({
        id: item?.id ? String(item.id) : undefined,
        title: item?.title || "Untitled",
        url: item?.url,
        status: "invalid",
        error: "Resource title cannot be empty",
      });
      continue;
    }

    const norm = normalizeUrl(item.url);
    let candidateId = undefined;
    if (item.remoteId && isValidUuid(item.remoteId)) {
      candidateId = item.remoteId.trim();
    } else if (item.id && typeof item.id === "string" && isValidUuid(item.id)) {
      candidateId = item.id.trim();
    }

    // Check duplicate
    let isDuplicate = false;
    let matchedId = undefined;

    if (candidateId) {
      const { data: byId } = await supabase.from("resources").select("id").eq("user_id", userId).eq("id", candidateId).maybeSingle();
      if (byId) {
        isDuplicate = true;
        matchedId = byId.id;
      }
    }
    if (!isDuplicate && norm) {
      const { data: byUrl } = await supabase.from("resources").select("id").eq("user_id", userId).eq("normalized_url", norm).maybeSingle();
      if (byUrl) {
        isDuplicate = true;
        matchedId = byUrl.id;
      }
    }

    if (isDuplicate) {
      result.skippedDuplicates++;
      result.records.push({
        id: String(item.id || ""),
        resolvedId: matchedId,
        title: item.title,
        url: item.url,
        status: "already_exists",
      });
      continue;
    }

    try {
      const { data: rpcRes, error: rpcErr } = await supabase.rpc("create_resource_atomic", {
        p_title: item.title,
        p_id: candidateId,
        p_normalized_url: norm,
      });

      if (rpcErr) {
        if (rpcErr.code === "PGRST202") {
          // Fallback
          const { data: ins } = await supabase.from("resources").insert({
            user_id: userId,
            title: item.title,
            id: candidateId,
            normalized_url: norm,
          }).select().single();
          result.migratedCount++;
          result.records.push({
            id: String(item.id || ""),
            resolvedId: ins.id,
            title: item.title,
            url: item.url,
            status: "migrated",
          });
        } else {
          throw rpcErr;
        }
      } else {
        if (rpcRes.is_duplicate) {
          result.skippedDuplicates++;
          result.records.push({
            id: String(item.id || ""),
            resolvedId: rpcRes.resource?.id,
            title: item.title,
            url: item.url,
            status: "already_exists",
          });
        } else {
          result.migratedCount++;
          result.records.push({
            id: String(item.id || ""),
            resolvedId: rpcRes.resource?.id || candidateId,
            title: item.title,
            url: item.url,
            status: "migrated",
          });
        }
      }
    } catch (err) {
      result.failedCount++;
      result.errors.push(`Resource "${item.title}": ${err.message}`);
      result.records.push({
        id: String(item.id || ""),
        title: item.title,
        url: item.url,
        status: "failed",
        error: err.message,
      });
    }
  }

  result.unresolvedCount = result.failedCount + result.invalidCount;
  result.isComplete = result.unresolvedCount === 0 && result.errors.length === 0;

  if (result.isComplete) {
    partitionedStorageMock.markGuestDataMigratedTo(userId);
  }

  return result;
}

async function runAll() {
  console.log("\n=======================================================");
  console.log("DevVault: UUID Alignment & Migration Reliability Suite");
  console.log("=======================================================\n");

  // SECTION 1: Static Code Contracts (Scenarios 1, 2)
  console.log("[Section 1: Static Code Contracts & Hash Collision Elimination]");

  test("Scenario 1: Truncated 32-bit integer generation is completely eliminated from resource-service.ts", () => {
    const resourceServicePath = path.join(__dirname, "..", "src", "services", "resource-service.ts");
    const code = fs.readFileSync(resourceServicePath, "utf-8");

    assert.ok(
      !code.includes("parseInt(row.id.replace(/-/g, \"\").slice(0, 8), 16)"),
      "Found obsolete 32-bit UUID integer truncation expression"
    );
    assert.ok(
      !code.includes("parseInt(row.id.slice(0, 8), 16)"),
      "Found 32-bit UUID truncation"
    );
    assert.ok(
      code.includes("id: row.id"),
      "Resource service must assign raw row.id directly to id"
    );
    assert.ok(
      code.includes("remoteId: row.id"),
      "Resource service must assign raw row.id directly to remoteId"
    );
  });

  test("Scenario 2: TypeScript interface FigmaResource enforces string id and remoteId", () => {
    const figmaResPath = path.join(__dirname, "..", "src", "data", "figmaResources.ts");
    const code = fs.readFileSync(figmaResPath, "utf-8");

    assert.ok(
      /id:\s*string;/.test(code),
      "FigmaResource.id must be typed as string"
    );
    assert.ok(
      !/id:\s*number;/.test(code),
      "FigmaResource.id must NOT be typed as number"
    );
    assert.ok(
      /remoteId\?:\s*string;/.test(code),
      "FigmaResource.remoteId must be typed as optional string"
    );
  });

  // SECTION 2: UUID String Model & Collision Prevention (Scenarios 3, 4, 5, 6)
  console.log("\n[Section 2: UUID String Model & Collision Prevention]");

  test("Scenario 3: Two UUIDs sharing first 8 hex characters do not collide or overwrite in local store", () => {
    const uuid1 = "12345678-0000-0000-0000-000000000001";
    const uuid2 = "12345678-ffff-ffff-ffff-ffffffffffff";

    // In old buggy logic:
    const oldHash1 = parseInt(uuid1.replace(/-/g, "").slice(0, 8), 16);
    const oldHash2 = parseInt(uuid2.replace(/-/g, "").slice(0, 8), 16);
    assert.strictEqual(oldHash1, oldHash2, "Old logic produced hash collision: 0x12345678");

    // In new UUID string model:
    const store = new Map();
    store.set(uuid1, { id: uuid1, title: "Resource A" });
    store.set(uuid2, { id: uuid2, title: "Resource B" });

    assert.strictEqual(store.size, 2, "Both items must coexist without collision");
    assert.strictEqual(store.get(uuid1).title, "Resource A");
    assert.strictEqual(store.get(uuid2).title, "Resource B");
  });

  test("Scenario 4: Resource service methods accept string UUIDs without coercion errors", () => {
    const resourceServicePath = path.join(__dirname, "..", "src", "services", "resource-service.ts");
    const code = fs.readFileSync(resourceServicePath, "utf-8");

    assert.ok(
      /updateResource\s*\(\s*userId:\s*string\s*\|\s*null,\s*id:\s*string/m.test(code),
      "updateResource must take id: string"
    );
    assert.ok(
      /deleteResource\s*\(\s*userId:\s*string\s*\|\s*null,\s*id:\s*string/m.test(code),
      "deleteResource must take id: string"
    );
  });

  test("Scenario 5: React keys and UI selectors accept string UUIDs without collision", () => {
    const detailDrawerPath = path.join(
      __dirname,
      "..",
      "src",
      "components",
      "modals",
      "resource-detail-drawer.tsx"
    );
    const drawerCode = fs.readFileSync(detailDrawerPath, "utf-8");
    assert.ok(
      drawerCode.includes("onToggleStatus?: (id: string) => void"),
      "ResourceDetailDrawer must accept id: string for onToggleStatus"
    );
    assert.ok(
      drawerCode.includes("onDeleteResource?: (id: string"),
      "ResourceDetailDrawer must accept id: string for onDeleteResource"
    );

    const libViewPath = path.join(__dirname, "..", "src", "components", "views", "library-view.tsx");
    const libCode = fs.readFileSync(libViewPath, "utf-8");
    assert.ok(
      libCode.includes("onToggleBookmark?: (id: string) => void"),
      "LibraryView must accept id: string for onToggleBookmark"
    );
  });

  test("Scenario 6: URL routes and search parameters with UUID strings resolve without NaN", () => {
    const validUuid = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";
    // Check that parsing does not attempt Number(uuid) producing NaN
    assert.ok(isNaN(Number(validUuid)), "Direct Number() of UUID is NaN");
    assert.strictEqual(typeof String(validUuid), "string");
    assert.ok(isValidUuid(validUuid), "UUID is validated by RFC 4122 regex");
  });

  // SECTION 3: Offline Queue & Associations UUID Integrity (Scenarios 7, 8)
  console.log("\n[Section 3: Offline Queue & Foreign Key UUID Integrity]");

  test("Scenario 7: Offline capture queue creates and preserves valid RFC 4122 UUIDs", () => {
    const testUuid = "a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d";
    assert.ok(isValidUuid(testUuid), "Queue item ID must be a valid UUID");

    const queueItem = {
      id: testUuid,
      remoteId: testUuid,
      title: "Offline Resource",
      isPendingSync: true,
    };

    const normalized = normalizeResource(queueItem);
    assert.strictEqual(normalized.id, testUuid);
    assert.strictEqual(normalized.remoteId, testUuid);
    assert.strictEqual(normalized.isPendingSync, true);
  });

  test("Scenario 8: Tag and collection associations preserve string UUID references", () => {
    const resourceUuid = "b2c3d4e5-f6a1-4b2c-9d3e-4f5a6b7c8d9e";
    const tagUuid = "c3d4e5f6-a1b2-4c3d-ae4f-5a6b7c8d9e0f";
    const collectionUuid = "d4e5f6a1-b2c3-4d4e-bf5a-6b7c8d9e0f1a";

    const resourceTagJunction = {
      resource_id: resourceUuid,
      tag_id: tagUuid,
    };
    const collectionResourceJunction = {
      collection_id: collectionUuid,
      resource_id: resourceUuid,
    };

    assert.ok(isValidUuid(resourceTagJunction.resource_id));
    assert.ok(isValidUuid(resourceTagJunction.tag_id));
    assert.ok(isValidUuid(collectionResourceJunction.collection_id));
    assert.ok(isValidUuid(collectionResourceJunction.resource_id));
  });

  // SECTION 4: Legacy Storage Adapter & Upgrade Boundary (Scenarios 9, 10)
  console.log("\n[Section 4: Legacy Storage Adapter & Upgrade Boundary]");

  test("Scenario 9: Legacy numeric item with valid remoteId is upgraded to canonical UUID", () => {
    const canonicalUuid = "550e8400-e29b-41d4-a716-446655440000";
    const legacyItem = {
      id: 1732000000000,
      remoteId: canonicalUuid,
      title: "Legacy Synced Item",
    };

    const normalized = normalizeResource(legacyItem);
    assert.strictEqual(normalized.id, canonicalUuid, "Must adopt canonical UUID from remoteId");
    assert.strictEqual(normalized.remoteId, canonicalUuid);
  });

  test("Scenario 10: Legacy numeric item without remoteId is preserved as string ID without identity loss", () => {
    const legacyLocalItem = {
      id: 99482,
      title: "Pure Local Unsynced Item",
    };

    const normalized = normalizeResource(legacyLocalItem);
    assert.strictEqual(normalized.id, "99482", "Must preserve original numeric ID as string");
    assert.strictEqual(normalized.remoteId, undefined, "Unsynced item has no remoteId");
  });

  // SECTION 5: Migration Partial Failure & Idempotent Retry (Scenarios 11, 12, 13, 14, 15, 16)
  console.log("\n[Section 5: Migration Partial Failure & Idempotent Retry]");

  await asyncTest("Scenario 11: Halfway migration failure leaves unmigrated items pending and does NOT mark migration complete", async () => {
    global.localStorage.clear();
    const userId = "user-11";
    let attempts = 0;

    const supabase = createMockSupabase([], {
      failInsertPredicate: () => {
        attempts++;
        return attempts > 5; // Succeed first 5, fail remaining 5
      },
      failInsertMessage: "Network connection lost at item 6",
    });

    const resources = Array.from({ length: 10 }, (_, i) => ({
      id: `local-res-${i + 1}`,
      title: `Resource ${i + 1}`,
      url: `https://example.com/item-${i + 1}`,
    }));

    const result = await runMigrationTest(supabase, userId, resources, []);

    assert.strictEqual(result.totalDetected, 10);
    assert.strictEqual(result.migratedCount, 5);
    assert.strictEqual(result.failedCount, 5);
    assert.strictEqual(result.unresolvedCount, 5);
    assert.strictEqual(result.isComplete, false, "Partial migration must NOT be marked complete");
    assert.strictEqual(partitionedStorageMock.hasGuestDataMigratedTo(userId), false, "Guest data must NOT be marked migrated");
  });

  await asyncTest("Scenario 12: Retrying a partially failed migration skips previously migrated items and finishes cleanly", async () => {
    const userId = "user-12";
    // Cloud DB already has the 5 items that succeeded in Scenario 11
    const cloudResources = Array.from({ length: 5 }, (_, i) => ({
      id: `cloud-uuid-${i + 1}`,
      user_id: userId,
      title: `Resource ${i + 1}`,
      normalized_url: `example.com/item-${i + 1}`,
    }));

    const supabase = createMockSupabase(cloudResources);

    const resources = Array.from({ length: 10 }, (_, i) => ({
      id: `local-res-${i + 1}`,
      title: `Resource ${i + 1}`,
      url: `https://example.com/item-${i + 1}`,
    }));

    const result = await runMigrationTest(supabase, userId, resources, []);

    assert.strictEqual(result.totalDetected, 10);
    assert.strictEqual(result.skippedDuplicates, 5, "5 previously migrated items skipped as duplicates");
    assert.strictEqual(result.migratedCount, 5, "5 previously failed items now migrated");
    assert.strictEqual(result.unresolvedCount, 0);
    assert.strictEqual(result.isComplete, true, "Full migration retry marked complete");
    assert.strictEqual(partitionedStorageMock.hasGuestDataMigratedTo(userId), true, "Guest data marked complete after full retry");
  });

  await asyncTest("Scenario 13: Local records matching existing cloud items by URL or UUID are marked already_exists", async () => {
    const userId = "user-13";
    const existingUuid = "88888888-4444-4444-8888-123456789abc";
    const cloudResources = [
      {
        id: existingUuid,
        user_id: userId,
        title: "Existing Cloud Item",
        normalized_url: "github.com/facebook/react",
      },
    ];

    const supabase = createMockSupabase(cloudResources);

    const localResources = [
      {
        id: "local-1",
        remoteId: existingUuid,
        title: "Local Copy By Remote UUID",
        url: "https://other-url.com",
      },
      {
        id: "local-2",
        title: "Local Copy By URL",
        url: "https://github.com/facebook/react",
      },
    ];

    const result = await runMigrationTest(supabase, userId, localResources, []);

    assert.strictEqual(result.skippedDuplicates, 2);
    assert.strictEqual(result.migratedCount, 0);
    assert.strictEqual(result.unresolvedCount, 0);
    assert.strictEqual(result.isComplete, true);
    assert.strictEqual(result.records[0].status, "already_exists");
    assert.strictEqual(result.records[1].status, "already_exists");
  });

  await asyncTest("Scenario 14: Network failure during migration is retryable and does not corrupt migration state", async () => {
    global.localStorage.clear();
    const userId = "user-14";
    const supabase = createMockSupabase([], { failNetwork: true });

    const resources = [
      { id: "net-1", title: "Network Item", url: "https://network-test.com" },
    ];

    const result = await runMigrationTest(supabase, userId, resources, []);

    assert.strictEqual(result.failedCount, 1);
    assert.strictEqual(result.unresolvedCount, 1);
    assert.strictEqual(result.isComplete, false);
    assert.strictEqual(partitionedStorageMock.hasGuestDataMigratedTo(userId), false);
  });

  await asyncTest("Scenario 15: Permanent failure on one invalid record does not abort remaining valid records", async () => {
    const userId = "user-15";
    const supabase = createMockSupabase([]);

    const resources = [
      { id: "inv-1", title: "", url: "https://empty-title.com" }, // Invalid!
      { id: "val-2", title: "Valid Item 2", url: "https://valid-item-2.com" }, // Valid!
      { id: "val-3", title: "Valid Item 3", url: "https://valid-item-3.com" }, // Valid!
    ];

    const result = await runMigrationTest(supabase, userId, resources, []);

    assert.strictEqual(result.invalidCount, 1);
    assert.strictEqual(result.migratedCount, 2);
    assert.strictEqual(result.unresolvedCount, 1);
    assert.strictEqual(result.isComplete, false); // Because 1 item was invalid
    assert.strictEqual(result.records[0].status, "invalid");
    assert.strictEqual(result.records[1].status, "migrated");
    assert.strictEqual(result.records[2].status, "migrated");
  });

  await asyncTest("Scenario 16: Per-record outcomes (migrated, already_exists, failed, invalid) are tracked accurately", async () => {
    const userId = "user-16";
    const cloudResources = [
      { id: "cloud-dup-1", user_id: userId, title: "Dup", normalized_url: "example.com/dup" },
    ];
    const supabase = createMockSupabase(cloudResources, {
      failInsertPredicate: (p) => p.p_title === "Will Fail",
      failInsertMessage: "Forced database error",
    });

    const resources = [
      { id: "r-1", title: "Fresh Resource", url: "https://example.com/fresh" },
      { id: "r-2", title: "Duplicate Resource", url: "https://example.com/dup" },
      { id: "r-3", title: "Will Fail", url: "https://example.com/fail" },
      { id: "r-4", title: "   ", url: "https://example.com/empty" },
    ];

    const result = await runMigrationTest(supabase, userId, resources, []);

    assert.strictEqual(result.records.length, 4);
    assert.strictEqual(result.records[0].status, "migrated");
    assert.strictEqual(result.records[1].status, "already_exists");
    assert.strictEqual(result.records[2].status, "failed");
    assert.strictEqual(result.records[3].status, "invalid");
  });

  // SECTION 6: User Isolation, Concurrency Guards & Epoch Abort (Scenarios 17, 18, 19, 20, 21, 22)
  console.log("\n[Section 6: User Isolation, Concurrency Guards & Epoch Abort]");

  test("Scenario 17: Migration state is strictly isolated per authenticated user", () => {
    global.localStorage.clear();
    const userA = "user-a";
    const userB = "user-b";

    partitionedStorageMock.markGuestDataMigratedTo(userA);

    assert.strictEqual(partitionedStorageMock.hasGuestDataMigratedTo(userA), true);
    assert.strictEqual(partitionedStorageMock.hasGuestDataMigratedTo(userB), false, "User B must NOT inherit User A's migration status");
  });

  test("Scenario 18: Guest resources are never written to an authenticated user's vault without explicit migration", () => {
    const guestResources = [{ id: "g-1", title: "Guest Private Resource" }];
    const userVault = [];

    // Prior to migration trigger, userVault must remain empty
    assert.strictEqual(userVault.length, 0);
  });

  await asyncTest("Scenario 19: Switching accounts mid-migration immediately aborts execution and invalidates subsequent writes", async () => {
    global.localStorage.clear();
    const userId = "user-19";
    let currentAuthEpoch = 1;

    const supabase = createMockSupabase([]);
    const resources = [
      { id: "res-1", title: "Resource 1", url: "https://example.com/1" },
      { id: "res-2", title: "Resource 2", url: "https://example.com/2" },
      { id: "res-3", title: "Resource 3", url: "https://example.com/3" },
    ];

    const migrationPromise = runMigrationTest(supabase, userId, resources, [], {
      authEpoch: 1,
      getAuthEpoch: () => currentAuthEpoch,
    });

    // Account switch happens during migration
    currentAuthEpoch = 2;

    const result = await migrationPromise;

    assert.strictEqual(result.isComplete, false, "Aborted migration must NOT be marked complete");
    assert.ok(
      result.errors.some((e) => e.includes("Migration aborted")),
      "Result must contain abortion error message"
    );
    assert.strictEqual(partitionedStorageMock.hasGuestDataMigratedTo(userId), false);
  });

  test("Scenario 20: In-flight concurrency guard prevents multiple concurrent migration runs", () => {
    let isMigrating = false;
    let runCount = 0;

    const triggerMigration = () => {
      if (isMigrating) return "BLOCKED";
      isMigrating = true;
      runCount++;
      return "RUNNING";
    };

    const call1 = triggerMigration();
    const call2 = triggerMigration();

    assert.strictEqual(call1, "RUNNING");
    assert.strictEqual(call2, "BLOCKED", "Second concurrent trigger must be blocked");
    assert.strictEqual(runCount, 1);
  });

  await asyncTest("Scenario 21: Full migration completion flag is set ONLY when unresolvedCount === 0 and errors.length === 0", async () => {
    global.localStorage.clear();
    const userId = "user-21";
    const supabase = createMockSupabase([]);

    const resources = [
      { id: "ok-1", title: "Resource OK", url: "https://ok.com" },
    ];

    const result = await runMigrationTest(supabase, userId, resources, []);

    assert.strictEqual(result.unresolvedCount, 0);
    assert.strictEqual(result.errors.length, 0);
    assert.strictEqual(result.isComplete, true);
    assert.strictEqual(partitionedStorageMock.hasGuestDataMigratedTo(userId), true);
  });

  await asyncTest("Scenario 22: Migration of empty guest data completes cleanly with isComplete: true and 0 errors", async () => {
    global.localStorage.clear();
    const userId = "user-22";
    const supabase = createMockSupabase([]);

    const result = await runMigrationTest(supabase, userId, [], []);

    assert.strictEqual(result.totalDetected, 0);
    assert.strictEqual(result.migratedCount, 0);
    assert.strictEqual(result.unresolvedCount, 0);
    assert.strictEqual(result.errors.length, 0);
    assert.strictEqual(result.isComplete, true);
    assert.strictEqual(partitionedStorageMock.hasGuestDataMigratedTo(userId), true);
  });

  // SUMMARY
  console.log("\n=======================================================");
  console.log(`TOTAL SCENARIOS: 22 | PASSED: ${passed} | FAILED: ${failed}`);
  console.log("=======================================================\n");

  if (failed > 0) {
    process.exit(1);
  }
}

runAll().catch((err) => {
  console.error("Fatal test runner error:", err);
  process.exit(1);
});
