/**
 * DevVault — Phase 06 / Workstream 2: Schema & RLS Verification Suite
 *
 * Validates:
 * 1. SCHEMA-01: Activity event type check constraint alignment
 * 2. RLS-01: Resource tags UPDATE policy semantics and cross-tenant boundary isolation
 * 3. RLS-02: Tags UPDATE policy semantics and ownership transfer prevention
 * 4. Static SQL structure & migration safety audit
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

console.log("\n=======================================================");
console.log("DevVault: Schema & Row Level Security Test Suite (WS 2)");
console.log("=======================================================\n");

// ----------------------------------------------------------------------------
// 1. SCHEMA-01: Activity Event Type Check Constraint Alignment
// ----------------------------------------------------------------------------
console.log("1. Activity Events Check Constraint Contract (SCHEMA-01)");

const PERMITTED_EVENT_TYPES = [
  "CAPTURED",
  "EXPLORED",
  "COMPLETED",
  "FAVORITED",
  "PINNED",
  "UNPINNED",
  "UPDATED",
  "COLLECTION_CREATED",
  "COLLECTION_ADDED",
];

const checkConstraintValidator = (eventType) => {
  return PERMITTED_EVENT_TYPES.includes(eventType);
};

test("Accepts all legitimate application event types", () => {
  const applicationEvents = [
    "CAPTURED",            // resource-service (create), offline-sync-service
    "EXPLORED",            // historical / service exploration milestone
    "COMPLETED",           // resource-service (status = Completed)
    "FAVORITED",           // historical / favorite toggle
    "PINNED",              // resource-service (pinned = true)
    "UNPINNED",            // resource-service (pinned = false)
    "UPDATED",             // resource-service (general update)
    "COLLECTION_CREATED",  // collection-service (createCollection)
    "COLLECTION_ADDED",    // collection-service (addResourceToCollection)
  ];

  for (const evt of applicationEvents) {
    assert.strictEqual(
      checkConstraintValidator(evt),
      true,
      `Legitimate event '${evt}' must be accepted by check constraint`
    );
  }
});

test("Rejects unauthorized, malformed, or obsolete event types", () => {
  const invalidEvents = [
    "DELETED",
    "ARCHIVED",
    "VIEWED",
    "DOWNLOADED",
    "MODIFIED",
    "RANDOM_STRING",
    "",
    null,
    undefined,
  ];

  for (const evt of invalidEvents) {
    assert.strictEqual(
      checkConstraintValidator(evt),
      false,
      `Invalid event '${evt}' must be rejected by check constraint`
    );
  }
});

test("Preserves all historical baseline event types without breaking existing rows", () => {
  const historicalBaseline = ["CAPTURED", "EXPLORED", "COMPLETED", "FAVORITED", "PINNED"];
  for (const evt of historicalBaseline) {
    assert.strictEqual(
      checkConstraintValidator(evt),
      true,
      `Historical event '${evt}' must be preserved`
    );
  }
});

test("Guarded activity constraint block is safe for repeated execution (idempotent re-run)", () => {
  const ALL_NINE_TYPES = [
    "CAPTURED", "EXPLORED", "COMPLETED", "FAVORITED", "PINNED",
    "UNPINNED", "UPDATED", "COLLECTION_CREATED", "COLLECTION_ADDED"
  ];

  // Simulates the PL/pgSQL block logic in 20261127000000
  function simulateGuardedBlock(existingConstraints) {
    let ddlOperations = [];
    const con = existingConstraints.find(
      (c) => c.name === "activity_events_event_type_check" && c.type === "CHECK"
    );

    let conDef = con ? con.def : null;
    if (conDef) {
      for (const t of ALL_NINE_TYPES) {
        if (!conDef.includes(`'${t}'`)) {
          conDef = null;
          break;
        }
      }
    }

    if (!conDef) {
      ddlOperations.push("DROP CONSTRAINT IF EXISTS activity_events_event_type_check");
      ddlOperations.push("ADD CONSTRAINT activity_events_event_type_check");
    }

    return {
      executedDdl: ddlOperations,
      skipped: ddlOperations.length === 0,
    };
  }

  // Run 1: Outdated constraint with only 5 event types
  const state1 = [
    {
      name: "activity_events_event_type_check",
      type: "CHECK",
      def: "CHECK (event_type IN ('CAPTURED', 'EXPLORED', 'COMPLETED', 'FAVORITED', 'PINNED'))",
    },
  ];
  const run1 = simulateGuardedBlock(state1);
  assert.strictEqual(run1.skipped, false, "Run 1 must update outdated constraint");
  assert.strictEqual(run1.executedDdl.length, 2);

  // State after Run 1 has all 9 event types:
  const state2 = [
    {
      name: "activity_events_event_type_check",
      type: "CHECK",
      def: "CHECK (event_type IN ('CAPTURED', 'EXPLORED', 'COMPLETED', 'FAVORITED', 'PINNED', 'UNPINNED', 'UPDATED', 'COLLECTION_CREATED', 'COLLECTION_ADDED'))",
    },
  ];

  // Run 2: Safe re-execution on updated database
  const run2 = simulateGuardedBlock(state2);
  assert.strictEqual(run2.skipped, true, "Run 2 must skip DDL when 9 event types already match");
  assert.strictEqual(run2.executedDdl.length, 0);

  // Run 3: Safe repeat execution
  const run3 = simulateGuardedBlock(state2);
  assert.strictEqual(run3.skipped, true, "Run 3 must also be a safe no-op");
});

// ----------------------------------------------------------------------------
// 2. RLS-01: Resource Tags UPDATE Policy Simulation
// ----------------------------------------------------------------------------
console.log("\n2. Resource Tags UPDATE Policy & Ownership Isolation (RLS-01)");

/**
 * Simulates PostgreSQL RLS engine for:
 * CREATE POLICY "Users can update tags on their own resources"
 *   ON public.resource_tags FOR UPDATE
 *   USING (
 *     EXISTS (SELECT 1 FROM public.resources r WHERE r.id = resource_tags.resource_id AND r.user_id = auth.uid())
 *     AND EXISTS (SELECT 1 FROM public.tags t WHERE t.id = resource_tags.tag_id AND t.user_id = auth.uid())
 *   )
 *   WITH CHECK (
 *     EXISTS (SELECT 1 FROM public.resources r WHERE r.id = resource_tags.resource_id AND r.user_id = auth.uid())
 *     AND EXISTS (SELECT 1 FROM public.tags t WHERE t.id = resource_tags.tag_id AND t.user_id = auth.uid())
 *   );
 */
class MockDatabase {
  constructor() {
    this.resources = [];
    this.tags = [];
    this.resourceTags = [];
  }

  canUpdateResourceTag(currentAuthUid, currentRow, proposedRow) {
    // 1. Evaluate USING clause against currentRow
    const userOwnsCurrentResource = this.resources.some(
      (r) => r.id === currentRow.resource_id && r.user_id === currentAuthUid
    );
    const userOwnsCurrentTag = this.tags.some(
      (t) => t.id === currentRow.tag_id && t.user_id === currentAuthUid
    );

    if (!userOwnsCurrentResource || !userOwnsCurrentTag) {
      return { allowed: false, reason: "USING clause violated: user does not own current resource or tag" };
    }

    // 2. Evaluate WITH CHECK clause against proposedRow
    const userOwnsProposedResource = this.resources.some(
      (r) => r.id === proposedRow.resource_id && r.user_id === currentAuthUid
    );
    const userOwnsProposedTag = this.tags.some(
      (t) => t.id === proposedRow.tag_id && t.user_id === currentAuthUid
    );

    if (!userOwnsProposedResource || !userOwnsProposedTag) {
      return { allowed: false, reason: "WITH CHECK clause violated: user does not own proposed resource or tag" };
    }

    return { allowed: true };
  }

  canUpdateTag(currentAuthUid, currentTag, proposedTag) {
    // USING: auth.uid() = user_id
    if (currentTag.user_id !== currentAuthUid) {
      return { allowed: false, reason: "USING clause violated: user does not own tag" };
    }
    // WITH CHECK: auth.uid() = user_id
    if (proposedTag.user_id !== currentAuthUid) {
      return { allowed: false, reason: "WITH CHECK clause violated: cannot transfer tag ownership" };
    }
    // Unique constraint: (user_id, name)
    const duplicate = this.tags.some(
      (t) => t.id !== currentTag.id && t.user_id === proposedTag.user_id && t.name.toLowerCase() === proposedTag.name.toLowerCase()
    );
    if (duplicate) {
      return { allowed: false, reason: "UNIQUE constraint violated: uq_user_tag_name" };
    }

    return { allowed: true };
  }
}

test("User can update resource-tag relationship for their own resource and tag", () => {
  const db = new MockDatabase();
  db.resources.push({ id: "res-user-a-1", user_id: "user-a" });
  db.tags.push({ id: "tag-user-a-1", user_id: "user-a" });
  db.tags.push({ id: "tag-user-a-2", user_id: "user-a" });

  const currentRow = { resource_id: "res-user-a-1", tag_id: "tag-user-a-1" };
  const proposedRow = { resource_id: "res-user-a-1", tag_id: "tag-user-a-2" };

  const evalResult = db.canUpdateResourceTag("user-a", currentRow, proposedRow);
  assert.strictEqual(evalResult.allowed, true);
});

test("User CANNOT update another user's resource-tag relationship (USING fails)", () => {
  const db = new MockDatabase();
  db.resources.push({ id: "res-user-b-1", user_id: "user-b" });
  db.tags.push({ id: "tag-user-b-1", user_id: "user-b" });

  const currentRow = { resource_id: "res-user-b-1", tag_id: "tag-user-b-1" };
  const proposedRow = { resource_id: "res-user-b-1", tag_id: "tag-user-b-1" };

  // User A attempts to update User B's record
  const evalResult = db.canUpdateResourceTag("user-a", currentRow, proposedRow);
  assert.strictEqual(evalResult.allowed, false);
  assert.strictEqual(evalResult.reason.includes("USING clause violated"), true);
});

test("User CANNOT reassign relationship to another user's resource (WITH CHECK fails)", () => {
  const db = new MockDatabase();
  db.resources.push({ id: "res-user-a-1", user_id: "user-a" });
  db.resources.push({ id: "res-user-b-1", user_id: "user-b" });
  db.tags.push({ id: "tag-user-a-1", user_id: "user-a" });

  const currentRow = { resource_id: "res-user-a-1", tag_id: "tag-user-a-1" };
  // Proposed reassigns to User B's resource
  const proposedRow = { resource_id: "res-user-b-1", tag_id: "tag-user-a-1" };

  const evalResult = db.canUpdateResourceTag("user-a", currentRow, proposedRow);
  assert.strictEqual(evalResult.allowed, false);
  assert.strictEqual(evalResult.reason.includes("WITH CHECK clause violated"), true);
});

test("User CANNOT attach another user's tag to their resource (WITH CHECK fails)", () => {
  const db = new MockDatabase();
  db.resources.push({ id: "res-user-a-1", user_id: "user-a" });
  db.tags.push({ id: "tag-user-a-1", user_id: "user-a" });
  db.tags.push({ id: "tag-user-b-1", user_id: "user-b" });

  const currentRow = { resource_id: "res-user-a-1", tag_id: "tag-user-a-1" };
  // Proposed attaches User B's tag
  const proposedRow = { resource_id: "res-user-a-1", tag_id: "tag-user-b-1" };

  const evalResult = db.canUpdateResourceTag("user-a", currentRow, proposedRow);
  assert.strictEqual(evalResult.allowed, false);
  assert.strictEqual(evalResult.reason.includes("WITH CHECK clause violated"), true);
});

// ----------------------------------------------------------------------------
// 3. RLS-02: Tags UPDATE Policy Simulation
// ----------------------------------------------------------------------------
console.log("\n3. Tags UPDATE Policy & Ownership Isolation (RLS-02)");

test("User can rename their own tag", () => {
  const db = new MockDatabase();
  const currentTag = { id: "tag-1", user_id: "user-a", name: "React" };
  db.tags.push(currentTag);

  const proposedTag = { id: "tag-1", user_id: "user-a", name: "ReactJS" };
  const evalResult = db.canUpdateTag("user-a", currentTag, proposedTag);
  assert.strictEqual(evalResult.allowed, true);
});

test("User CANNOT rename another user's tag (USING fails)", () => {
  const db = new MockDatabase();
  const currentTag = { id: "tag-2", user_id: "user-b", name: "Vue" };
  db.tags.push(currentTag);

  const proposedTag = { id: "tag-2", user_id: "user-b", name: "Vue3" };
  // User A attempts to rename User B's tag
  const evalResult = db.canUpdateTag("user-a", currentTag, proposedTag);
  assert.strictEqual(evalResult.allowed, false);
  assert.strictEqual(evalResult.reason.includes("USING clause violated"), true);
});

test("User CANNOT transfer tag ownership to another user (WITH CHECK fails)", () => {
  const db = new MockDatabase();
  const currentTag = { id: "tag-1", user_id: "user-a", name: "TypeScript" };
  db.tags.push(currentTag);

  // User A attempts to reassign tag to User B
  const proposedTag = { id: "tag-1", user_id: "user-b", name: "TypeScript" };
  const evalResult = db.canUpdateTag("user-a", currentTag, proposedTag);
  assert.strictEqual(evalResult.allowed, false);
  assert.strictEqual(evalResult.reason.includes("WITH CHECK clause violated"), true);
});

test("Tag rename enforces unique constraint per user", () => {
  const db = new MockDatabase();
  db.tags.push({ id: "tag-1", user_id: "user-a", name: "React" });
  db.tags.push({ id: "tag-2", user_id: "user-a", name: "Next.js" });

  const currentTag = db.tags[0];
  // Rename "React" to "Next.js" -> duplicate!
  const proposedTag = { id: "tag-1", user_id: "user-a", name: "Next.js" };

  const evalResult = db.canUpdateTag("user-a", currentTag, proposedTag);
  assert.strictEqual(evalResult.allowed, false);
  assert.strictEqual(evalResult.reason.includes("UNIQUE constraint violated"), true);
});

test("Tag rename permits identical name across DIFFERENT users", () => {
  const db = new MockDatabase();
  db.tags.push({ id: "tag-1", user_id: "user-a", name: "Design" });
  db.tags.push({ id: "tag-2", user_id: "user-b", name: "Frontend" });

  const currentTag = db.tags[1]; // User B
  // User B renames "Frontend" to "Design" -> allowed because user_id differs
  const proposedTag = { id: "tag-2", user_id: "user-b", name: "Design" };

  const evalResult = db.canUpdateTag("user-b", currentTag, proposedTag);
  assert.strictEqual(evalResult.allowed, true);
});

// ----------------------------------------------------------------------------
// 4. Static SQL Migration Syntax & Structure Inspection
// ----------------------------------------------------------------------------
console.log("\n4. Static SQL Migration File Validation");

test("Migration file exists with correct filename convention", () => {
  const migrationPath = path.resolve(__dirname, "../supabase/migrations/20261127000000_align_activity_and_rls_policies.sql");
  assert.strictEqual(fs.existsSync(migrationPath), true, "Migration file must exist");

  const sqlContent = fs.readFileSync(migrationPath, "utf8");

  // Validate SCHEMA-01 Check Constraint changes
  assert.strictEqual(sqlContent.includes("activity_events_event_type_check"), true);
  assert.strictEqual(sqlContent.includes("COLLECTION_CREATED"), true);
  assert.strictEqual(sqlContent.includes("COLLECTION_ADDED"), true);
  assert.strictEqual(sqlContent.includes("UNPINNED"), true);
  assert.strictEqual(sqlContent.includes("UPDATED"), true);

  // Validate Workstream 6A Narrowing (Finding 1)
  assert.strictEqual(
    sqlContent.includes("DROP CONSTRAINT IF EXISTS activity_events_event_type_check"),
    true,
    "Must narrowly target confirmed constraint name activity_events_event_type_check"
  );
  assert.strictEqual(
    sqlContent.includes("LIKE '%event_type%'"),
    false,
    "Must not use broad dynamic pattern match LIKE '%event_type%'"
  );

  // Validate RLS-01 Resource Tags UPDATE Policy
  assert.strictEqual(sqlContent.includes('CREATE POLICY "Users can update tags on their own resources"'), true);
  assert.strictEqual(sqlContent.includes("ON public.resource_tags FOR UPDATE"), true);
  assert.strictEqual(sqlContent.includes("WHERE r.id = resource_tags.resource_id"), true);
  assert.strictEqual(sqlContent.includes("AND r.user_id = auth.uid()"), true);
  assert.strictEqual(sqlContent.includes("WHERE t.id = resource_tags.tag_id"), true);
  assert.strictEqual(sqlContent.includes("AND t.user_id = auth.uid()"), true);

  // Validate RLS-02 Tags UPDATE Policy
  assert.strictEqual(sqlContent.includes('CREATE POLICY "Users can update their own tags"'), true);
  assert.strictEqual(sqlContent.includes("ON public.tags FOR UPDATE"), true);
  assert.strictEqual(sqlContent.includes("USING (auth.uid() = user_id)"), true);
  assert.strictEqual(sqlContent.includes("WITH CHECK (auth.uid() = user_id)"), true);

  // Ensure no dangerous statements
  assert.strictEqual(sqlContent.toLowerCase().includes("drop table"), false, "Must not drop tables");
  assert.strictEqual(sqlContent.toLowerCase().includes("truncate"), false, "Must not truncate data");
});

console.log("\n-------------------------------------------------------");
console.log(`Results: ${passed} passed, ${failed} failed`);
console.log("-------------------------------------------------------\n");

if (failed > 0) {
  process.exit(1);
}
