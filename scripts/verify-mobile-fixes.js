/**
 * Phone bugs found in beta testing (issues 17, 20, 23, 50, 51 and 52).
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const read = (file) =>
  fs.readFileSync(path.resolve(__dirname, "..", file), "utf8").replace(/\r\n/g, "\n");

function load(file) {
  const { outputText } = ts.transpileModule(read(file), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  const mod = { exports: {} };
  new Function("exports", "require", "module", outputText)(mod.exports, require, mod);
  return mod.exports;
}

let failed = 0;
function test(name, check) {
  try {
    check();
    console.log(`  PASS: ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  FAIL: ${name}\n    ${error.message}`);
  }
}

const css = read("src/app/globals.css").replace(/\/\*[\s\S]*?\*\//g, "");
/** Every rule body whose selector is exactly this one, in order */
const rules = (selector) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((rule) => rule[1].split(",").some((one) => one.trim() === selector))
    .map((rule) => rule[2]);
const layer = (selector) =>
  Number(rules(selector).map((body) => body.match(/z-index:\s*(\d+)/)?.[1]).filter(Boolean).pop());

test("17: dialogs can rise above the bottom bar", () => {
  assert.ok(rules(".app-column").length > 0);
  for (const body of rules(".app-column")) {
    assert.doesNotMatch(body, /z-index|isolation|transform|filter/, ".app-column traps its dialogs");
  }
  assert.ok(layer(".capture-layer") > layer(".mobile-nav"));
});

test("17: sync notices stay below dialogs", () => {
  assert.ok(layer(".vault-sync-toast") < layer(".mobile-nav"));
  assert.ok(layer(".vault-sync-toast") < layer(".capture-layer"));
});

test("20: the icon-only + button has no gap beside the icon", () => {
  const iconOnly = rules(".library-add").find((body) => /font-size:\s*0/.test(body));
  assert.match(iconOnly ?? "", /(^|\s)gap:\s*0;/);
});

test("23: the full name is hidden while Sign In needs the room", () => {
  const [body] = rules(".topbar:has(.top-signin-btn) .brand-wordmark");
  assert.match(body ?? "", /display:\s*none/);
});

test("51: settings menus open from the left on phones", () => {
  const phone = rules(".settings-dropdown-menu").pop();
  assert.match(phone, /left:\s*0/);
  assert.match(phone, /right:\s*auto/);
});

test("50: people never see the extractor's own diagnostics", () => {
  const { linkNotice } = load("src/lib/metadata/link-notice.ts");
  const warnings = [
    "Meta API credentials (META_APP_TOKEN) not configured; attempting public metadata extraction.",
    "oEmbed extraction failed: HTTP 500",
    "Repository not found or private on GitHub API.",
  ];
  assert.equal(linkNotice({ extractionStatus: "success", warnings }), null);
  for (const extractionStatus of ["partial", "manual_required", "unsupported", "failed"]) {
    for (const list of [undefined, [], ...warnings.map((warning) => [warning])]) {
      const notice = linkNotice({ extractionStatus, warnings: list });
      assert.ok(notice, `${extractionStatus} needs a message`);
      assert.doesNotMatch(notice, /META_|API|HTTP|oEmbed|token|credential/i);
    }
  }
  assert.doesNotMatch(
    read("src/components/modals/quick-capture-modal.tsx"),
    /setExtractionWarning\([^)]*(warnings|message)/
  );
});

test("52: an unfinished password reset is remembered for that person only", () => {
  const store = new Map();
  global.window = { location: { hash: "", search: "" } };
  global.sessionStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key),
  };
  const { isPasswordResetPending, setPasswordResetPending } = load("src/lib/auth/recovery-url.ts");
  assert.equal(isPasswordResetPending("a"), false);
  setPasswordResetPending("a");
  assert.equal(isPasswordResetPending("a"), true);
  assert.equal(isPasswordResetPending("b"), false);
  setPasswordResetPending(null);
  assert.equal(isPasswordResetPending("a"), false);
});

test("52: a used email link checks for a session before showing the reset screen", () => {
  const page = read("src/app/page.tsx");
  const start = page.indexOf('errorClassification.kind === "recovery_error"');
  const branch = page.slice(start, page.indexOf("authService.onAuthStateChange(", start));
  const session = branch.indexOf("if (session?.user)");
  assert.ok(start > 0 && session > 0, "session is not checked");
  assert.ok(session < branch.indexOf('setAuthModalMode("reset")'));
});

test("52: a first visit doesn't reload and wipe the screen, but an update still reloads", () => {
  const source = read("src/components/pwa/service-worker-register.tsx");
  const from = source.indexOf("let refreshing = false;");
  const body = source.slice(from, source.indexOf("navigator.serviceWorker.addEventListener", from));
  const { outputText } = ts.transpileModule(`${body}\nreturn handleControllerChange;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  });
  const reloads = (controller, changes) => {
    let count = 0;
    const change = new Function("navigator", "window", outputText)(
      { serviceWorker: { controller } },
      { location: { reload: () => (count += 1) } }
    );
    for (let i = 0; i < changes; i += 1) change();
    return count;
  };
  assert.equal(reloads(null, 1), 0, "first visit");
  assert.equal(reloads(null, 2), 1, "update during a first visit");
  assert.equal(reloads({}, 1), 1, "update on a later visit");
  assert.equal(reloads({}, 3), 1, "never loops");
});

if (failed) {
  console.error(`\n${failed} failed`);
  process.exit(1);
}
console.log("\nPhone fixes verified: 9/9 passed");
