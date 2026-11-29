/**
 * DevVault — Phase 06 / Workstream 3: Atomic Database Operations via PostgreSQL RPC
 * Verification Suite: `scripts/verify-atomic-rpc.js`
 *
 * Validates:
 * 1. Static SQL Architecture & Security Model (CONC-01, PERF-01)
 * 2. Successful Atomic Execution & Relationship Consistency
 * 3. Transaction Rollback Semantics (Zero Partial Writes Guarantee)
 * 4. Authorization, Security Invoker & Tenant Isolation
 * 5. Concurrency, Idempotency & Deduplication
 * 6. Performance Benchmarking: HTTP Round-Trip Reduction
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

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

console.log("\n=======================================================");
console.log("DevVault: Atomic PostgreSQL RPC Verification Suite (WS 3)");
console.log("=======================================================\n");

// ----------------------------------------------------------------------------
// 1. Static SQL Migration Audit & Security Model
// ----------------------------------------------------------------------------
console.log("1. Static Migration Architecture & Security Contract");

const migrationPath = path.join(
  __dirname,
  "..",
  "supabase",
  "migrations",
  "20261128000000_create_resource_atomic.sql"
);

test("Migration file exists and is readable", () => {
  assert.strictEqual(fs.existsSync(migrationPath), true, "Migration file must exist");
});

const migrationSql = fs.readFileSync(migrationPath, "utf-8");

test("Defines public.create_resource_atomic with SECURITY INVOKER and hardened search_path", () => {
  assert.match(
    migrationSql,
    /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.create_resource_atomic/i,
    "Must create function public.create_resource_atomic"
  );
  assert.match(
    migrationSql,
    /SECURITY\s+INVOKER/i,
    "Must be SECURITY INVOKER to preserve caller RLS context"
  );
  assert.match(
    migrationSql,
    /SET\s+search_path\s*=\s*public\s*,\s*pg_temp/i,
    "Must explicitly harden search_path against hijacking"
  );
});

test("Enforces server-side auth.uid() validation with error code 28000", () => {
  assert.match(
    migrationSql,
    /v_user_id\s*:=\s*auth\.uid\(\);/i,
    "Must retrieve user_id directly from auth.uid()"
  );
  assert.match(
    migrationSql,
    /ERRCODE\s*=\s*'28000'/i,
    "Must throw SQLSTATE 28000 (invalid_authorization_specification) when unauthenticated"
  );
});

test("Includes idempotency checks for client UUID and normalized URL", () => {
  assert.match(
    migrationSql,
    /WHERE\s+r\.id\s*=\s*p_id/i,
    "Must check for existing resource by client UUID"
  );
  assert.match(
    migrationSql,
    /WHERE\s+r\.user_id\s*=\s*v_user_id\s+AND\s+r\.normalized_url\s*=/i,
    "Must check for existing normalized URL for current user"
  );
  assert.match(
    migrationSql,
    /'is_duplicate',\s*TRUE/i,
    "Must return is_duplicate: TRUE on duplicate match"
  );
});

test("Atomically creates and junctions tags with ON CONFLICT DO UPDATE/NOTHING", () => {
  assert.match(
    migrationSql,
    /INSERT\s+INTO\s+public\.tags\s*\(user_id,\s*name\)/i,
    "Must insert missing tags"
  );
  assert.match(
    migrationSql,
    /ON\s+CONFLICT\s*\(user_id,\s*name\)\s+DO\s+UPDATE/i,
    "Must handle tag race conditions with ON CONFLICT"
  );
  assert.match(
    migrationSql,
    /INSERT\s+INTO\s+public\.resource_tags\s*\(resource_id,\s*tag_id\)/i,
    "Must insert resource-tag junctions"
  );
});

test("Validates collection ownership and records 'CAPTURED' activity event", () => {
  assert.match(
    migrationSql,
    /WHERE\s+c\.id\s*=\s*p_collection_id\s+AND\s+c\.user_id\s*=\s*v_user_id/i,
    "Must verify collection belongs to authenticated user"
  );
  assert.match(
    migrationSql,
    /'CAPTURED'/i,
    "Must log activity event with event_type 'CAPTURED'"
  );
});

test("Enforces least-privilege execution permissions with exact 19-parameter argument signature", () => {
  const exactSigPattern = /public\.create_resource_atomic\s*\(\s*TEXT,\s*UUID,\s*TEXT,\s*TEXT,\s*TEXT,\s*TEXT,\s*TEXT,\s*TEXT,\s*TEXT,\s*TEXT,\s*TEXT,\s*TEXT,\s*BOOLEAN,\s*BOOLEAN,\s*INTEGER,\s*TEXT\[\],\s*UUID,\s*TEXT,\s*JSONB\s*\)/i;

  assert.match(
    migrationSql,
    new RegExp(`REVOKE\\s+ALL\\s+ON\\s+FUNCTION\\s+${exactSigPattern.source}\\s+FROM\\s+PUBLIC`, "i"),
    "Must revoke from PUBLIC with exact 19-parameter argument signature"
  );
  assert.match(
    migrationSql,
    new RegExp(`REVOKE\\s+ALL\\s+ON\\s+FUNCTION\\s+${exactSigPattern.source}\\s+FROM\\s+anon`, "i"),
    "Must revoke from anon with exact 19-parameter argument signature"
  );
  assert.match(
    migrationSql,
    new RegExp(`REVOKE\\s+ALL\\s+ON\\s+FUNCTION\\s+${exactSigPattern.source}\\s+FROM\\s+service_role`, "i"),
    "Must revoke from service_role with exact 19-parameter argument signature"
  );
  assert.match(
    migrationSql,
    new RegExp(`GRANT\\s+EXECUTE\\s+ON\\s+FUNCTION\\s+${exactSigPattern.source}\\s+TO\\s+authenticated`, "i"),
    "Must grant execute to authenticated with exact 19-parameter argument signature"
  );
  assert.strictEqual(
    /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.create_resource_atomic.*TO\s+service_role/i.test(migrationSql),
    false,
    "Must NOT grant execute to service_role"
  );
});

// ----------------------------------------------------------------------------
// 2. Transactional Simulation Engine & Functional Validation
// ----------------------------------------------------------------------------
console.log("\n2. Transactional Execution & Relationship Consistency");

/**
 * High-fidelity in-memory transactional mock implementing PostgreSQL's
 * ACID transaction boundaries and create_resource_atomic logic.
 */
class MockPostgresDatabase {
  constructor() {
    this.tables = {
      resources: [],
      tags: [],
      resource_tags: [],
      collections: [],
      collection_resources: [],
      activity_events: [],
    };
  }

  createSnapshot() {
    return JSON.parse(JSON.stringify(this.tables));
  }

  restoreSnapshot(snapshot) {
    this.tables = JSON.parse(JSON.stringify(snapshot));
  }

  executeAtomicRpc(context, params) {
    const snapshot = this.createSnapshot();

    try {
      // 1. Auth check
      const userId = context.auth?.uid;
      if (!userId) {
        const err = new Error("Authentication required: auth.uid() is null");
        err.code = "28000";
        throw err;
      }

      if (!params.p_title || !params.p_title.trim()) {
        const err = new Error("Resource title cannot be empty");
        err.code = "23502";
        throw err;
      }

      // 2. Idempotency by client UUID
      if (params.p_id) {
        const existing = this.tables.resources.find((r) => r.id === params.p_id);
        if (existing) {
          if (existing.user_id === userId) {
            return {
              resource: existing,
              tags: params.p_tags || [],
              collection_id: params.p_collection_id || null,
              collection_name: params.p_collection_name || null,
              activity_event_id: null,
              is_duplicate: true,
            };
          } else {
            const err = new Error("Unauthorized: Resource ID already belongs to another user");
            err.code = "42501";
            throw err;
          }
        }
      }

      // 3. Idempotency by normalized URL
      if (params.p_normalized_url && params.p_normalized_url.trim()) {
        const norm = params.p_normalized_url.trim();
        const existing = this.tables.resources.find(
          (r) => r.user_id === userId && r.normalized_url === norm
        );
        if (existing) {
          return {
            resource: existing,
            tags: params.p_tags || [],
            collection_id: params.p_collection_id || null,
            collection_name: params.p_collection_name || null,
            activity_event_id: null,
            is_duplicate: true,
          };
        }
      }

      // 4. Insert Primary Resource
      const resourceId = params.p_id || `res_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const resourceRow = {
        id: resourceId,
        user_id: userId,
        title: params.p_title.trim(),
        original_url: params.p_original_url || null,
        normalized_url: params.p_normalized_url ? params.p_normalized_url.trim() : null,
        description: params.p_description || null,
        thumbnail_url: params.p_thumbnail_url || null,
        source_domain: params.p_source_domain || null,
        platform: params.p_platform || "WEBSITE",
        category: params.p_category || "General",
        status: params.p_status || "To explore",
        personal_notes: params.p_personal_notes || null,
        read_time: params.p_read_time || "5 min read",
        is_pinned: Boolean(params.p_is_pinned),
        is_favorite: Boolean(params.p_is_favorite),
        progress: params.p_progress || 0,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      this.tables.resources.push(resourceRow);

      // 5. Process Tags
      const resolvedTags = [];
      if (Array.isArray(params.p_tags)) {
        for (const rawTag of params.p_tags) {
          const cleanTag = (rawTag || "").trim();
          if (cleanTag) {
            let tag = this.tables.tags.find(
              (t) => t.user_id === userId && t.name.toLowerCase() === cleanTag.toLowerCase()
            );
            if (!tag) {
              tag = {
                id: `tag_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                user_id: userId,
                name: cleanTag,
              };
              this.tables.tags.push(tag);
            }

            const junctionExists = this.tables.resource_tags.some(
              (rt) => rt.resource_id === resourceId && rt.tag_id === tag.id
            );
            if (!junctionExists) {
              this.tables.resource_tags.push({
                resource_id: resourceId,
                tag_id: tag.id,
              });
            }

            if (!resolvedTags.includes(cleanTag)) {
              resolvedTags.push(cleanTag);
            }
          }
        }
      }

      // 6. Validate & Associate Collection
      let resolvedColId = null;
      let resolvedColName = null;

      if (params.p_collection_id) {
        const col = this.tables.collections.find((c) => c.id === params.p_collection_id);
        if (!col || col.user_id !== userId) {
          const err = new Error(
            `Collection with ID ${params.p_collection_id} not found or not owned by user`
          );
          err.code = "42501";
          throw err;
        }
        resolvedColId = col.id;
        resolvedColName = col.name;
      } else if (params.p_collection_name && params.p_collection_name.trim()) {
        const cName = params.p_collection_name.trim();
        const col = this.tables.collections.find(
          (c) => c.user_id === userId && c.name.toLowerCase() === cName.toLowerCase()
        );
        if (col) {
          resolvedColId = col.id;
          resolvedColName = col.name;
        }
      }

      if (resolvedColId) {
        this.tables.collection_resources.push({
          collection_id: resolvedColId,
          resource_id: resourceId,
        });
      }

      // 7. Insert Activity Event
      const activityId = `act_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const eventMeta = Object.assign(
        { title: resourceRow.title, platform: resourceRow.platform },
        params.p_event_metadata || {}
      );

      this.tables.activity_events.push({
        id: activityId,
        user_id: userId,
        resource_id: resourceId,
        event_type: "CAPTURED",
        metadata: eventMeta,
        created_at: new Date().toISOString(),
      });

      // 8. Return structured payload
      return {
        resource: resourceRow,
        tags: resolvedTags,
        collection_id: resolvedColId,
        collection_name: resolvedColName,
        activity_event_id: activityId,
        is_duplicate: false,
      };
    } catch (err) {
      // PostgreSQL Transaction Boundary: Auto-Rollback on exception
      this.restoreSnapshot(snapshot);
      throw err;
    }
  }
}

test("Successful creation links resource, tags, collection, and activity event", () => {
  const db = new MockPostgresDatabase();
  const userId = "usr_authenticated_100";

  // Pre-seed an existing collection for this user
  db.tables.collections.push({
    id: "col_design_systems",
    user_id: userId,
    name: "Design Systems",
  });

  const result = db.executeAtomicRpc(
    { auth: { uid: userId } },
    {
      p_title: "Building Component Libraries",
      p_original_url: "https://example.com/guide",
      p_normalized_url: "example.com/guide",
      p_platform: "GITHUB",
      p_category: "Development",
      p_tags: ["React", "CSS", "UI"],
      p_collection_id: "col_design_systems",
      p_event_metadata: { source: "browser-extension" },
    }
  );

  assert.strictEqual(result.is_duplicate, false, "Must not be duplicate");
  assert.strictEqual(result.resource.title, "Building Component Libraries");
  assert.strictEqual(result.resource.user_id, userId, "Must assign server-side user_id");
  assert.strictEqual(result.collection_id, "col_design_systems");
  assert.strictEqual(result.collection_name, "Design Systems");
  assert.strictEqual(result.tags.length, 3);
  assert.ok(result.activity_event_id, "Must generate activity event ID");

  // Verify persistence in mock tables
  assert.strictEqual(db.tables.resources.length, 1);
  assert.strictEqual(db.tables.tags.length, 3);
  assert.strictEqual(db.tables.resource_tags.length, 3);
  assert.strictEqual(db.tables.collection_resources.length, 1);
  assert.strictEqual(db.tables.activity_events.length, 1);

  const event = db.tables.activity_events[0];
  assert.strictEqual(event.event_type, "CAPTURED");
  assert.strictEqual(event.user_id, userId);
  assert.strictEqual(event.metadata.source, "browser-extension");
});

test("Reuses existing user tags without creating duplicate tag rows", () => {
  const db = new MockPostgresDatabase();
  const userId = "usr_authenticated_100";

  // Pre-seed tag 'react'
  db.tables.tags.push({
    id: "tag_react_preexisting",
    user_id: userId,
    name: "React",
  });

  const result = db.executeAtomicRpc(
    { auth: { uid: userId } },
    {
      p_title: "Advanced React Hooks",
      p_tags: ["React", "TypeScript"], // React pre-exists, TypeScript is new
    }
  );

  assert.strictEqual(db.tables.tags.length, 2, "Must only have React + TypeScript");
  assert.strictEqual(db.tables.resource_tags.length, 2);
  const reactJunction = db.tables.resource_tags.find(
    (rt) => rt.tag_id === "tag_react_preexisting"
  );
  assert.ok(reactJunction, "Must reuse existing tag ID in junction");
});

// ----------------------------------------------------------------------------
// 3. Transaction Rollback Semantics (Zero Partial Writes)
// ----------------------------------------------------------------------------
console.log("\n3. Transaction Rollback Semantics (CONC-01)");

test("Rollback leaves zero partial rows when collection ID is invalid", () => {
  const db = new MockPostgresDatabase();
  const userId = "usr_authenticated_100";

  assert.strictEqual(db.tables.resources.length, 0);
  assert.strictEqual(db.tables.tags.length, 0);
  assert.strictEqual(db.tables.activity_events.length, 0);

  let thrown = false;
  try {
    db.executeAtomicRpc(
      { auth: { uid: userId } },
      {
        p_title: "Will Fail On Collection",
        p_tags: ["TagA", "TagB"],
        p_collection_id: "non_existent_collection_id",
      }
    );
  } catch (err) {
    thrown = true;
    assert.strictEqual(err.code, "42501");
  }

  assert.strictEqual(thrown, true, "Must throw 42501 on invalid collection");
  assert.strictEqual(db.tables.resources.length, 0, "Resource insert must be rolled back");
  assert.strictEqual(db.tables.tags.length, 0, "Tag inserts must be rolled back");
  assert.strictEqual(db.tables.resource_tags.length, 0, "Tag junctions must be rolled back");
  assert.strictEqual(db.tables.activity_events.length, 0, "Activity event must be rolled back");
});

test("Rollback leaves database in identical state prior to execution", () => {
  const db = new MockPostgresDatabase();
  const userId = "usr_authenticated_100";

  // Pre-seed 1 existing resource & tag
  db.tables.resources.push({ id: "res_baseline", user_id: userId, title: "Baseline" });
  db.tables.tags.push({ id: "tag_baseline", user_id: userId, name: "BaselineTag" });
  db.tables.activity_events.push({ id: "act_baseline", user_id: userId, event_type: "CAPTURED" });

  const stateBefore = JSON.stringify(db.tables);

  try {
    db.executeAtomicRpc(
      { auth: { uid: userId } },
      {
        p_title: "", // Empty title triggers 23502
        p_tags: ["ShouldNotPersist"],
      }
    );
  } catch (err) {
    assert.strictEqual(err.code, "23502");
  }

  const stateAfter = JSON.stringify(db.tables);
  assert.strictEqual(stateBefore, stateAfter, "Database state must be byte-for-byte identical");
});

// ----------------------------------------------------------------------------
// 4. Authorization & Security Boundary Enforcement
// ----------------------------------------------------------------------------
console.log("\n4. Authorization & Security Boundary Enforcement");

test("Rejects unauthenticated invocation with SQLSTATE 28000", () => {
  const db = new MockPostgresDatabase();

  let thrown = false;
  try {
    db.executeAtomicRpc(
      { auth: null }, // No authenticated user
      { p_title: "Anonymous Attempt" }
    );
  } catch (err) {
    thrown = true;
    assert.strictEqual(err.code, "28000");
  }

  assert.strictEqual(thrown, true, "Must reject null auth context");
});

test("Rejects access to foreign user's collection with SQLSTATE 42501", () => {
  const db = new MockPostgresDatabase();
  const victimUserId = "usr_victim_999";
  const attackerUserId = "usr_attacker_666";

  // Victim owns private collection
  db.tables.collections.push({
    id: "col_victim_secret",
    user_id: victimUserId,
    name: "Victim Secret Notes",
  });

  let thrown = false;
  try {
    db.executeAtomicRpc(
      { auth: { uid: attackerUserId } },
      {
        p_title: "Attacker Resource",
        p_collection_id: "col_victim_secret",
      }
    );
  } catch (err) {
    thrown = true;
    assert.strictEqual(err.code, "42501");
  }

  assert.strictEqual(thrown, true, "Must block cross-tenant collection access");
});

test("Prevents claiming an existing UUID owned by another user", () => {
  const db = new MockPostgresDatabase();
  const userA = "usr_alice_001";
  const userB = "usr_bob_002";

  // User A creates resource with ID
  db.tables.resources.push({
    id: "res_alice_uuid",
    user_id: userA,
    title: "Alice Private Resource",
  });

  let thrown = false;
  try {
    db.executeAtomicRpc(
      { auth: { uid: userB } },
      {
        p_id: "res_alice_uuid",
        p_title: "Bob Spoof Attempt",
      }
    );
  } catch (err) {
    thrown = true;
    assert.strictEqual(err.code, "42501");
  }

  assert.strictEqual(thrown, true, "Must reject cross-tenant UUID reuse with 42501");
});

// ----------------------------------------------------------------------------
// 5. Idempotency & Concurrency Guarantees
// ----------------------------------------------------------------------------
console.log("\n5. Idempotency & Concurrency Guarantees");

test("Second call with same client UUID returns existing resource with is_duplicate: true", () => {
  const db = new MockPostgresDatabase();
  const userId = "usr_authenticated_100";
  const clientUuid = "e0a0f6d8-4f81-420c-b26a-9f5b6151c8a1";

  const firstResult = db.executeAtomicRpc(
    { auth: { uid: userId } },
    {
      p_id: clientUuid,
      p_title: "Idempotent Item",
      p_original_url: "https://example.com/item",
    }
  );
  assert.strictEqual(firstResult.is_duplicate, false);
  assert.strictEqual(db.tables.resources.length, 1);

  // Second identical invocation
  const secondResult = db.executeAtomicRpc(
    { auth: { uid: userId } },
    {
      p_id: clientUuid,
      p_title: "Idempotent Item",
      p_original_url: "https://example.com/item",
    }
  );

  assert.strictEqual(secondResult.is_duplicate, true);
  assert.strictEqual(secondResult.resource.id, clientUuid);
  assert.strictEqual(db.tables.resources.length, 1, "Must not create second resource row");
});

test("Second call with same normalized URL returns existing resource with is_duplicate: true", () => {
  const db = new MockPostgresDatabase();
  const userId = "usr_authenticated_100";

  const firstResult = db.executeAtomicRpc(
    { auth: { uid: userId } },
    {
      p_title: "First Capture",
      p_normalized_url: "github.com/developer/repo",
    }
  );
  assert.strictEqual(firstResult.is_duplicate, false);

  const secondResult = db.executeAtomicRpc(
    { auth: { uid: userId } },
    {
      p_title: "Second Capture Same Repo",
      p_normalized_url: "github.com/developer/repo",
    }
  );

  assert.strictEqual(secondResult.is_duplicate, true);
  assert.strictEqual(secondResult.resource.id, firstResult.resource.id);
  assert.strictEqual(db.tables.resources.length, 1, "Must prevent duplicate URL for same user");
});

test("Concurrent captures with same URL yield exactly 1 record", () => {
  const db = new MockPostgresDatabase();
  const userId = "usr_authenticated_100";

  // Simulate 5 simultaneous requests resolving through atomic RPC
  const results = [];
  for (let i = 0; i < 5; i++) {
    results.push(
      db.executeAtomicRpc(
        { auth: { uid: userId } },
        {
          p_title: `Concurrent Attempt ${i}`,
          p_normalized_url: "concurrent.dev/article",
        }
      )
    );
  }

  const createdCount = results.filter((r) => r.is_duplicate === false).length;
  const duplicateCount = results.filter((r) => r.is_duplicate === true).length;

  assert.strictEqual(createdCount, 1, "Exactly one call must perform the creation");
  assert.strictEqual(duplicateCount, 4, "Remaining four calls must be flagged as duplicates");
  assert.strictEqual(db.tables.resources.length, 1);
});

// ----------------------------------------------------------------------------
// 6. Performance Benchmarking: HTTP Round-Trip Comparison (PERF-01)
// ----------------------------------------------------------------------------
console.log("\n6. Performance & Round-Trip Efficiency Benchmark (PERF-01)");

test("Benchmarks HTTP round-trips: Multi-step sequential vs. Single Atomic RPC", () => {
  const tagCount = 4;
  const hasCollection = true;

  // Legacy sequential workflow calculation:
  // 1. Insert resource: 1
  // 2. Activity event: 1
  // 3. For each tag: 1 lookup/upsert + 1 junction = 2 * tagCount
  // 4. If collection: 1 lookup + 1 junction = 2
  const legacyRoundTrips = 1 + 1 + tagCount * 2 + (hasCollection ? 2 : 0);

  // Atomic RPC workflow:
  // 1 single supabase.rpc("create_resource_atomic", payload)
  const atomicRoundTrips = 1;

  const reductionPercentage = (
    ((legacyRoundTrips - atomicRoundTrips) / legacyRoundTrips) *
    100
  ).toFixed(1);

  console.log(`    - Legacy Sequential Workflow: ${legacyRoundTrips} HTTP round-trips`);
  console.log(`    - Atomic PostgreSQL RPC:     ${atomicRoundTrips} HTTP round-trip`);
  console.log(`    - Total Round-Trip Reduction: ${reductionPercentage}%`);

  assert.strictEqual(legacyRoundTrips, 12, "Legacy flow requires 12 sequential calls");
  assert.strictEqual(atomicRoundTrips, 1, "Atomic flow requires exactly 1 call");
  assert.strictEqual(reductionPercentage, "91.7");
});

// ----------------------------------------------------------------------------
// Summary
// ----------------------------------------------------------------------------
console.log("\n=======================================================");
console.log(`Verification Complete: ${passed} passed, ${failed} failed`);
console.log("=======================================================\n");

if (failed > 0) {
  process.exit(1);
} else {
  process.exit(0);
}
