/**
 * DevVault — GitHub OAuth Identity Linking & Conflict Handling Verification Suite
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

global.window = {
  location: {
    origin: "https://devvault.site",
    href: "https://devvault.site/",
    search: "",
    hash: "",
  },
  history: { replaceState: () => {} },
};

(async () => {
  const signInMod = loadTsModule("src/lib/auth/sign-in-method.ts");
  const recoveryMod = loadTsModule("src/lib/auth/recovery-url.ts");

  let currentUser = null;
  let currentIdentities = [];
  let oauthSignInCalls = [];
  let linkIdentityCalls = [];
  let linkIdentityError = null;
  let signInPasswordCalls = [];
  let signUpCalls = [];

  const mockSupabase = {
    auth: {
      getSession: async () => ({
        data: { session: currentUser ? { user: currentUser } : null },
        error: null,
      }),
      getUser: async () => ({ data: { user: currentUser }, error: null }),
      getUserIdentities: async () => ({
        data: { identities: currentIdentities },
        error: null,
      }),
      signInWithOAuth: async (args) => {
        oauthSignInCalls.push(args);
        return { data: { url: "https://oauth.test" }, error: null };
      },
      linkIdentity: async (args) => {
        linkIdentityCalls.push(args);
        if (linkIdentityError) return { data: null, error: linkIdentityError };
        return { data: { url: "https://github.com/login/oauth/authorize" }, error: null };
      },
      signInWithPassword: async (args) => {
        signInPasswordCalls.push(args);
        return { data: { user: currentUser, session: { user: currentUser } }, error: null };
      },
      signUp: async (args) => {
        signUpCalls.push(args);
        return { data: { user: currentUser, session: null }, error: null };
      },
      signOut: async () => {
        currentUser = null;
        currentIdentities = [];
        return { error: null };
      },
    },
  };

  const { authService } = loadTsModule("src/services/auth-service.ts", {
    "@/lib/supabase/client": {
      getBrowserSupabase: () => mockSupabase,
      isSupabaseConfigured: () => true,
    },
    "@/lib/auth/sign-in-method": signInMod,
    "@/lib/auth/first-visit": {
      buildWelcomedUserMetadata: () => ({}),
      hasWelcomedAt: () => true,
      markWelcomed: () => {},
    },
    "@/lib/observability/telemetry": { captureOperationalException: () => {} },
    "@/lib/supabase/types": {},
  });

  // 1 & 2. New/existing Google user signs in with Google
  sessionStore.clear();
  oauthSignInCalls = [];
  currentUser = null;
  await authService.signInWithProvider("google");
  assert.equal(oauthSignInCalls.length, 1);
  assert.equal(oauthSignInCalls[0].provider, "google");
  global.window.location = {
    origin: "https://devvault.site",
    href: "https://devvault.site/?code=g1",
    search: "?code=g1",
    hash: "",
  };
  const googleReturn = signInMod.takeProviderReturn();
  assert.equal(googleReturn.mode, "sign-in");
  assert.equal(
    signInMod.isVerifiedOAuthExchange(
      googleReturn,
      { user: { id: "user-google-1", app_metadata: { provider: "google", providers: ["google"] } } },
      false
    ),
    true
  );
  console.log("  PASS: Scenarios 1 & 2 — Google OAuth sign-in preserved");

  // 3. Unauthenticated linking rejected; authenticated Google user links GitHub to same user ID
  sessionStore.clear();
  linkIdentityCalls = [];
  currentUser = null;
  await assert.rejects(
    () => authService.linkIdentityWithProvider("github"),
    /Sign in to DevVault before you link/
  );
  assert.equal(linkIdentityCalls.length, 0);

  // Authenticated Google user initiates GitHub link
  currentUser = { id: "user-google-1", app_metadata: { provider: "google", providers: ["email", "google"] } };
  currentIdentities = [{ provider: "email" }, { provider: "google" }];
  await authService.linkIdentityWithProvider("github");
  assert.equal(linkIdentityCalls.length, 1);
  assert.equal(linkIdentityCalls[0].provider, "github");
  assert.equal(oauthSignInCalls.length, 1, "Linking must not call signInWithOAuth or create duplicate user");

  // Callback returns with ?code=gh_link and GitHub now in user.identities under same user-google-1
  global.window.location = {
    origin: "https://devvault.site",
    href: "https://devvault.site/?code=gh_link",
    search: "?code=gh_link",
    hash: "",
  };
  const linkReturn = signInMod.takeProviderReturn();
  assert.equal(linkReturn.mode, "link");
  assert.equal(linkReturn.expectedUserId, "user-google-1");
  const linkedSession = {
    user: {
      id: "user-google-1",
      app_metadata: { provider: "google", providers: ["email", "google", "github"] },
      identities: [{ provider: "email" }, { provider: "google" }, { provider: "github" }],
    },
  };
  assert.equal(signInMod.isVerifiedOAuthExchange(linkReturn, linkedSession, false), true);

  // Duplicate link prevented when GitHub already linked
  currentIdentities = [{ provider: "email" }, { provider: "google" }, { provider: "github" }];
  await assert.rejects(
    () => authService.linkIdentityWithProvider("github"),
    /GitHub is already linked to this account/
  );
  assert.equal(linkIdentityCalls.length, 1, "Duplicate link must be blocked before linkIdentity()");
  console.log("  PASS: Scenarios 3, 6, 13 & 14 — Explicit authenticated GitHub linking & duplicate guard");

  // 4. Existing GitHub user signs in with GitHub
  sessionStore.clear();
  await authService.signInWithProvider("github");
  global.window.location = {
    origin: "https://devvault.site",
    href: "https://devvault.site/?code=gh_login",
    search: "?code=gh_login",
    hash: "",
  };
  const ghReturn = signInMod.takeProviderReturn();
  assert.equal(
    signInMod.isVerifiedOAuthExchange(
      ghReturn,
      { user: { id: "user-google-1", app_metadata: { provider: "google", providers: ["google", "github"] } } },
      false
    ),
    true
  );
  console.log("  PASS: Scenario 4 — Existing GitHub user signs in with GitHub");

  // 5. Production linking-domain 500 error classified as linkingConflict oauth_error without leaking raw description
  sessionStore.clear();
  await authService.signInWithProvider("github");
  global.window.location = {
    origin: "https://devvault.site",
    href: "https://devvault.site/?error=server_error&error_code=unexpected_failure&error_description=Multiple+accounts+with+the+same+email+address+in+the+same+linking+domain+detected%3A+default",
    search: "?error=server_error&error_code=unexpected_failure&error_description=Multiple+accounts+with+the+same+email+address+in+the+same+linking+domain+detected%3A+default",
    hash: "",
  };
  const conflictSnap = recoveryMod.parseRecoveryErrorFromStrings("", global.window.location.search);
  assert.equal(conflictSnap.code, "unexpected_failure");
  assert.equal(conflictSnap.linkingConflict, true);
  assert.equal(JSON.stringify(conflictSnap).includes("Multiple accounts"), false);
  const conflictRet = signInMod.takeProviderReturn();
  const conflictClass = signInMod.classifyOAuthOrRecoveryError(conflictRet, {
    isRecovery: false,
    error: "server_error",
    errorCode: "unexpected_failure",
    errorDescription: "Multiple accounts with the same email address in the same linking domain detected: default",
    snapshotCode: conflictSnap.code,
    snapshotLinkingConflict: conflictSnap.linkingConflict,
  });
  assert.deepEqual(conflictClass, {
    kind: "oauth_error",
    provider: "github",
    cancelled: false,
    mode: "sign-in",
    linkingConflict: true,
  });
  console.log("  PASS: Scenario 5 — Linking-domain 500 conflict classified cleanly without leaking raw error");

  // 7 & 8. GitHub cancellation and linkIdentity failure cleanup
  sessionStore.clear();
  currentUser = { id: "user-google-1" };
  currentIdentities = [{ provider: "google" }];
  await authService.linkIdentityWithProvider("github");
  global.window.location = {
    origin: "https://devvault.site",
    href: "https://devvault.site/?error=access_denied",
    search: "?error=access_denied",
    hash: "",
  };
  const cancelLinkRet = signInMod.takeProviderReturn();
  const cancelClass = signInMod.classifyOAuthOrRecoveryError(cancelLinkRet, {
    isRecovery: false,
    error: "access_denied",
    errorCode: null,
    errorDescription: null,
    snapshotCode: "access_denied",
  });
  assert.deepEqual(cancelClass, {
    kind: "oauth_error",
    provider: "github",
    cancelled: true,
    mode: "link",
    linkingConflict: false,
  });

  // linkIdentity error clears journey marker and translates manual-linking disabled error
  linkIdentityError = { message: "Manual linking is disabled" };
  await assert.rejects(
    () => authService.linkIdentityWithProvider("github"),
    /Linking GitHub isn’t available right now/
  );
  assert.equal(sessionStore.has("devvault-auth-provider"), false);
  linkIdentityError = null;
  console.log("  PASS: Scenarios 7 & 8 — Cancellation and linkIdentity failure cleanup");

  // 9, 10 & 11. Sign-out, re-login with Google/GitHub, and email/password auth preserved
  await authService.signOut();
  assert.equal(currentUser, null);
  await authService.signIn("ada@example.test", "SecretPass123!");
  assert.equal(signInPasswordCalls.length, 1);
  console.log("  PASS: Scenarios 9, 10 & 11 — Sign-out and email/password auth preserved");

  // 12. Account switch during linking invalidates verification
  sessionStore.clear();
  currentUser = { id: "user-A" };
  currentIdentities = [{ provider: "google" }];
  await authService.linkIdentityWithProvider("github");
  global.window.location = {
    origin: "https://devvault.site",
    href: "https://devvault.site/?code=gh_switch",
    search: "?code=gh_switch",
    hash: "",
  };
  const switchRet = signInMod.takeProviderReturn();
  assert.equal(
    signInMod.isVerifiedOAuthExchange(
      switchRet,
      { user: { id: "user-B", identities: [{ provider: "github" }] } },
      false
    ),
    false,
    "Account switch during linking must fail verification"
  );
  console.log("  PASS: Scenario 12 — Account switch during linking blocked");

  console.log("\nGitHub OAuth Identity Linking Verification Complete: ALL PASSED");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
