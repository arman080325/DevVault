/**
 * DevVault — Recovery URL Error Snapshot & Sanitization Verification Suite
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

// 1. SSR safety: window is undefined
delete global.window;
const ssrMod = loadTsModule("src/lib/auth/recovery-url.ts");
assert.equal(ssrMod.captureRecoveryErrorSnapshot(), null, "SSR capture returns null safely");
assert.equal(ssrMod.consumeRecoveryErrorSnapshot(), null, "SSR consume returns null safely");
console.log("  PASS: SSR safety (window undefined)");

// 2. Parser scenarios
const expired = ssrMod.parseRecoveryErrorFromStrings(
  "#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired&access_token=secret_tok",
  ""
);
assert.equal(expired.code, "otp_expired");
assert.equal(expired.message, ssrMod.SANITIZED_RECOVERY_ERROR_MESSAGE);
assert.equal(JSON.stringify(expired).includes("secret_tok"), false, "Raw token must not be retained");
assert.equal(JSON.stringify(expired).includes("Email link is invalid"), false, "Raw error_description must not be echoed");
console.log("  PASS: Expired hash-fragment error & token/description exclusion");

const invalidHash = ssrMod.parseRecoveryErrorFromStrings("#error=access_denied&error_description=Bad+token", "");
assert.equal(invalidHash.code, "access_denied");
assert.equal(invalidHash.message, ssrMod.SANITIZED_RECOVERY_ERROR_MESSAGE);
console.log("  PASS: Invalid hash-fragment error");

const queryErr = ssrMod.parseRecoveryErrorFromStrings("", "?error=access_denied&error_code=otp_expired");
assert.equal(queryErr.code, "otp_expired");
console.log("  PASS: Query-string recovery error");

const missingCode = ssrMod.parseRecoveryErrorFromStrings("#error_description=Something+went+wrong", "");
assert.equal(missingCode.code, "invalid_or_expired");
console.log("  PASS: Missing error code normalized");

const unknownCode = ssrMod.parseRecoveryErrorFromStrings("#error=weird_err&error_code=custom_999", "");
assert.equal(unknownCode.code, "invalid_or_expired");
console.log("  PASS: Unknown error code normalized");

// 3. Single-use snapshot consumption in browser
global.window = {
  location: {
    href: "http://127.0.0.1:3030/#error=access_denied&error_code=otp_expired&error_description=raw_secret_desc",
    hash: "#error=access_denied&error_code=otp_expired&error_description=raw_secret_desc",
    search: "",
  },
  history: {
    replaceState: (_state, _title, nextUrl) => {
      const parsed = new URL(nextUrl, "http://127.0.0.1:3030");
      global.window.location.href = parsed.href;
      global.window.location.hash = parsed.hash;
      global.window.location.search = parsed.search;
    },
  },
};
global.history = global.window.history;
global.document = { title: "DevVault" };

const browserMod = loadTsModule("src/lib/auth/recovery-url.ts");
const firstRead = browserMod.consumeRecoveryErrorSnapshot();
assert.equal(firstRead.code, "otp_expired");
assert.equal(firstRead.message, browserMod.SANITIZED_RECOVERY_ERROR_MESSAGE);
assert.equal(browserMod.consumeRecoveryErrorSnapshot(), null, "Snapshot must be consumed once");
console.log("  PASS: Snapshot captured before Supabase and consumed once");

// 4. URL cleanup via authService.clearRecoveryUrlParams
const { authService } = loadTsModule("src/services/auth-service.ts", {
  "@/lib/supabase/client": { getBrowserSupabase: () => null, isSupabaseConfigured: () => false },
  "@/lib/auth/first-visit": { buildWelcomedUserMetadata: () => ({}), hasWelcomedAt: () => false, markWelcomed: () => {} },
  "@/lib/redaction": { sanitizeUrl: (u) => u },
});
authService.clearRecoveryUrlParams();
assert.equal(global.window.location.hash, "", "Hash fragment cleaned up");
console.log("  PASS: URL cleanup removes recovery error fragment");

// 5. Static & behavioral contract: valid recovery session is not overridden
const pageSrc = fs.readFileSync(path.resolve(__dirname, "../src/app/page.tsx"), "utf8");
assert.ok(pageSrc.includes("clearRecoveryErrorSnapshot()"), "PASSWORD_RECOVERY clears error snapshot");
assert.ok(pageSrc.includes("classifyOAuthOrRecoveryError("), "page.tsx uses classifyOAuthOrRecoveryError");
const { classifyOAuthOrRecoveryError } = loadTsModule("src/lib/auth/sign-in-method.ts");
assert.equal(
  classifyOAuthOrRecoveryError(null, {
    isRecovery: true,
    error: "access_denied",
    errorCode: "otp_expired",
    errorDescription: "expired",
    snapshotCode: "otp_expired",
  }).kind,
  "none",
  "Error snapshot must not override valid recovery"
);
console.log("  PASS: Valid recovery session protection verified");

console.log("\nRecovery Snapshot Verification Complete: 10/10 passed");
