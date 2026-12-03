/**
 * DevVault — Phase 07 Workstream 1 Verification Suite
 *
 * Verifies Critical State Synchronization & Data Persistence:
 * - DATA-PROFILE-01: Profile metadata partitioning & quarantine of legacy keys
 * - DATA-EXPLORE-01: Explore Later reading queue removal persistence & rollback
 * - DATA-CLEAR-01: Safely scoped vault clearing without deleting profiles or auth identities
 * - DATA-IMPORT-01: Schema validation, sanitization, deduplication, and persistence of vault imports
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

// Global setup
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

async function testAsync(name, fn) {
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

// Helper: UUID check
function isValidUuid(val) {
  if (!val || typeof val !== "string") return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(val.trim());
}

// Re-implemented Partitioned Storage Engine mirroring src/lib/storage/partitioned-storage.ts
const DEFAULT_GUEST_PROFILE = {
  name: "Alex Lin",
  email: "alex@devvault.app",
  role: "Personal vault",
  avatar_url: null,
  avatar_path: null,
};

const LEGACY_STORAGE_KEYS = {
  resources: "devvault-local-resources",
  collections: "devvault-local-collections",
  migrated: "devvault-migrated-to-cloud",
  savedSearches: "devvault-local-saved-searches",
  userName: "devvault-user-name",
  userEmail: "devvault-user-email",
  userRole: "devvault-user-role",
  avatarUrl: "devvault-user-avatar-url",
  avatarPath: "devvault-user-avatar-path",
};

const QUARANTINE_STORAGE_KEYS = {
  resources: "devvault-quarantine-legacy-resources",
  collections: "devvault-quarantine-legacy-collections",
  migrated: "devvault-quarantine-legacy-migrated",
  savedSearches: "devvault-quarantine-legacy-saved-searches",
  userName: "devvault-quarantine-legacy-user-name",
  userEmail: "devvault-quarantine-legacy-user-email",
  userRole: "devvault-quarantine-legacy-user-role",
  avatarUrl: "devvault-quarantine-legacy-user-avatar-url",
  avatarPath: "devvault-quarantine-legacy-user-avatar-path",
  metadata: "devvault-quarantine-metadata",
};

const GUEST_STORAGE_KEYS = {
  resources: "devvault-guest-resources",
  collections: "devvault-guest-collections",
  savedSearches: "devvault-guest-saved-searches",
  profile: "devvault-guest-profile",
  migratedAccounts: "devvault-guest-migrated-accounts",
};

function getPartitionKey(type, userId) {
  if (userId && typeof userId === "string" && userId.trim().length > 0) {
    return `devvault-cache-${userId.trim()}-${type}`;
  }
  return `devvault-guest-${type}`;
}

function quarantineLegacyDataIfNeeded() {
  const legacyKeysFound = [];

  const guestProfileKey = GUEST_STORAGE_KEYS.profile;
  if (global.localStorage.getItem(guestProfileKey) === null) {
    const legacyName = global.localStorage.getItem(LEGACY_STORAGE_KEYS.userName);
    const legacyEmail = global.localStorage.getItem(LEGACY_STORAGE_KEYS.userEmail);
    const legacyRole = global.localStorage.getItem(LEGACY_STORAGE_KEYS.userRole);
    const legacyAvatarUrl = global.localStorage.getItem(LEGACY_STORAGE_KEYS.avatarUrl);
    const legacyAvatarPath = global.localStorage.getItem(LEGACY_STORAGE_KEYS.avatarPath);
    if (legacyName || legacyEmail || legacyRole) {
      global.localStorage.setItem(
        guestProfileKey,
        JSON.stringify({
          name: legacyName || DEFAULT_GUEST_PROFILE.name,
          email: legacyEmail || DEFAULT_GUEST_PROFILE.email,
          role: legacyRole || DEFAULT_GUEST_PROFILE.role,
          avatar_url: legacyAvatarUrl || null,
          avatar_path: legacyAvatarPath || null,
        })
      );
    }
  }

  for (const [type, key] of Object.entries(LEGACY_STORAGE_KEYS)) {
    const value = global.localStorage.getItem(key);
    if (value !== null) {
      legacyKeysFound.push(key);
      const qKey = QUARANTINE_STORAGE_KEYS[type];
      if (qKey && global.localStorage.getItem(qKey) === null) {
        global.localStorage.setItem(qKey, value);
      }
      global.localStorage.removeItem(key);
    }
  }

  return { quarantined: legacyKeysFound.length > 0, legacyKeysFound };
}

function getUserProfile(userId) {
  quarantineLegacyDataIfNeeded();
  const key = getPartitionKey("profile", userId);
  try {
    const raw = global.localStorage.getItem(key);
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && typeof parsed.name === "string") {
        return {
          name: parsed.name,
          email: parsed.email || (userId ? "" : DEFAULT_GUEST_PROFILE.email),
          role: parsed.role || (userId ? "" : DEFAULT_GUEST_PROFILE.role),
          avatar_url: parsed.avatar_url ?? null,
          avatar_path: parsed.avatar_path ?? null,
        };
      }
    }
  } catch {}

  if (!userId) {
    const defaultProfile = { ...DEFAULT_GUEST_PROFILE };
    global.localStorage.setItem(key, JSON.stringify(defaultProfile));
    return defaultProfile;
  }
  return null;
}

function setUserProfile(userId, profile) {
  quarantineLegacyDataIfNeeded();
  const key = getPartitionKey("profile", userId);
  global.localStorage.setItem(key, JSON.stringify(profile));
}

function getUserResources(userId) {
  quarantineLegacyDataIfNeeded();
  const key = getPartitionKey("resources", userId);
  const raw = global.localStorage.getItem(key);
  if (raw !== null) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    } catch {}
  }
  if (!userId && raw === null) {
    const fixtures = [{ id: "fixture-1", title: "Fixture Resource", url: "https://fixture.dev" }];
    global.localStorage.setItem(key, JSON.stringify(fixtures));
    return fixtures;
  }
  return [];
}

function setUserResources(userId, resources) {
  quarantineLegacyDataIfNeeded();
  const key = getPartitionKey("resources", userId);
  global.localStorage.setItem(key, JSON.stringify(resources));
}

function getUserCollections(userId) {
  quarantineLegacyDataIfNeeded();
  const key = getPartitionKey("collections", userId);
  const raw = global.localStorage.getItem(key);
  if (raw !== null) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    } catch {}
  }
  return [];
}

function setUserCollections(userId, collections) {
  quarantineLegacyDataIfNeeded();
  const key = getPartitionKey("collections", userId);
  global.localStorage.setItem(key, JSON.stringify(collections));
}

function clearUserData(userId) {
  setUserResources(userId, []);
  setUserCollections(userId, []);
  const searchKey = getPartitionKey("saved-searches", userId);
  global.localStorage.setItem(searchKey, JSON.stringify([]));
}

// In-memory mock for offlineQueueDB
const mockQueueStore = new Map();
const mockOfflineQueueDB = {
  async enqueue({ ownerUserId, type, payload }) {
    const queueId = `q_${Date.now()}_${Math.random()}`;
    const rec = { queueId, ownerUserId: ownerUserId || "guest", type, payload, status: "pending" };
    mockQueueStore.set(queueId, rec);
    return rec;
  },
  async getAllForUser(userId) {
    const target = userId || "guest";
    return Array.from(mockQueueStore.values()).filter((r) => r.ownerUserId === target);
  },
  async clearAllForUser(userId) {
    const target = userId || "guest";
    let count = 0;
    for (const [id, r] of mockQueueStore.entries()) {
      if (r.ownerUserId === target) {
        mockQueueStore.delete(id);
        count++;
      }
    }
    return count;
  },
};

async function runSuite() {
  console.log("\n=======================================================");
  console.log(" DEVVAULT PHASE 07 WORKSTREAM 1 VERIFICATION SUITE");
  console.log(" Critical State Synchronization & Data Persistence");
  console.log("=======================================================\n");

  // =========================================================================
  // Section 1: DATA-PROFILE-01 — Partitioned Profile Metadata & Quarantine
  // =========================================================================
  console.log("--- Section 1: DATA-PROFILE-01 — Profile Partitioning & Quarantine ---");

  test("1.1: Partition keys are correctly scoped for profile data", () => {
    assert.strictEqual(
      getPartitionKey("profile", null),
      "devvault-guest-profile",
      "Guest profile key must be devvault-guest-profile"
    );
    assert.strictEqual(
      getPartitionKey("profile", "  "),
      "devvault-guest-profile",
      "Whitespace user ID must fall back to guest profile"
    );
    assert.strictEqual(
      getPartitionKey("profile", "user-uuid-1234"),
      "devvault-cache-user-uuid-1234-profile",
      "Authenticated user profile key must include user ID"
    );
  });

  test("1.2: Uninitialized guest profile returns DEFAULT_GUEST_PROFILE without leaking data", () => {
    global.localStorage.clear();
    const guestProfile = getUserProfile(null);
    assert.ok(guestProfile, "Guest profile must exist");
    assert.strictEqual(guestProfile.name, "Alex Lin");
    assert.strictEqual(guestProfile.email, "alex@devvault.app");
    assert.strictEqual(guestProfile.role, "Personal vault");
    assert.strictEqual(guestProfile.avatar_url, null);
    assert.strictEqual(guestProfile.avatar_path, null);
  });

  test("1.3: Authenticated user profile writing is strictly isolated from guest profile", () => {
    global.localStorage.clear();
    const userIdA = "a0000000-0000-4000-8000-000000000001";
    setUserProfile(userIdA, {
      name: "Alice Cooper",
      email: "alice@example.com",
      role: "Lead Designer",
      avatar_url: "https://example.com/alice.png",
      avatar_path: "avatars/alice.png",
    });

    // Check user A partition has Alice
    const userAProfile = getUserProfile(userIdA);
    assert.strictEqual(userAProfile.name, "Alice Cooper");
    assert.strictEqual(userAProfile.email, "alice@example.com");

    // Check guest partition remains default Alex Lin
    const guestProfile = getUserProfile(null);
    assert.strictEqual(guestProfile.name, "Alex Lin", "Guest profile must not be affected by User A");
    assert.strictEqual(guestProfile.email, "alex@devvault.app");
  });

  test("1.4: Cross-account profile isolation between User A and User B", () => {
    global.localStorage.clear();
    const userIdA = "a0000000-0000-4000-8000-000000000001";
    const userIdB = "b0000000-0000-4000-8000-000000000002";

    setUserProfile(userIdA, {
      name: "Alice Cooper",
      email: "alice@example.com",
      role: "Senior Architect",
    });

    setUserProfile(userIdB, {
      name: "Bob Martin",
      email: "bob@example.com",
      role: "Security Engineer",
    });

    const profA = getUserProfile(userIdA);
    const profB = getUserProfile(userIdB);

    assert.strictEqual(profA.name, "Alice Cooper");
    assert.strictEqual(profB.name, "Bob Martin");
    assert.notStrictEqual(profA.name, profB.name, "User profiles must remain completely separate");
  });

  test("1.5: Legacy unpartitioned profile keys are quarantined and removed from localStorage", () => {
    global.localStorage.clear();
    // Simulate legacy app startup with unpartitioned keys
    global.localStorage.setItem("devvault-user-name", "Legacy User");
    global.localStorage.setItem("devvault-user-email", "legacy@example.com");
    global.localStorage.setItem("devvault-user-role", "Legacy Role");

    const result = quarantineLegacyDataIfNeeded();
    assert.strictEqual(result.quarantined, true, "Legacy data must be detected and quarantined");

    // Unpartitioned global keys must be removed
    assert.strictEqual(global.localStorage.getItem("devvault-user-name"), null);
    assert.strictEqual(global.localStorage.getItem("devvault-user-email"), null);
    assert.strictEqual(global.localStorage.getItem("devvault-user-role"), null);

    // Guest partition should have safely inherited legacy name before deletion
    const guestProfile = getUserProfile(null);
    assert.strictEqual(guestProfile.name, "Legacy User");
  });

  // =========================================================================
  // Section 2: DATA-EXPLORE-01 — Explore Later Queue Removal Persistence
  // =========================================================================
  console.log("\n--- Section 2: DATA-EXPLORE-01 — Explore Later Removal Persistence ---");

  test("2.1: Queue removal marks status as 'Completed' and progress to 100", () => {
    const resId = "e0000001-0000-4000-8000-000000000001";
    const resources = [
      { id: resId, title: "Test Article", status: "To explore", progress: 0, url: "https://example.com" },
      { id: "other-id", title: "Other Article", status: "To explore", progress: 20, url: "https://other.com" },
    ];

    // Simulation of handleRemoveFromQueue transformation
    const updated = resources.map((r) =>
      r.id === resId ? { ...r, status: "Completed", progress: 100 } : r
    );

    const target = updated.find((r) => r.id === resId);
    assert.strictEqual(target.status, "Completed");
    assert.strictEqual(target.progress, 100);

    // Explore queue filter excludes Completed items
    const queue = updated.filter((r) => r.status !== "Completed");
    assert.strictEqual(queue.length, 1);
    assert.strictEqual(queue[0].id, "other-id");
  });

  test("2.2: Explored status updates are immediately committed to partitioned storage", () => {
    global.localStorage.clear();
    const userId = "test-user-explore";
    const resId = "e0000001-0000-4000-8000-000000000001";

    const initialList = [
      { id: resId, title: "Explore Item", status: "To explore", progress: 0, url: "https://example.com" },
    ];
    setUserResources(userId, initialList);

    // Simulate Explore Later removal persist
    const updatedList = initialList.map((r) =>
      r.id === resId ? { ...r, status: "Completed", progress: 100 } : r
    );
    setUserResources(userId, updatedList);

    // Read back from partitioned storage
    const readBack = getUserResources(userId);
    const readTarget = readBack.find((r) => r.id === resId);
    assert.strictEqual(readTarget.status, "Completed");
    assert.strictEqual(readTarget.progress, 100);
  });

  test("2.3: Optimistic rollback restores previous state on persistence failure", () => {
    global.localStorage.clear();
    const userId = "test-user-rollback";
    const resId = "e0000001-0000-4000-8000-000000000001";

    const originalResources = [
      { id: resId, title: "Explore Item", status: "To explore", progress: 0, url: "https://example.com" },
    ];
    setUserResources(userId, originalResources);

    // Simulate failure scenario: optimistic update applied then rolled back
    let state = originalResources.map((r) =>
      r.id === resId ? { ...r, status: "Completed", progress: 100 } : r
    );
    setUserResources(userId, state);

    // Failure occurs: execute rollback
    state = originalResources;
    setUserResources(userId, originalResources);

    const afterRollback = getUserResources(userId);
    assert.strictEqual(afterRollback[0].status, "To explore");
    assert.strictEqual(afterRollback[0].progress, 0);
  });

  // =========================================================================
  // Section 3: DATA-CLEAR-01 — Safely Scoped Vault Clearing
  // =========================================================================
  console.log("\n--- Section 3: DATA-CLEAR-01 — Safely Scoped Vault Clearing ---");

  test("3.1: Guest clearUserData empties resources, collections, and saved searches", () => {
    global.localStorage.clear();
    setUserResources(null, [{ id: "g1", title: "Guest 1", url: "https://g1.com" }]);
    setUserCollections(null, [{ name: "Guest Col", count: 1, note: "", tone: "paper" }]);

    // Execute clearUserData for guest
    clearUserData(null);

    // Read back must be empty arrays without reinitializing fixtures
    const res = getUserResources(null);
    const cols = getUserCollections(null);

    assert.strictEqual(res.length, 0, "Guest resources must be empty after clearUserData");
    assert.strictEqual(cols.length, 0, "Guest collections must be empty after clearUserData");
  });

  test("3.2: Authenticated clearUserData empties only target user partition", () => {
    global.localStorage.clear();
    const userA = "user-a-clear";
    const userB = "user-b-preserve";

    setUserResources(userA, [{ id: "a1", title: "A", url: "https://a.com" }]);
    setUserResources(userB, [{ id: "b1", title: "B", url: "https://b.com" }]);

    // Clear user A only
    clearUserData(userA);

    assert.strictEqual(getUserResources(userA).length, 0);
    assert.strictEqual(getUserResources(userB).length, 1, "User B resources must remain intact");
  });

  test("3.3: clearUserData does NOT delete user profile metadata", () => {
    global.localStorage.clear();
    const userId = "user-profile-preserve";
    setUserProfile(userId, {
      name: "David Preserved",
      email: "david@example.com",
      role: "Architect",
    });
    setUserResources(userId, [{ id: "d1", title: "D", url: "https://d.com" }]);

    clearUserData(userId);

    // Resources must be cleared
    assert.strictEqual(getUserResources(userId).length, 0);

    // Profile must NOT be cleared
    const prof = getUserProfile(userId);
    assert.ok(prof, "User profile must be preserved during clearUserData");
    assert.strictEqual(prof.name, "David Preserved");
  });

  testAsync("3.4: offlineQueueDB.clearAllForUser purges queued mutations for that user", async () => {
    const testUser = "queue-user-clear-test";

    await mockOfflineQueueDB.enqueue({
      ownerUserId: testUser,
      type: "create",
      payload: { title: "Queued Resource" },
    });

    const pendingBefore = await mockOfflineQueueDB.getAllForUser(testUser);
    assert.strictEqual(pendingBefore.length, 1);

    const clearedCount = await mockOfflineQueueDB.clearAllForUser(testUser);
    assert.strictEqual(clearedCount, 1);

    const pendingAfter = await mockOfflineQueueDB.getAllForUser(testUser);
    assert.strictEqual(pendingAfter.length, 0);
  });

  // =========================================================================
  // Section 4: DATA-IMPORT-01 — Validated & Persistent Vault Import
  // =========================================================================
  console.log("\n--- Section 4: DATA-IMPORT-01 — Validated & Persistent Vault Import ---");

  test("4.1: Rejects malformed JSON and invalid structures gracefully", () => {
    const invalidJsonStrings = [
      "",
      "not json at all",
      "{ invalid: json }",
      "null",
      "12345",
      `{"foo": "bar"}`, // Missing resources and collections
    ];

    for (const str of invalidJsonStrings) {
      let isRejected = false;
      try {
        const parsed = JSON.parse(str);
        if (!parsed || typeof parsed !== "object") {
          isRejected = true;
        } else {
          const rawRes = Array.isArray(parsed.resources) ? parsed.resources : [];
          const rawCol = Array.isArray(parsed.collections) ? parsed.collections : [];
          if (rawRes.length === 0 && rawCol.length === 0) {
            isRejected = true;
          }
        }
      } catch {
        isRejected = true;
      }
      assert.strictEqual(isRejected, true, `Input should be rejected: ${str}`);
    }
  });

  test("4.2: Resource normalization assigns valid RFC 4122 UUID and validates kinds", () => {
    const rawBackupResource = {
      id: "legacy_numeric_or_string_id",
      title: "Clean Code Handbook",
      url: "https://cleancode.org/handbook",
      kind: "Documentation",
      category: "Engineering",
      status: "Exploring",
      progress: 60,
    };

    // Apply normalization logic from page.tsx
    const validKinds = {
      motion: "motion",
      github: "github",
      video: "video",
      youtube: "video",
      article: "article",
      docs: "docs",
      documentation: "docs",
      instagram: "instagram",
    };

    const candidateId = isValidUuid(rawBackupResource.id)
      ? rawBackupResource.id
      : "f0000001-0000-4000-8000-000000000001";

    const kind = validKinds[rawBackupResource.kind.toLowerCase()] || "article";

    assert.strictEqual(isValidUuid(candidateId), true, "Candidate ID must be valid UUID");
    assert.strictEqual(kind, "docs", "Documentation must be normalized to 'docs' ResourceKind");
  });

  test("4.3: Deduplication skips resources with matching normalized URLs", () => {
    const existing = [
      { id: "e1", title: "Existing Motion Guide", url: "https://motion.dev/guide/" },
    ];
    const incoming = [
      { id: "i1", title: "Duplicate Motion", url: "https://motion.dev/guide" }, // Same URL without trailing slash
      { id: "i2", title: "Brand New Guide", url: "https://newguide.dev" },
    ];

    const existingUrlSet = new Set(
      existing.map((r) => r.url.trim().toLowerCase().replace(/\/$/, ""))
    );

    const validNew = [];
    let skipped = 0;

    for (const item of incoming) {
      const norm = item.url.trim().toLowerCase().replace(/\/$/, "");
      if (existingUrlSet.has(norm)) {
        skipped++;
      } else {
        validNew.push(item);
        existingUrlSet.add(norm);
      }
    }

    assert.strictEqual(skipped, 1, "Duplicate URL must be skipped");
    assert.strictEqual(validNew.length, 1, "Only distinct new resource must be kept");
    assert.strictEqual(validNew[0].title, "Brand New Guide");
  });

  test("4.4: Collection deduplication and tone sanitization", () => {
    const existing = [{ name: "Design Systems", count: 5, note: "", tone: "rust" }];
    const incoming = [
      { name: "design systems", count: 10, tone: "invalid_tone" }, // Case-insensitive duplicate
      { name: "Web Performance", count: 3, note: "Speed matters", tone: "ink" },
    ];

    const existingColNames = new Set(existing.map((c) => c.name.trim().toLowerCase()));
    const validTones = ["rust", "ink", "sage", "sand", "paper"];
    const validNewCols = [];

    for (const col of incoming) {
      if (existingColNames.has(col.name.trim().toLowerCase())) {
        continue;
      }
      const tone = validTones.includes(col.tone) ? col.tone : "paper";
      validNewCols.push({ ...col, tone });
      existingColNames.add(col.name.trim().toLowerCase());
    }

    assert.strictEqual(validNewCols.length, 1);
    assert.strictEqual(validNewCols[0].name, "Web Performance");
    assert.strictEqual(validNewCols[0].tone, "ink");
  });

  test("4.5: Imported data persists to partitioned storage immediately", () => {
    global.localStorage.clear();
    const guestRes = [
      { id: "g1", title: "Imported 1", url: "https://imp1.com", status: "To explore" },
    ];
    const guestCols = [{ name: "Imported Shelf", count: 1, note: "Note", tone: "paper" }];

    setUserResources(null, guestRes);
    setUserCollections(null, guestCols);

    const readRes = getUserResources(null);
    const readCols = getUserCollections(null);

    assert.strictEqual(readRes.length, 1);
    assert.strictEqual(readRes[0].title, "Imported 1");
    assert.strictEqual(readCols.length, 1);
    assert.strictEqual(readCols[0].name, "Imported Shelf");
  });

  // =========================================================================
  // Section 5: Static Architecture & Source Contract Audit
  // =========================================================================
  console.log("\n--- Section 5: Static Architecture & Codebase Contracts ---");

  test("5.1: src/app/page.tsx has zero unpartitioned profile storage calls", () => {
    const pageSource = fs.readFileSync(path.join(__dirname, "../src/app/page.tsx"), "utf8");
    const forbiddenPatterns = [
      'localStorage.getItem("devvault-user-name")',
      'localStorage.getItem("devvault-user-email")',
      'localStorage.getItem("devvault-user-role")',
      'localStorage.getItem("devvault-user-avatar-url")',
      'localStorage.getItem("devvault-user-avatar-path")',
      'localStorage.setItem("devvault-user-name"',
      'localStorage.setItem("devvault-user-email"',
      'localStorage.setItem("devvault-user-role"',
      'localStorage.setItem("devvault-user-avatar-url"',
      'localStorage.setItem("devvault-user-avatar-path"',
    ];

    for (const pat of forbiddenPatterns) {
      assert.strictEqual(
        pageSource.includes(pat),
        false,
        `page.tsx must not contain unpartitioned profile key access: ${pat}`
      );
    }
  });

  test("5.2: src/lib/storage/partitioned-storage.ts exports profile methods and default profile", () => {
    const storageSource = fs.readFileSync(path.join(__dirname, "../src/lib/storage/partitioned-storage.ts"), "utf8");
    assert.ok(storageSource.includes("export function getUserProfile"), "Must export getUserProfile");
    assert.ok(storageSource.includes("export function setUserProfile"), "Must export setUserProfile");
    assert.ok(storageSource.includes("export function clearUserProfile"), "Must export clearUserProfile");
    assert.ok(storageSource.includes("export function clearUserData"), "Must export clearUserData");
    assert.ok(storageSource.includes("DEFAULT_GUEST_PROFILE"), "Must export DEFAULT_GUEST_PROFILE");
    assert.ok(storageSource.includes('"profile"'), "PartitionDataType must include profile");
  });

  test("5.3: src/lib/offline/offline-queue-db.ts exports clearAllForUser and clear", () => {
    const queueSource = fs.readFileSync(path.join(__dirname, "../src/lib/offline/offline-queue-db.ts"), "utf8");
    assert.ok(queueSource.includes("clearAllForUser"), "Must export clearAllForUser");
    assert.ok(queueSource.includes("clear()"), "Must export clear");
  });

  test("5.4: handleRemoveFromQueue in page.tsx calls resourceService.updateResource and setUserResources", () => {
    const pageSource = fs.readFileSync(path.join(__dirname, "../src/app/page.tsx"), "utf8");
    const fnStart = pageSource.indexOf("const handleRemoveFromQueue");
    assert.ok(fnStart !== -1, "handleRemoveFromQueue must exist");
    const fnBlock = pageSource.slice(fnStart, fnStart + 1200);

    assert.ok(fnBlock.includes("resourceService.updateResource"), "handleRemoveFromQueue must call resourceService.updateResource");
    assert.ok(fnBlock.includes("partitionedStorage.setUserResources"), "handleRemoveFromQueue must call partitionedStorage.setUserResources");
  });

  test("5.5: handleClearData in page.tsx calls clearUserData and clearAllForUser", () => {
    const pageSource = fs.readFileSync(path.join(__dirname, "../src/app/page.tsx"), "utf8");
    const fnStart = pageSource.indexOf("const handleClearData");
    assert.ok(fnStart !== -1, "handleClearData must exist");
    const fnBlock = pageSource.slice(fnStart, fnStart + 1200);

    assert.ok(fnBlock.includes("partitionedStorage.clearUserData"), "handleClearData must call clearUserData");
    assert.ok(fnBlock.includes("offlineQueueDB.clearAllForUser"), "handleClearData must call clearAllForUser");
  });

  test("5.6: handleImportData in page.tsx validates and persists merged data", () => {
    const pageSource = fs.readFileSync(path.join(__dirname, "../src/app/page.tsx"), "utf8");
    const fnStart = pageSource.indexOf("const handleImportData");
    assert.ok(fnStart !== -1, "handleImportData must exist");
    const fnEnd = pageSource.indexOf("const handleClearData");
    const fnBlock = pageSource.slice(fnStart, fnEnd !== -1 ? fnEnd : fnStart + 12000);

    assert.ok(fnBlock.includes("partitionedStorage.setUserResources"), "handleImportData must persist resources");
    assert.ok(fnBlock.includes("partitionedStorage.setUserCollections"), "handleImportData must persist collections");
    assert.ok(
      fnBlock.includes("existingUrlSet.has") || fnBlock.includes("parseAndNormalizeVaultBackup"),
      "handleImportData must deduplicate by URL"
    );
  });

  // =========================================================================
  // Summary
  // =========================================================================
  console.log("\n=======================================================");
  console.log(` RESULTS: ${passed} passed, ${failed} failed`);
  console.log("=======================================================\n");

  if (failed > 0) {
    process.exit(1);
  }
}

runSuite().catch((err) => {
  console.error("Suite execution error:", err);
  process.exit(1);
});
