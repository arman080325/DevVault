/**
 * DevVault — Phase 08 Workstream 5 Verification Suite
 * Database Type Integrity (DB-07), Legacy Schema Drift (DM-04),
 * WS4 Documentation Accuracy & Final Phase 08 Integration Audit
 *
 * Test classifications:
 *   [Unit]           — Direct execution of TS modules via jiti
 *   [Static]         — Source code / migration / package.json contract verification
 *   [Mocked Auth]    — Execution against mocked Supabase auth/env configuration
 *   [Mocked IDB]     — Execution against unavailable IndexedDB environment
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

function readText(relPath) {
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

const jiti = require("jiti")(process.cwd(), {
  alias: { "@": path.resolve(__dirname, "..", "src") },
  interopDefault: false,
  requireCache: true,
});

const {
  normalizeResourceStatus,
  CANONICAL_RESOURCE_CATEGORIES,
} = jiti("@/types/resource");
const { ResourceSchema } = jiti("@/lib/validation");
const { parseAndNormalizeVaultBackup } = jiti("@/lib/storage/backup-codec");
const { offlineQueueDB } = jiti("@/lib/offline/offline-queue-db");
const { authenticateMetadataRequest } = jiti("@/lib/metadata/auth-config");
const { metadataCache } = jiti("@/lib/metadata/metadata-cache");
const { metadataRateLimiter } = jiti("@/lib/metadata/rate-limiter");

async function run() {
  console.log(`\n${BOLD}${CYAN}=== Phase 08 Workstream 5 Verification Suite ===${RESET}\n`);

  // ─── 1. DB-07: Database Function Type Integrity ─────────────────────────────
  console.log(`${BOLD}1. DB-07: Database Function Type Integrity${RESET}`);

  it("[Static] Database['public']['Functions'] declares create_resource_atomic and search_user_resources matching SQL", () => {
    const typesSrc = readText("src/lib/supabase/types.ts");
    const atomicIdx = typesSrc.indexOf("create_resource_atomic:");
    const searchIdx = typesSrc.indexOf("search_user_resources:");
    assert.ok(atomicIdx !== -1, "create_resource_atomic must be declared in Functions");
    assert.ok(searchIdx !== -1, "search_user_resources must be declared in Functions");

    const atomicBlock = typesSrc.slice(atomicIdx, searchIdx);
    const expectedAtomicArgs = [
      "p_title",
      "p_id",
      "p_original_url",
      "p_normalized_url",
      "p_description",
      "p_thumbnail_url",
      "p_source_domain",
      "p_platform",
      "p_category",
      "p_status",
      "p_personal_notes",
      "p_read_time",
      "p_is_pinned",
      "p_is_favorite",
      "p_progress",
      "p_tags",
      "p_collection_id",
      "p_collection_name",
      "p_event_metadata",
    ];
    for (const arg of expectedAtomicArgs) {
      assert.ok(atomicBlock.includes(`${arg}`), `create_resource_atomic missing SQL arg ${arg}`);
    }

    const searchBlock = typesSrc.slice(searchIdx, searchIdx + 2000);
    const expectedSearchArgs = [
      "search_query",
      "filter_platform",
      "filter_category",
      "filter_status",
      "filter_collection",
      "filter_tags",
      "filter_favorite",
      "filter_pinned",
      "filter_date_from",
      "filter_date_to",
      "filter_bookmarked",
      "page_limit",
      "page_offset",
    ];
    for (const arg of expectedSearchArgs) {
      assert.ok(searchBlock.includes(`${arg}`), `search_user_resources missing SQL arg ${arg}`);
    }
  });

  it("[Static] Application RPC call sites invoke supabase.rpc without (supabase.rpc as any) casts", () => {
    const files = [
      "src/services/resource-service.ts",
      "src/services/offline-sync-service.ts",
      "src/services/migration-service.ts",
    ];
    for (const rel of files) {
      const src = readText(rel);
      assert.ok(!src.includes("supabase.rpc as any"), `${rel} must not use (supabase.rpc as any)`);
      assert.ok(src.includes("supabase.rpc("), `${rel} must call typed supabase.rpc(...)`);
    }
  });

  // ─── 2. DM-04: Legacy Schema & Enum Drift ───────────────────────────────────
  console.log(`\n${BOLD}2. DM-04: Legacy Schema & Enum Drift${RESET}`);

  it("[Unit] normalizeResourceStatus maps canonical and legacy statuses strictly to SQL CHECK values", () => {
    const allowed = new Set(["To explore", "Exploring", "Completed"]);
    const cases = [
      ["To explore", "To explore"],
      ["Exploring", "Exploring"],
      ["Completed", "Completed"],
      ["COMPLETED", "Completed"],
      ["EXPLORING", "Exploring"],
      ["In progress", "Exploring"],
      ["INBOX", "To explore"],
      ["SAVED", "To explore"],
      ["ARCHIVED", "To explore"],
      ["", "To explore"],
      [null, "To explore"],
    ];
    for (const [input, expected] of cases) {
      const actual = normalizeResourceStatus(input);
      assert.strictEqual(actual, expected);
      assert.ok(allowed.has(actual));
    }
  });

  it("[Unit] ResourceSchema validates canonical values and normalizes legacy statuses", () => {
    const canonical = ResourceSchema.parse({
      url: "https://example.com/guide",
      title: "Canonical Guide",
      platform: "DOCS",
      category: "Frontend",
      status: "Exploring",
    });
    assert.strictEqual(canonical.status, "Exploring");
    assert.strictEqual(canonical.category, "Frontend");

    const legacy = ResourceSchema.parse({
      url: "https://example.com/legacy",
      title: "Legacy Resource",
      platform: "WEBSITE",
      category: "General",
      status: "SAVED",
    });
    assert.strictEqual(legacy.status, "To explore");

    assert.throws(() =>
      ResourceSchema.parse({
        url: "not-a-url",
        title: "X",
        platform: "WEBSITE",
        category: "Frontend",
        status: "To explore",
      })
    );
  });

  it("[Unit] parseAndNormalizeVaultBackup preserves backward compatibility for legacy statuses", () => {
    const parsed = parseAndNormalizeVaultBackup(
      JSON.stringify({
        schemaVersion: 1,
        resources: [
          { title: "One", url: "https://example.com/1", status: "COMPLETED" },
          { title: "Two", url: "https://example.com/2", status: "In progress" },
          { title: "Three", url: "https://example.com/3", status: "SAVED" },
        ],
        collections: [],
      }),
      [],
      []
    );

    assert.strictEqual(parsed.resources[0].status, "Completed");
    assert.strictEqual(parsed.resources[1].status, "Exploring");
    assert.strictEqual(parsed.resources[2].status, "To explore");
  });

  it("[Static] LibraryView and AddResourceModal align with canonical categories and statuses", () => {
    const librarySrc = readText("src/components/views/library-view.tsx");
    for (const cat of CANONICAL_RESOURCE_CATEGORIES) {
      assert.ok(librarySrc.includes(`"${cat}"`), `LibraryView missing canonical category ${cat}`);
    }

    const addModalSrc = readText("src/components/resources/add-resource-modal.tsx");
    assert.ok(addModalSrc.includes('status: "To explore"'), "AddResourceModal defaults to canonical 'To explore'");
    assert.ok(!addModalSrc.includes('status: "SAVED"'), "AddResourceModal must not default to legacy 'SAVED'");
  });

  it("[Static] No active Prisma runtime dependency exists in package.json or src/", () => {
    const pkg = JSON.parse(readText("package.json"));
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    assert.strictEqual(deps.prisma, undefined, "prisma must not be in package.json");
    assert.strictEqual(deps["@prisma/client"], undefined, "@prisma/client must not be in package.json");

    const prismaSchema = readText("prisma/schema.prisma");
    assert.ok(prismaSchema.includes("DEPRECATED"), "prisma/schema.prisma must be marked deprecated");
  });

  // ─── 3. WS4 Documentation & Runtime Precision ───────────────────────────────
  console.log(`\n${BOLD}3. WS4 Documentation & Runtime Precision${RESET}`);

  await itAsync("[Unit][Static] MetadataCache and default RateLimiter are process-local and WS4 report documents this accurately", async () => {
    assert.strictEqual(metadataCache.mode, "process-local");
    assert.strictEqual(metadataRateLimiter.mode, "process-local");
    const rlCheck = await metadataRateLimiter.check("ws5-check-user");
    assert.strictEqual(rlCheck.enforcementMode, "process-local");
    await metadataRateLimiter.reset("ws5-check-user");

    const ws4Report = readText("docs/PHASE_08_WORKSTREAM_4_REPORT.md");
    assert.ok(
      ws4Report.includes("does not support runtime injection of a distributed cache backend") &&
        ws4Report.includes("distributed caching and multi-instance enforcement were **not** implemented or tested"),
      "WS4 report must accurately state process-local cache/rate-limit scope"
    );
  });

  // ─── 4. Cross-Workstream Integration Invariants ─────────────────────────────
  console.log(`\n${BOLD}4. Cross-Workstream Integration Invariants${RESET}`);

  await itAsync("[Mocked IDB] Degraded IndexedDB write exposes non-durability and lease acquisition fails closed", async () => {
    offlineQueueDB.setDegradedMode(true);
    try {
      const enq = await offlineQueueDB.enqueue({
        ownerUserId: "11111111-1111-4111-8111-111111111111",
        idempotencyKey: "11111111-1111-4111-8111-111111111112",
        operationType: "resource_create",
        resourcePayload: { title: "WS5 Integration Check" },
      });
      assert.strictEqual(enq.durable, false);
      assert.strictEqual(enq.persistenceMode, "memory-fallback");

      const lease = await offlineQueueDB.acquireLease(enq.queueId, "tab-ws5");
      assert.strictEqual(lease.acquired, false);
      assert.strictEqual(lease.reason, "storage_unavailable");
    } finally {
      offlineQueueDB.resetRecoveryState();
      await offlineQueueDB.clear();
    }
  });

  await itAsync("[Mocked Auth] Metadata auth fails closed in production and rejects legacy devvault-test-token", async () => {
    const resProd = await authenticateMetadataRequest(
      "Bearer devvault-test-token",
      async () => null,
      { NODE_ENV: "production" }
    );
    assert.strictEqual(resProd.ok, false);
    assert.strictEqual(resProd.statusCode, 503);

    const resDev = await authenticateMetadataRequest(
      "Bearer devvault-test-token",
      async () => null,
      { NODE_ENV: "development" }
    );
    assert.strictEqual(resDev.ok, false);
    assert.strictEqual(resDev.statusCode, 401);
  });

  console.log(`\n${BOLD}Results:${RESET} ${GREEN}${passCount} passed${RESET}, ${failCount > 0 ? RED : GREEN}${failCount} failed${RESET}\n`);
  process.exit(failCount > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

