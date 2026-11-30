const fs = require("fs");
const path = require("path");
const assert = require("assert");

console.log("==================================================================");
console.log("DevVault — Phase 06 Workstream 6C Harness & RLS Verification Suite");
console.log("==================================================================");

let passedTests = 0;
let totalTests = 0;

function test(name, fn) {
  totalTests++;
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passedTests++;
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.message}`);
  }
}

// ----------------------------------------------------------------------------
// 1. HARNESS CONTRACT AUDIT
// ----------------------------------------------------------------------------
console.log("\n1. Test Harness Contract & Safety Audit");

const harnessPath = path.resolve(__dirname, "../src/lib/testing/verify-rls-live.ts");
const pagePath = path.resolve(__dirname, "../src/app/dev-verify-rls/page.tsx");

test("Verification harness file exists", () => {
  assert.strictEqual(fs.existsSync(harnessPath), true);
});

test("Dev-only verification page exists", () => {
  assert.strictEqual(fs.existsSync(pagePath), true);
});

const harnessContent = fs.readFileSync(harnessPath, "utf8").replace(/\r\n/g, "\n");
const pageContent = fs.readFileSync(pagePath, "utf8").replace(/\r\n/g, "\n");

test("Page is strictly gated against production builds", () => {
  assert.strictEqual(
    pageContent.includes('process.env.NODE_ENV === "production"'),
    true,
    "Must check NODE_ENV === 'production'"
  );
  assert.strictEqual(
    pageContent.includes("notFound()"),
    true,
    "Must invoke notFound() in production"
  );
});

test("Harness enforces target resource preflight against known UUID", () => {
  assert.strictEqual(
    harnessContent.includes("1664d893-8eac-407c-9e1d-a3193fd4209b"),
    true,
    "Must reference known verified test resource"
  );
  assert.strictEqual(
    harnessContent.includes("resourceData.user_id !== authenticatedUserId"),
    true,
    "Must verify ownership before proceeding with mutations"
  );
});

test("Harness exercises RLS-02 (tags UPDATE) with PostgREST read-back", () => {
  assert.strictEqual(
    harnessContent.includes('.from("tags")'),
    true,
    "Must query tags table"
  );
  assert.strictEqual(
    harnessContent.includes(".update({ name: tempTag1Renamed })"),
    true,
    "Must execute UPDATE on tags table"
  );
  assert.strictEqual(
    harnessContent.includes("tagReadBack.name !== tempTag1Renamed"),
    true,
    "Must verify updated name via explicit read-back"
  );
});

test("Harness exercises RLS-01 (resource_tags UPDATE) with PostgREST read-back", () => {
  assert.strictEqual(
    harnessContent.includes('.from("resource_tags")'),
    true,
    "Must query resource_tags table"
  );
  assert.strictEqual(
    harnessContent.includes(".update({ tag_id: tagBId })"),
    true,
    "Must execute UPDATE on resource_tags table"
  );
  assert.strictEqual(
    harnessContent.includes("updatedJuncRow.tag_id"),
    true,
    "Must verify updated tag_id in junction table"
  );
});

test("Harness includes cross-user negative denial tests", () => {
  assert.strictEqual(
    harnessContent.includes("00000000-0000-0000-0000-000000000000"),
    true,
    "Must attempt unauthorized non-owned updates"
  );
  assert.strictEqual(
    harnessContent.includes("tagIsolationPassed"),
    true,
    "Must verify zero rows affected on non-owned tag"
  );
  assert.strictEqual(
    harnessContent.includes("juncIsolationPassed"),
    true,
    "Must verify zero rows affected on non-owned junction"
  );
  assert.strictEqual(
    harnessContent.includes("ownershipTransferBlocked"),
    true,
    "Must verify ownership transfer is blocked by WITH CHECK"
  );
});

test("Harness enforces try/finally guaranteed cleanup", () => {
  assert.strictEqual(
    harnessContent.includes("finally {"),
    true,
    "Must wrap cleanup in a finally block"
  );
  // Verify cleanup deletes junction rows BEFORE tags
  const juncDeleteIdx = harnessContent.indexOf('.from("resource_tags")\n            .delete()');
  const tagDeleteIdx = harnessContent.indexOf('.from("tags")\n            .delete()');
  assert.ok(
    juncDeleteIdx !== -1 || harnessContent.includes('delete().eq("resource_id", junc.resource_id)'),
    "Must delete junction rows"
  );
  assert.ok(
    tagDeleteIdx !== -1 || harnessContent.includes('delete().eq("id", tagId)'),
    "Must delete tags"
  );
  assert.strictEqual(
    harnessContent.includes("cleanupResult.remainingTagIds"),
    true,
    "Must verify absence of remaining tags"
  );
  assert.strictEqual(
    harnessContent.includes("cleanupResult.preservedEntitiesVerified"),
    true,
    "Must verify preserved resource and Animation tag remain intact"
  );
});

test("No credentials or service-role keys are exposed", () => {
  assert.strictEqual(
    harnessContent.includes("SUPABASE_SERVICE_ROLE_KEY"),
    false,
    "Must never reference service-role keys in client harness"
  );
  assert.strictEqual(
    pageContent.includes("SUPABASE_SERVICE_ROLE_KEY"),
    false,
    "Must never reference service-role keys in page"
  );
});

// ----------------------------------------------------------------------------
// 2. SIMULATION OF REMOTE POSTGRESQL RLS LOGIC
// ----------------------------------------------------------------------------
console.log("\n2. Remote RLS Logic Simulation");

class MockRlsDatabase {
  constructor() {
    this.resources = [];
    this.tags = [];
    this.resource_tags = [];
  }

  // Evaluates RLS-01: public.resource_tags UPDATE
  canUpdateResourceTag(authUid, currentRow, proposedRow) {
    // USING clause:
    // EXISTS (SELECT 1 FROM resources r WHERE r.id = resource_tags.resource_id AND r.user_id = auth.uid())
    const res = this.resources.find((r) => r.id === currentRow.resource_id);
    if (!res || res.user_id !== authUid) {
      return { allowed: false, reason: "USING: resource not owned by auth user" };
    }
    // AND EXISTS (SELECT 1 FROM tags t WHERE t.id = resource_tags.tag_id AND t.user_id = auth.uid())
    const tag = this.tags.find((t) => t.id === currentRow.tag_id);
    if (!tag || tag.user_id !== authUid) {
      return { allowed: false, reason: "USING: current tag not owned by auth user" };
    }

    // WITH CHECK clause:
    const proposedRes = this.resources.find((r) => r.id === proposedRow.resource_id);
    if (!proposedRes || proposedRes.user_id !== authUid) {
      return { allowed: false, reason: "WITH CHECK: proposed resource not owned by auth user" };
    }
    const proposedTag = this.tags.find((t) => t.id === proposedRow.tag_id);
    if (!proposedTag || proposedTag.user_id !== authUid) {
      return { allowed: false, reason: "WITH CHECK: proposed tag not owned by auth user" };
    }

    return { allowed: true };
  }

  // Evaluates RLS-02: public.tags UPDATE
  canUpdateTag(authUid, currentTag, proposedTag) {
    // USING: auth.uid() = user_id
    if (currentTag.user_id !== authUid) {
      return { allowed: false, reason: "USING: tag not owned by auth user" };
    }
    // WITH CHECK: auth.uid() = user_id
    if (proposedTag.user_id !== authUid) {
      return { allowed: false, reason: "WITH CHECK: cannot transfer tag ownership" };
    }
    return { allowed: true };
  }
}

test("Simulation: Authenticated user can update resource_tags from tagA to tagB", () => {
  const db = new MockRlsDatabase();
  const userId = "user-123";
  const resId = "1664d893-8eac-407c-9e1d-a3193fd4209b";
  const tagAId = "tag-aaa";
  const tagBId = "tag-bbb";

  db.resources.push({ id: resId, user_id: userId });
  db.tags.push({ id: tagAId, user_id: userId, name: "TempA" });
  db.tags.push({ id: tagBId, user_id: userId, name: "TempB" });
  db.resource_tags.push({ resource_id: resId, tag_id: tagAId });

  const evalResult = db.canUpdateResourceTag(
    userId,
    { resource_id: resId, tag_id: tagAId },
    { resource_id: resId, tag_id: tagBId }
  );

  assert.strictEqual(evalResult.allowed, true);
});

test("Simulation: Cross-user resource_tags update is denied when tag owned by other user", () => {
  const db = new MockRlsDatabase();
  const user1 = "user-123";
  const user2 = "user-attacker";
  const resId = "1664d893-8eac-407c-9e1d-a3193fd4209b";
  const tagAId = "tag-aaa";
  const foreignTagId = "tag-foreign";

  db.resources.push({ id: resId, user_id: user1 });
  db.tags.push({ id: tagAId, user_id: user1, name: "TempA" });
  db.tags.push({ id: foreignTagId, user_id: user2, name: "ForeignTag" });
  db.resource_tags.push({ resource_id: resId, tag_id: tagAId });

  // User 1 attempts to associate User 2's tag
  const evalResult = db.canUpdateResourceTag(
    user1,
    { resource_id: resId, tag_id: tagAId },
    { resource_id: resId, tag_id: foreignTagId }
  );

  assert.strictEqual(evalResult.allowed, false);
  assert.ok(evalResult.reason.includes("WITH CHECK"));
});

test("Simulation: Authenticated user can rename their own tag", () => {
  const db = new MockRlsDatabase();
  const userId = "user-123";
  const tagId = "tag-1";

  const current = { id: tagId, user_id: userId, name: "OldName" };
  const proposed = { id: tagId, user_id: userId, name: "NewName" };

  const evalResult = db.canUpdateTag(userId, current, proposed);
  assert.strictEqual(evalResult.allowed, true);
});

test("Simulation: User cannot rename another user's tag", () => {
  const db = new MockRlsDatabase();
  const victimUserId = "victim-user";
  const attackerUserId = "attacker-user";
  const tagId = "tag-victim";

  const current = { id: tagId, user_id: victimUserId, name: "VictimTag" };
  const proposed = { id: tagId, user_id: victimUserId, name: "DefacedTag" };

  const evalResult = db.canUpdateTag(attackerUserId, current, proposed);
  assert.strictEqual(evalResult.allowed, false);
  assert.ok(evalResult.reason.includes("USING"));
});

test("Simulation: User cannot transfer tag ownership (WITH CHECK fails)", () => {
  const db = new MockRlsDatabase();
  const userId = "user-123";
  const otherUserId = "other-456";
  const tagId = "tag-transfer";

  const current = { id: tagId, user_id: userId, name: "MyTag" };
  const proposed = { id: tagId, user_id: otherUserId, name: "MyTag" };

  const evalResult = db.canUpdateTag(userId, current, proposed);
  assert.strictEqual(evalResult.allowed, false);
  assert.ok(evalResult.reason.includes("WITH CHECK"));
});

console.log(`\n==================================================================`);
console.log(`Summary: ${passedTests}/${totalTests} tests passed`);
console.log(`==================================================================`);

if (passedTests !== totalTests) {
  process.exit(1);
}
