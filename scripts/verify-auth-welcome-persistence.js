/**
 * DevVault — Account-Level Welcome Persistence Verification Suite
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

function loadTsModule(relPath, mocks = {}) {
  const filePath = path.resolve(__dirname, "..", relPath);
  const source = fs.readFileSync(filePath, "utf8");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });
  const mod = { exports: {} };
  const customRequire = (id) => {
    if (mocks[id]) return mocks[id];
    if (id.startsWith("@/")) {
      return loadTsModule(path.join("src", id.slice(2) + ".ts"), mocks);
    }
    if (id.startsWith("./") || id.startsWith("../")) {
      const target = path.resolve(path.dirname(filePath), id + ".ts");
      if (fs.existsSync(target)) {
        return loadTsModule(path.relative(path.resolve(__dirname, ".."), target), mocks);
      }
    }
    return require(id);
  };
  const wrapper = new Function("exports", "require", "module", transpiled.outputText);
  wrapper(mod.exports, customRequire, mod);
  return mod.exports;
}

// Mock localStorage in memory
const store = new Map();
global.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear(),
};

const firstVisit = loadTsModule("src/lib/auth/first-visit.ts", {
  "@/data/figmaResources": {},
});

const nowIso = new Date().toISOString();
const oldIso = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();

// 1. New user without welcomed_at -> needsWelcome is true
store.clear();
assert.equal(
  firstVisit.needsWelcome({ id: "u1", created_at: nowIso, user_metadata: { full_name: "Ada" } }),
  true,
  "New user without welcomed_at needs welcome"
);
console.log("  PASS: New user without welcomed_at");

// 2. Existing user with valid welcomed_at (even with empty localStorage) -> false
store.clear();
assert.equal(
  firstVisit.needsWelcome({
    id: "u1",
    created_at: nowIso,
    user_metadata: { full_name: "Ada", welcomed_at: nowIso },
  }),
  false,
  "Fresh browser context with welcomed_at skips welcome"
);
console.log("  PASS: Fresh browser context with account welcomed_at skips welcome");

// 3. Invalid welcomed_at falls back to 24h + localStorage rules
store.clear();
assert.equal(
  firstVisit.needsWelcome({
    id: "u1",
    created_at: nowIso,
    user_metadata: { welcomed_at: "not-a-date" },
  }),
  true,
  "Invalid welcomed_at falls back to first-visit rules"
);
assert.equal(
  firstVisit.needsWelcome({
    id: "u2",
    created_at: oldIso,
    user_metadata: {},
  }),
  false,
  "Account older than 24h without welcomed_at does not receive welcome"
);
console.log("  PASS: Invalid welcomed_at and >24h fallback rules");

// 4. Local cache present when account metadata missing -> false
store.clear();
firstVisit.markWelcomed("u3");
assert.equal(
  firstVisit.needsWelcome({ id: "u3", created_at: nowIso, user_metadata: {} }),
  false,
  "Local cache suppresses welcome when metadata missing"
);
console.log("  PASS: Local cache present when metadata missing");

// 5. Metadata merge preserves existing user_metadata
const merged = firstVisit.buildWelcomedUserMetadata(
  { full_name: "Ada", avatar_url: "https://example.test/a.png", provider: "github" },
  "2026-12-26T00:00:00.000Z"
);
assert.equal(merged.full_name, "Ada");
assert.equal(merged.avatar_url, "https://example.test/a.png");
assert.equal(merged.provider, "github");
assert.equal(merged.welcomed_at, "2026-12-26T00:00:00.000Z");
console.log("  PASS: Metadata merge preserves existing user_metadata");

// 6. Failed updateUser does NOT mark localStorage
store.clear();
let shouldFailUpdate = true;
const mockSupabase = {
  auth: {
    getUser: async () => ({
      data: { user: { id: "u4", created_at: nowIso, user_metadata: { full_name: "Grace" } } },
      error: null,
    }),
    updateUser: async ({ data }) => {
      if (shouldFailUpdate) return { data: { user: null }, error: new Error("Network failure") };
      return {
        data: { user: { id: "u4", created_at: nowIso, user_metadata: data } },
        error: null,
      };
    },
  },
};

const { authService } = loadTsModule("src/services/auth-service.ts", {
  "@/lib/supabase/client": {
    getBrowserSupabase: () => mockSupabase,
    isSupabaseConfigured: () => true,
  },
  "@/lib/auth/first-visit": firstVisit,
});

(async () => {
  let threw = false;
  try {
    await authService.markWelcomeCompleted();
  } catch {
    threw = true;
  }
  assert.equal(threw, true, "Failed updateUser must reject");
  assert.equal(store.has("devvault-welcomed:u4"), false, "Failed persistence must NOT set localStorage");
  console.log("  PASS: Failed metadata update does not falsely mark completion");

  shouldFailUpdate = false;
  const updated = await authService.markWelcomeCompleted();
  assert.ok(updated.user_metadata.welcomed_at, "Successful update sets welcomed_at");
  assert.equal(updated.user_metadata.full_name, "Grace", "Existing metadata preserved");
  assert.equal(store.has("devvault-welcomed:u4"), true, "Local cache updated after server success");
  console.log("  PASS: Successful markWelcomeCompleted persists metadata and local cache");

  // 7. Static check: page.tsx suppresses welcome after recovery completion
  const pageSrc = fs.readFileSync(path.resolve(__dirname, "../src/app/page.tsx"), "utf8");
  assert.ok(
    pageSrc.includes("shouldSuppressWelcomeForRecovery(recoveryStateRef.current"),
    "page.tsx guards welcome after recovery"
  );
  console.log("  PASS: Recovery welcome suppression contract present in page.tsx");

  console.log("\nWelcome Persistence Verification Complete: 7/7 passed");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
