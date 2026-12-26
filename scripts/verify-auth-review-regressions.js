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

  // =========================================================================
  // Phase 1.10 Behavioral Regression Suites
  // =========================================================================

  // 1. Recovery state isolation across account switches & sign-out
  {
    let state = recoveryMod.createAccountRecoveryState();
    // Account A enters recovery
    state = recoveryMod.beginAccountRecovery(state, "user-A");
    assert.equal(recoveryMod.shouldSuppressWelcomeForRecovery(state, "user-A"), true);
    assert.equal(recoveryMod.shouldSuppressWelcomeForRecovery(state, "user-B"), false);

    // Account B signs in without page remount -> invalidates Account A recovery, does NOT suppress Account B
    state = recoveryMod.reconcileAccountRecovery(state, "user-B");
    assert.equal(state.activeUserId, null);
    assert.equal(state.completedUserId, null);
    assert.equal(recoveryMod.shouldSuppressWelcomeForRecovery(state, "user-B"), false);

    // Account A enters recovery, then signs out unfinished -> cleared
    state = recoveryMod.beginAccountRecovery(state, "user-A");
    state = recoveryMod.reconcileAccountRecovery(state, null);
    assert.deepEqual(state, { activeUserId: null, completedUserId: null });

    // Account A enters recovery, Account B USER_UPDATED cannot complete A's recovery
    state = recoveryMod.beginAccountRecovery(state, "user-A");
    state = recoveryMod.completeAccountRecovery(state, "user-B");
    assert.equal(state.activeUserId, "user-A");
    assert.equal(state.completedUserId, null);

    // Original Account A completes recovery -> suppresses A welcome, not B
    state = recoveryMod.completeAccountRecovery(state, "user-A");
    assert.equal(state.activeUserId, null);
    assert.equal(state.completedUserId, "user-A");
    assert.equal(recoveryMod.shouldSuppressWelcomeForRecovery(state, "user-A"), true);
    assert.equal(recoveryMod.shouldSuppressWelcomeForRecovery(state, "user-B"), false);
  }
  console.log("  PASS: Phase 1.10 — Recovery state isolation across account switches and sign-out");

  // 2. Google & GitHub OAuth callback verification + journey expiry
  {
    const t0 = 1_700_000_000_000;

    // 2a. Existing session restoration (no callback params) must NOT count as OAuth exchange
    sessionStore.clear();
    global.window.location = { href: "http://127.0.0.1:3030/", search: "", hash: "" };
    signInMod.beginProviderJourney("google", { hadSession: true, now: t0 });
    const restored = signInMod.takeProviderReturn(t0 + 1000);
    assert.equal(
      signInMod.isVerifiedOAuthExchange(restored, { user: { app_metadata: { provider: "google" } } }, false),
      false,
      "Restored session without callback params must not confirm Google OAuth"
    );

    // 2b. Unrelated SIGNED_IN / Back navigation (answered=false, hasSuccessToken=false)
    assert.equal(
      signInMod.isVerifiedOAuthExchange(
        { provider: "google", answered: false, hasError: false, hasSuccessToken: false, hadSession: false, expired: false },
        { user: { app_metadata: { provider: "google" } } },
        false
      ),
      false
    );

    // 2c. Genuine Google callback (?code=...) with Google session
    sessionStore.clear();
    global.window.location = { href: "http://127.0.0.1:3030/?code=g_code", search: "?code=g_code", hash: "" };
    signInMod.beginProviderJourney("google", { hadSession: false, now: t0 });
    const googleRet = signInMod.takeProviderReturn(t0 + 2000);
    assert.equal(
      signInMod.isVerifiedOAuthExchange(googleRet, { user: { app_metadata: { provider: "google" } } }, false),
      true
    );
    // Provider mismatch (github session on google return) must fail
    assert.equal(
      signInMod.isVerifiedOAuthExchange(googleRet, { user: { app_metadata: { provider: "github" } } }, false),
      false
    );

    // 2d. Genuine GitHub callback still works
    sessionStore.clear();
    global.window.location = { href: "http://127.0.0.1:3030/?code=gh_code", search: "?code=gh_code", hash: "" };
    signInMod.beginProviderJourney("github", { hadSession: false, now: t0 });
    const ghRet = signInMod.takeProviderReturn(t0 + 2000);
    assert.equal(
      signInMod.isVerifiedOAuthExchange(ghRet, { user: { app_metadata: { provider: "github" } } }, false),
      true
    );

    // 2e. Cancellation immediately before expiry vs after expiry
    sessionStore.clear();
    global.window.location = { href: "http://127.0.0.1:3030/?error=access_denied", search: "?error=access_denied", hash: "" };
    signInMod.beginProviderJourney("google", { now: t0 });
    const beforeExpiry = signInMod.takeProviderReturn(t0 + signInMod.PROVIDER_JOURNEY_TTL_MS);
    assert.equal(beforeExpiry?.expired, false);
    assert.equal(
      signInMod.classifyOAuthOrRecoveryError(beforeExpiry, {
        isRecovery: false, error: "access_denied", errorCode: null, errorDescription: null, snapshotCode: null,
      }).kind,
      "oauth_error"
    );

    signInMod.beginProviderJourney("google", { now: t0 });
    const afterExpiryCancel = signInMod.takeProviderReturn(t0 + signInMod.PROVIDER_JOURNEY_TTL_MS + 1);
    assert.equal(afterExpiryCancel?.expired, true);
    assert.equal(afterExpiryCancel?.hasSuccessToken, false);
    assert.equal(
      signInMod.classifyOAuthOrRecoveryError(afterExpiryCancel, {
        isRecovery: false, error: "access_denied", errorCode: null, errorDescription: null, snapshotCode: null,
      }).kind,
      "oauth_error",
      "Delayed access_denied must still classify as OAuth cancellation"
    );
    // Repeated consumption returns null
    assert.equal(signInMod.takeProviderReturn(t0 + 1000), null);

    // 2f. Expired provider journey followed by genuine otp_expired recovery error -> recovery_error
    global.window.location = {
      href: "http://127.0.0.1:3030/#error=access_denied&error_code=otp_expired",
      search: "",
      hash: "#error=access_denied&error_code=otp_expired",
    };
    signInMod.beginProviderJourney("google", { now: t0 });
    const staleWithRecovery = signInMod.takeProviderReturn(t0 + signInMod.PROVIDER_JOURNEY_TTL_MS + 1000);
    assert.equal(
      signInMod.classifyOAuthOrRecoveryError(staleWithRecovery, {
        isRecovery: false,
        error: "access_denied",
        errorCode: "otp_expired",
        errorDescription: null,
        snapshotCode: "otp_expired",
      }).kind,
      "recovery_error"
    );
  }
  console.log("  PASS: Phase 1.10 — OAuth callback verification and journey expiry");

  // 3. WebGL animation cancellation (VaultScene.swap + goFlat)
  {
    const makeAbortError = () => {
      const err = new Error("The user aborted a request.");
      err.name = "AbortError";
      return err;
    };
    global.document = { documentElement: { classList: { contains: () => false } } };
    global.ResizeObserver = class {
      observe() {}
      disconnect() {}
    };
    global.requestAnimationFrame = () => 1;
    global.cancelAnimationFrame = () => {};
    global.performance = { now: () => 0 };
    global.window = {
      ...global.window,
      innerWidth: 1200,
      innerHeight: 800,
      devicePixelRatio: 1,
      addEventListener: () => {},
      setTimeout: () => 1,
    };

    const { VaultScene } = loadTsModule("src/components/auth/vault-scene.ts");

    const createHarness = () => {
      const listeners = {};
      const activeAnims = [];
      const animQueue = [];
      const panel = {
        offsetHeight: 300,
        style: { transform: "translate3d(10px, 0, 0)", opacity: "1" },
        getAnimations: () => [...activeAnims],
        animate: () => {
          let resolveFin, rejectFin;
          const finished = new Promise((res, rej) => {
            resolveFin = res;
            rejectFin = rej;
          });
          const anim = {
            finished,
            resolve: () => resolveFin(),
            cancel: () => rejectFin(makeAbortError()),
            rejectWith: (e) => rejectFin(e),
          };
          activeAnims.push(anim);
          animQueue.push(anim);
          return anim;
        },
      };
      const fakeGl = new Proxy(
        {
          VERTEX_SHADER: 1,
          FRAGMENT_SHADER: 2,
          LINK_STATUS: 3,
          ARRAY_BUFFER: 4,
          STATIC_DRAW: 5,
          FLOAT: 6,
          TRIANGLE_STRIP: 11,
          createProgram: () => ({}),
          createShader: () => ({}),
          getProgramParameter: () => true,
          createBuffer: () => ({}),
          getAttribLocation: () => 0,
          getUniformLocation: () => ({}),
        },
        {
          get(target, prop) {
            if (prop in target) return target[prop];
            return () => {};
          },
        }
      );
      const canvas = {
        width: 0,
        height: 0,
        isConnected: true,
        getContext: () => fakeGl,
        addEventListener: (ev, cb) => {
          listeners[ev] = cb;
        },
      };
      const root = {
        clientWidth: 1200,
        clientHeight: 800,
        dataset: {},
        style: { setProperty: () => {} },
        querySelectorAll: () => [],
      };
      const scene = new VaultScene({ root, canvas, panel }, false);
      return { scene, panel, root, animQueue, triggerContextLoss: () => listeners.webglcontextlost?.() };
    };

    // 3a. Context loss during first swap fade -> AbortError handled, change() runs once, transform cleared
    {
      const { scene, panel, animQueue, triggerContextLoss } = createHarness();
      let changeCount = 0;
      const swapPromise = scene.swap(() => {
        changeCount += 1;
      });
      triggerContextLoss();
      await swapPromise;
      assert.equal(changeCount, 1, "change() must run exactly once on AbortError");
      assert.equal(panel.style.transform, "", "goFlat must clear stale transform");
      assert.equal(panel.style.opacity, "1", "swap must restore panel opacity");
      assert.equal(animQueue.length, 1, "fade-in must not start after context loss");
    }

    // 3b. Context loss during subsequent fade-in + followed by another swap
    {
      const { scene, panel, animQueue, triggerContextLoss } = createHarness();
      let count1 = 0;
      const p1 = scene.swap(() => {
        count1 += 1;
      });
      animQueue[0].resolve();
      await p1;
      assert.equal(count1, 1);
      // Cancel fade-in via context loss
      triggerContextLoss();
      let count2 = 0;
      const p2 = scene.swap(() => {
        count2 += 1;
      });
      animQueue[2].resolve();
      await p2;
      assert.equal(count2, 1);
      assert.equal(panel.style.opacity, "1");
    }

    // 3c. Non-AbortError programming error is NOT swallowed
    {
      const { scene, animQueue } = createHarness();
      let count = 0;
      const p = scene.swap(() => {
        count += 1;
      });
      animQueue[0].rejectWith(new TypeError("Unexpected failure"));
      await assert.rejects(() => p, /Unexpected failure/);
      assert.equal(count, 0);
    }
  }
  console.log("  PASS: Phase 1.10 — WebGL animation cancellation and fallback");

  console.log("\nAuth Review Regressions Verification Complete: ALL PASSED");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
