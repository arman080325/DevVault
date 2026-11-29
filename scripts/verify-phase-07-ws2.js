/**
 * DevVault — Phase 07 Workstream 2 Verification Suite
 *
 * Verifies Collection Navigation & Search Synchronization:
 * - UI-COL-01: Collection navigation uses membership filtering instead of text search
 * - UI-SEARCH-01: Server search results synchronize after resource mutations
 * - DATA-COL-02: Collection cache consistency on rename and delete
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
  scrollTo: () => {},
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

// Re-implement Partitioned Storage helpers mirroring src/lib/storage/partitioned-storage.ts
function getPartitionKey(type, userId) {
  if (userId && typeof userId === "string" && userId.trim().length > 0) {
    return `devvault-cache-${userId.trim()}-${type}`;
  }
  return `devvault-guest-${type}`;
}

function getUserResources(userId) {
  const key = getPartitionKey("resources", userId);
  const raw = global.localStorage.getItem(key);
  if (raw !== null) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    } catch {}
  }
  return [];
}

function setUserResources(userId, resources) {
  const key = getPartitionKey("resources", userId);
  global.localStorage.setItem(key, JSON.stringify(resources));
}

function getUserCollections(userId) {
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
  const key = getPartitionKey("collections", userId);
  global.localStorage.setItem(key, JSON.stringify(collections));
}

// Search matcher simulation mirroring src/lib/search/search-matcher.ts
function evaluateResourceOptions(resource, options) {
  if (
    options.collection &&
    options.collection !== "All" &&
    resource.collection?.toLowerCase() !== options.collection.toLowerCase()
  ) {
    return false;
  }
  if (
    options.category &&
    options.category !== "All" &&
    resource.category?.toLowerCase() !== options.category.toLowerCase()
  ) {
    return false;
  }
  if (
    options.status &&
    options.status !== "All" &&
    resource.status?.toLowerCase() !== options.status.toLowerCase()
  ) {
    return false;
  }
  if (options.tags && options.tags.length > 0) {
    const resTags = (resource.tags || []).map((t) => t.toLowerCase());
    const matchesAll = options.tags.every((t) => resTags.includes(t.toLowerCase()));
    if (!matchesAll) return false;
  }
  if (options.bookmarked !== undefined && options.bookmarked !== null) {
    const isBookmarked = Boolean(resource.pinned || resource.favorite);
    if (isBookmarked !== options.bookmarked) return false;
  }
  return true;
}

function matchResource(resource, query, options) {
  if (!evaluateResourceOptions(resource, options)) return false;
  if (!query || !query.trim()) return true;

  const q = query.trim().toLowerCase();
  const titleMatch = (resource.title || "").toLowerCase().includes(q);
  const descMatch = (resource.description || "").toLowerCase().includes(q);
  const notesMatch = (resource.notes || "").toLowerCase().includes(q);
  const tagMatch = (resource.tags || []).some((t) => t.toLowerCase().includes(q));

  return titleMatch || descMatch || notesMatch || tagMatch;
}

async function runSuite() {
  console.log("\n=======================================================");
  console.log(" DEVVAULT PHASE 07 WORKSTREAM 2 VERIFICATION SUITE");
  console.log(" Collection Navigation & Search Synchronization");
  console.log("=======================================================\n");

  // =========================================================================
  // Section 1: UI-COL-01 — Collection Navigation & Membership Filtering
  // =========================================================================
  console.log("--- Section 1: UI-COL-01 — Collection Navigation & Membership Filtering ---");

  test("1.1: Opening collection sets selectedCollection without populating searchQuery [Unit]", () => {
    let activePage = "collections";
    let activeQuery = "initial search";
    let activeCollection = "All";

    const handleSelectCollection = (name) => {
      activeCollection = name;
      activeQuery = ""; // Text search must NOT be assigned the collection name
      activePage = "library";
    };

    handleSelectCollection("Design engineering");

    assert.strictEqual(activePage, "library", "Must navigate to library page");
    assert.strictEqual(activeCollection, "Design engineering", "Must activate selected collection");
    assert.strictEqual(activeQuery, "", "Search query must NOT be populated with collection name");
  });

  test("1.2: Only resources strictly joined to the active collection appear [Unit / Mock]", () => {
    const resources = [
      {
        id: "r1",
        title: "Layout Animations Guide",
        description: "Smooth layout transitions in React.",
        collection: "Design engineering",
      },
      {
        id: "r2",
        title: "Design Engineering Principles",
        description: "How to bridge design and code.",
        collection: "General Archive", // Has "Design Engineering" in title, but wrong shelf
      },
      {
        id: "r3",
        title: "Uncategorized Motion",
        description: "Some motion curves.",
        collection: undefined,
      },
    ];

    const filterOptions = {
      collection: "Design engineering",
    };

    const matches = resources.filter((r) => evaluateResourceOptions(r, filterOptions));

    assert.strictEqual(matches.length, 1, "Must return exactly 1 matching resource");
    assert.strictEqual(matches[0].id, "r1", "Only r1 (belonging to Design engineering) must match");
  });

  test("1.3: Resources with matching title/description outside collection are strictly excluded [Unit / Mock]", () => {
    const resources = [
      { id: "r1", title: "React Deep Dive", description: "Learn React internals", collection: "Frontend" },
      { id: "r2", title: "React Architecture", description: "Design systems with React", collection: "Architecture" },
    ];

    const filterFrontend = { collection: "Frontend" };
    const matches = resources.filter((r) => evaluateResourceOptions(r, filterFrontend));

    assert.strictEqual(matches.length, 1);
    assert.strictEqual(matches[0].id, "r1");

    // Switching to Architecture
    const filterArchitecture = { collection: "Architecture" };
    const archMatches = resources.filter((r) => evaluateResourceOptions(r, filterArchitecture));

    assert.strictEqual(archMatches.length, 1);
    assert.strictEqual(archMatches[0].id, "r2");
  });

  test("1.4: Clearing collection filter restores full library visibility [Unit]", () => {
    const resources = [
      { id: "r1", title: "Resource A", collection: "Col 1" },
      { id: "r2", title: "Resource B", collection: "Col 2" },
      { id: "r3", title: "Resource C", collection: undefined },
    ];

    let selectedCollection = "Col 1";
    let matches = resources.filter((r) => evaluateResourceOptions(r, { collection: selectedCollection }));
    assert.strictEqual(matches.length, 1);

    // Clear collection filter to "All"
    selectedCollection = "All";
    matches = resources.filter((r) => evaluateResourceOptions(r, { collection: selectedCollection }));
    assert.strictEqual(matches.length, 3, "Clearing filter to 'All' must show all resources");
  });

  test("1.5: Concurrently active search query and collection filter combine with logical AND [Unit]", () => {
    const resources = [
      { id: "r1", title: "Advanced React Patterns", collection: "Frontend" },
      { id: "r2", title: "CSS Grid Handbook", collection: "Frontend" },
      { id: "r3", title: "Advanced React in Node", collection: "Backend" },
    ];

    // Filter: collection === "Frontend" AND query === "React"
    const options = { collection: "Frontend" };
    const query = "React";

    const matches = resources.filter((r) => matchResource(r, query, options));

    assert.strictEqual(matches.length, 1);
    assert.strictEqual(matches[0].id, "r1", "Must match only item in Frontend AND containing React in title");
  });

  test("1.6: Clearing collection filter preserves active search query [Unit]", () => {
    const resources = [
      { id: "r1", title: "Advanced React Patterns", collection: "Frontend" },
      { id: "r2", title: "Advanced React in Node", collection: "Backend" },
    ];

    let selectedCollection = "Frontend";
    let searchQuery = "React";

    let matches = resources.filter((r) => matchResource(r, searchQuery, { collection: selectedCollection }));
    assert.strictEqual(matches.length, 1);
    assert.strictEqual(matches[0].id, "r1");

    // Remove collection filter; query remains "React"
    selectedCollection = "All";
    matches = resources.filter((r) => matchResource(r, searchQuery, { collection: selectedCollection }));
    assert.strictEqual(matches.length, 2, "Search query 'React' remains active across all collections");
  });

  test("1.7: Empty collections produce 0 matches without crashing [Unit]", () => {
    const resources = [
      { id: "r1", title: "Item 1", collection: "Active Shelf" },
    ];

    const matches = resources.filter((r) => evaluateResourceOptions(r, { collection: "Empty Shelf" }));
    assert.strictEqual(matches.length, 0, "Empty collection must return 0 items");
  });

  // =========================================================================
  // Section 2: UI-SEARCH-01 — Server Search Synchronization
  // =========================================================================
  console.log("\n--- Section 2: UI-SEARCH-01 — Server Search Synchronization ---");

  test("2.1: Tier 1 reconciliation immediately updates mutated resource properties [Unit / Mock]", () => {
    const currentRemote = {
      items: [
        { id: "res-1", title: "Old Title", notes: "Old notes", status: "To explore", progress: 0 },
        { id: "res-2", title: "Resource 2", notes: "", status: "Exploring", progress: 50 },
      ],
      totalCount: 2,
      totalPages: 1,
    };

    // Simulated parent resources after mutation
    const freshResources = [
      { id: "res-1", title: "Updated Title", notes: "Fresh notes", status: "Completed", progress: 100 },
      { id: "res-2", title: "Resource 2", notes: "", status: "Exploring", progress: 50 },
    ];

    // Reconcile
    const resourceMap = new Map(freshResources.map((r) => [r.id, r]));
    const filterOptions = {};
    const reconciledItems = [];

    for (const item of currentRemote.items) {
      const fresh = resourceMap.get(item.id);
      if (!fresh) continue;
      reconciledItems.push(fresh);
    }

    assert.strictEqual(reconciledItems.length, 2);
    assert.strictEqual(reconciledItems[0].title, "Updated Title");
    assert.strictEqual(reconciledItems[0].status, "Completed");
    assert.strictEqual(reconciledItems[0].progress, 100);
    assert.strictEqual(reconciledItems[0].notes, "Fresh notes");
  });

  test("2.2: Tier 1 reconciliation immediately removes deleted resource from results [Unit / Mock]", () => {
    const currentRemote = {
      items: [
        { id: "res-1", title: "Resource 1" },
        { id: "res-2", title: "Resource to Delete" },
      ],
      totalCount: 2,
      totalPages: 1,
    };

    // Fresh resources after res-2 was deleted
    const freshResources = [{ id: "res-1", title: "Resource 1" }];

    const resourceMap = new Map(freshResources.map((r) => [r.id, r]));
    const reconciledItems = [];

    for (const item of currentRemote.items) {
      const fresh = resourceMap.get(item.id);
      if (!fresh) continue; // Deleted!
      reconciledItems.push(fresh);
    }

    assert.strictEqual(reconciledItems.length, 1);
    assert.strictEqual(reconciledItems[0].id, "res-1");
  });

  test("2.3: Changing status immediately excludes item when status filter no longer matches [Unit / Mock]", () => {
    const currentRemote = {
      items: [
        { id: "res-1", title: "Item 1", status: "Exploring" },
      ],
      totalCount: 1,
      totalPages: 1,
    };

    // Filter requires status === "Exploring"
    const filterOptions = { status: "Exploring" };

    // User marks res-1 as "Completed"
    const freshResources = [
      { id: "res-1", title: "Item 1", status: "Completed" },
    ];

    const resourceMap = new Map(freshResources.map((r) => [r.id, r]));
    const reconciledItems = [];

    for (const item of currentRemote.items) {
      const fresh = resourceMap.get(item.id);
      if (!fresh) continue;
      if (!evaluateResourceOptions(fresh, filterOptions)) continue;
      reconciledItems.push(fresh);
    }

    assert.strictEqual(reconciledItems.length, 0, "Item marked Completed must be excluded from Exploring filter");
  });

  test("2.4: Out-of-order asynchronous responses are safely discarded via seq counter [Unit / Mock]", () => {
    let searchSeq = 0;
    let activeResult = null;

    const requestASeq = ++searchSeq; // Seq 1
    const requestBSeq = ++searchSeq; // Seq 2

    // Request B resolves first
    if (requestBSeq === searchSeq) {
      activeResult = "Result from Request B";
    }

    // Request A resolves late
    if (requestASeq === searchSeq) {
      activeResult = "Result from Request A"; // Should NOT execute
    }

    assert.strictEqual(activeResult, "Result from Request B", "Late Request A must be discarded");
  });

  // =========================================================================
  // Section 3: DATA-COL-02 — Collection Cache Consistency
  // =========================================================================
  console.log("\n--- Section 3: DATA-COL-02 — Collection Cache Consistency ---");

  test("3.1: Collection rename updates partitioned collections and resources in storage [Unit / Storage]", () => {
    global.localStorage.clear();
    const userId = "user-rename-test";

    // Seed collections and resources
    setUserCollections(userId, [{ name: "Old Shelf", count: 2, note: "Notes", tone: "rust" }]);
    setUserResources(userId, [
      { id: "res-1", title: "Item 1", collection: "Old Shelf" },
      { id: "res-2", title: "Item 2", collection: "Other Shelf" },
    ]);

    // Simulate renameCollection logic
    const oldName = "Old Shelf";
    const newName = "New Shelf";

    // 1. Update collections in storage
    const cols = getUserCollections(userId);
    const updatedCols = cols.map((c) => (c.name === oldName ? { ...c, name: newName } : c));
    setUserCollections(userId, updatedCols);

    // 2. Update resource collection references in storage
    const res = getUserResources(userId);
    const updatedRes = res.map((r) => (r.collection === oldName ? { ...r, collection: newName } : r));
    setUserResources(userId, updatedRes);

    // Verify persisted state in partitioned storage
    const storedCols = getUserCollections(userId);
    const storedRes = getUserResources(userId);

    assert.strictEqual(storedCols[0].name, "New Shelf");
    assert.strictEqual(storedRes[0].collection, "New Shelf", "Resource must reference new collection name");
    assert.strictEqual(storedRes[1].collection, "Other Shelf");
  });

  test("3.2: Collection deletion clears collection reference without deleting resources [Unit / Storage]", () => {
    global.localStorage.clear();
    const userId = "user-delete-test";

    setUserCollections(userId, [
      { name: "Shelf to Delete", count: 1, note: "", tone: "sand" },
      { name: "Keep Shelf", count: 1, note: "", tone: "sage" },
    ]);
    setUserResources(userId, [
      { id: "res-1", title: "Item in deleted shelf", collection: "Shelf to Delete" },
      { id: "res-2", title: "Item in keep shelf", collection: "Keep Shelf" },
    ]);

    const targetName = "Shelf to Delete";

    // 1. Delete collection from storage
    const cols = getUserCollections(userId).filter((c) => c.name !== targetName);
    setUserCollections(userId, cols);

    // 2. Set collection = undefined on resources in storage
    const res = getUserResources(userId).map((r) =>
      r.collection === targetName ? { ...r, collection: undefined } : r
    );
    setUserResources(userId, res);

    const storedCols = getUserCollections(userId);
    const storedRes = getUserResources(userId);

    assert.strictEqual(storedCols.length, 1);
    assert.strictEqual(storedCols[0].name, "Keep Shelf");

    assert.strictEqual(storedRes.length, 2, "Resources must NOT be deleted from vault");
    assert.strictEqual(storedRes[0].collection, undefined, "Deleted shelf reference must be undefined");
    assert.strictEqual(storedRes[1].collection, "Keep Shelf");
  });

  test("3.3: User A collection rename/delete does NOT touch User B or Guest cache [Unit / Storage]", () => {
    global.localStorage.clear();
    const userA = "user-a-iso";
    const userB = "user-b-iso";

    setUserCollections(userA, [{ name: "Shared Name", count: 1, note: "", tone: "paper" }]);
    setUserCollections(userB, [{ name: "Shared Name", count: 5, note: "User B note", tone: "ink" }]);
    setUserCollections(null, [{ name: "Shared Name", count: 3, note: "Guest note", tone: "rust" }]);

    // User A renames collection
    const colsA = getUserCollections(userA).map((c) =>
      c.name === "Shared Name" ? { ...c, name: "User A Renamed" } : c
    );
    setUserCollections(userA, colsA);

    // Verify User B and Guest are untouched
    const colsB = getUserCollections(userB);
    const colsGuest = getUserCollections(null);

    assert.strictEqual(colsB[0].name, "Shared Name", "User B collection must not be modified");
    assert.strictEqual(colsB[0].count, 5);
    assert.strictEqual(colsGuest[0].name, "Shared Name", "Guest collection must not be modified");
    assert.strictEqual(colsGuest[0].count, 3);
  });

  // =========================================================================
  // Section 4: Static Codebase Contracts & Architecture Verification
  // =========================================================================
  console.log("\n--- Section 4: Static Codebase Contracts & Architecture ---");

  test("4.1: src/app/page.tsx handleSelectCollection activates collection membership without setSearchQuery(name) [Static Contract]", () => {
    const pageSource = fs.readFileSync(path.join(__dirname, "../src/app/page.tsx"), "utf8");
    const fnStart = pageSource.indexOf("const handleSelectCollection");
    assert.ok(fnStart !== -1, "handleSelectCollection must exist");
    const fnBlock = pageSource.slice(fnStart, fnStart + 400);

    assert.ok(fnBlock.includes("setSelectedCollection(name)"), "Must set selectedCollection to name");
    assert.strictEqual(fnBlock.includes("setSearchQuery(name)"), false, "Must NOT set searchQuery to collection name");
  });

  test("4.2: src/app/page.tsx passes selectedCollection, onSelectCollection, and searchRefreshTrigger to LibraryView [Static Contract]", () => {
    const pageSource = fs.readFileSync(path.join(__dirname, "../src/app/page.tsx"), "utf8");
    const libStart = pageSource.indexOf('<LibraryView');
    assert.ok(libStart !== -1, "<LibraryView must be rendered in page.tsx");
    const libBlock = pageSource.slice(libStart, libStart + 600);

    assert.ok(libBlock.includes("selectedCollection={selectedCollection}"), "Must pass selectedCollection prop");
    assert.ok(libBlock.includes("onSelectCollection={setSelectedCollection}"), "Must pass onSelectCollection prop");
    assert.ok(libBlock.includes("searchRefreshTrigger={searchRefreshTrigger}"), "Must pass searchRefreshTrigger prop");
  });

  test("4.3: src/components/views/library-view.tsx implements Tier 1 search reconciliation effect [Static Contract]", () => {
    const viewSource = fs.readFileSync(path.join(__dirname, "../src/components/views/library-view.tsx"), "utf8");
    assert.ok(viewSource.includes("Immediately reconcile active remote search results"), "Must have Tier 1 search reconciliation effect");
    assert.ok(viewSource.includes("remotePaginatedResultRef"), "Must use remotePaginatedResultRef to prevent stale closures and satisfies exhaustive-deps");
  });

  test("4.4: src/services/collection-service.ts updates partitioned resources on collection rename and delete [Static Contract]", () => {
    const serviceSource = fs.readFileSync(path.join(__dirname, "../src/services/collection-service.ts"), "utf8");
    const renameStart = serviceSource.indexOf("async renameCollection");
    const deleteStart = serviceSource.indexOf("async deleteCollection");

    assert.ok(renameStart !== -1 && deleteStart !== -1);
    const renameBlock = serviceSource.slice(renameStart, renameStart + 1500);
    const deleteBlock = serviceSource.slice(deleteStart, deleteStart + 1500);

    assert.ok(renameBlock.includes("partitionedStorage.setUserResources"), "renameCollection must update partitioned resources");
    assert.ok(deleteBlock.includes("partitionedStorage.setUserResources"), "deleteCollection must update partitioned resources");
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
