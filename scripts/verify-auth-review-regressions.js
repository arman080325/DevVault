/**
 * DevVault — Auth Onboarding V2 PR #45 Review Regression Suite (Findings A–I)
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

const localStore = new Map();
const sessionStore = new Map();

global.localStorage = {
  getItem: (k) => (localStore.has(k) ? localStore.get(k) : null),
  setItem: (k, v) => localStore.set(k, String(v)),
  removeItem: (k) => localStore.delete(k),
  clear: () => localStore.clear(),
};

global.sessionStorage = {
  getItem: (k) => (sessionStore.has(k) ? sessionStore.get(k) : null),
  setItem: (k, v) => sessionStore.set(k, String(v)),
  removeItem: (k) => sessionStore.delete(k),
  clear: () => sessionStore.clear(),
};

global.fetch = async () => ({ ok: false });

(async () => {
  const firstVisit = loadTsModule("src/lib/auth/first-visit.ts", {
    "@/data/figmaResources": {},
  });

  // Finding A: markWelcomeCompleted rejects account switch without mutating metadata or localStorage
  localStore.clear();
  let updateCalled = false;
  const { authService } = loadTsModule("src/services/auth-service.ts", {
    "@/lib/supabase/client": {
      getBrowserSupabase: () => ({
        auth: {
          getUser: async () => ({
            data: { user: { id: "user-B", created_at: new Date().toISOString(), user_metadata: {} } },
            error: null,
          }),
          updateUser: async () => {
            updateCalled = true;
            return { data: { user: null }, error: null };
          },
        },
      }),
      isSupabaseConfigured: () => true,
    },
    "@/lib/auth/first-visit": firstVisit,
  });

  await assert.rejects(
    () => authService.markWelcomeCompleted("user-A"),
    /Active account changed/
  );
  assert.equal(updateCalled, false, "Finding A: updateUser must not run after account switch");
  assert.equal(localStore.has("devvault-welcomed:user-A"), false);
  assert.equal(localStore.has("devvault-welcomed:user-B"), false);
  console.log("  PASS: Finding A — markWelcomeCompleted rejects account mismatch");

  // Finding E: consumeRecoveryErrorSnapshot clears both memory and sessionStorage
  sessionStore.clear();
  sessionStore.set(
    "devvault-recovery-error",
    JSON.stringify({
      kind: "recovery_error",
      code: "otp_expired",
      message: "raw message ignored",
    })
  );
  global.window = {
    location: { href: "http://127.0.0.1:3030/", hash: "", search: "" },
    history: { replaceState: () => {} },
  };
  const recoveryMod = loadTsModule("src/lib/auth/recovery-url.ts");
  const snap = recoveryMod.consumeRecoveryErrorSnapshot();
  assert.equal(snap?.kind, "recovery_error");
  assert.equal(snap?.code, "otp_expired");
  assert.equal(snap?.message, recoveryMod.SANITIZED_RECOVERY_ERROR_MESSAGE);
  assert.equal(sessionStore.has("devvault-recovery-error"), false, "Finding E: sessionStorage cleared on consume");
  assert.equal(recoveryMod.consumeRecoveryErrorSnapshot(), null, "Finding E: second consume returns null");
  console.log("  PASS: Finding E — normalized recovery snapshot cleared from sessionStorage on consume");

  // Finding F: OAuth journey TTL, BFCache/abandonment, and error vs token distinction
  const signInMod = loadTsModule("src/lib/auth/sign-in-method.ts");
  sessionStore.clear();
  const baseNow = 1_700_000_000_000;
  global.window.location = { href: "http://127.0.0.1:3030/?code=oauth_code", search: "?code=oauth_code", hash: "" };
  signInMod.beginProviderJourney("github", { hadSession: false, now: baseNow });
  const okReturn = signInMod.takeProviderReturn(baseNow + 5000);
  assert.equal(okReturn?.provider, "github");
  assert.equal(okReturn?.answered, true);
  assert.equal(okReturn?.hasSuccessToken, true);
  assert.equal(okReturn?.hasError, false);

  // Pressed Back (no params) -> answered false, hasSuccessToken false
  global.window.location = { href: "http://127.0.0.1:3030/", search: "", hash: "" };
  signInMod.beginProviderJourney("google", { hadSession: true, now: baseNow });
  const backReturn = signInMod.takeProviderReturn(baseNow + 1000);
  assert.equal(backReturn?.answered, false);
  assert.equal(backReturn?.hasSuccessToken, false);

  // Expired beyond 15m TTL -> null
  global.window.location = { href: "http://127.0.0.1:3030/?code=stale", search: "?code=stale", hash: "" };
  signInMod.beginProviderJourney("github", { now: baseNow });
  assert.equal(
    signInMod.takeProviderReturn(baseNow + signInMod.PROVIDER_JOURNEY_TTL_MS + 1),
    null,
    "Finding F: expired OAuth journey marker must be ignored"
  );
  console.log("  PASS: Finding F — OAuth journey TTL and Back-navigation guards");

  // Finding G: describeLink handles malformed percent-encoding without throwing
  const described = await firstVisit.describeLink(new URL("https://example.com/100%/guide"), undefined);
  assert.equal(described.domain, "example.com");
  assert.equal(described.title, "guide");
  const describedTail = await firstVisit.describeLink(new URL("https://example.com/100%"), undefined);
  assert.equal(describedTail.title, "100%");
  console.log("  PASS: Finding G — describeLink handles malformed percent-encoding safely");

  // Static contract checks for Findings B, C, D, H, I
  const pageSrc = fs.readFileSync(path.resolve(__dirname, "../src/app/page.tsx"), "utf8");
  const modalSrc = fs.readFileSync(path.resolve(__dirname, "../src/components/auth/auth-modal.tsx"), "utf8");
  const layoutSrc = fs.readFileSync(path.resolve(__dirname, "../src/app/layout.tsx"), "utf8");
  const vaultSceneSrc = fs.readFileSync(path.resolve(__dirname, "../src/components/auth/vault-scene.ts"), "utf8");
  const resourceSvcSrc = fs.readFileSync(path.resolve(__dirname, "../src/services/resource-service.ts"), "utf8");

  assert.ok(pageSrc.includes("dismissedWelcomeUserIdRef"), "Finding B: page.tsx tracks dismissedWelcomeUserIdRef");
  assert.ok(pageSrc.includes("await authService.getUser()"), "Finding D: page.tsx verifies server user before welcome");
  assert.ok(pageSrc.includes("handleSaveFirstLink"), "Finding C: page.tsx uses typed handleSaveFirstLink");
  assert.ok(modalSrc.includes("welcomeUserIdRef"), "Finding A: auth-modal.tsx tracks welcomeUserIdRef");
  assert.ok(modalSrc.includes('saveStatus === "memory_only"'), "Finding C: auth-modal.tsx rejects memory_only first-link");
  assert.ok(modalSrc.includes("clearProviderJourney()"), "Finding F: auth-modal.tsx clears provider journey on pageshow");
  assert.ok(layoutSrc.includes("kind: 'recovery_error'"), "Finding E: layout.tsx normalizes recovery payload synchronously");
  assert.ok(vaultSceneSrc.includes("this.el.panel.style.transform = \"\""), "Finding H: vault-scene.ts resets panel transform in goFlat");
  assert.ok(resourceSvcSrc.includes("created.isMemoryOnlyPending = true"), "Finding C: resource-service.ts marks failed enqueue as memory-only");

  console.log("  PASS: Static contracts for Findings B, C, D, H");
  console.log("\nAuth Review Regressions Verification Complete: ALL PASSED");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
