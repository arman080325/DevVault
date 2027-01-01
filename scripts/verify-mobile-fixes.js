/**
 * Phone bugs found in beta testing (issues 17, 20, 23, 50, 51 and 52), and the theme switch.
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
const allRules = [];
const open = [];
for (const [, text, end] of css.matchAll(/([^{};]*(?:;[^{}]*)?)([{}])/g)) {
  if (end === "{") {
    open.push(text.split(";").pop().trim());
  } else {
    const selector = open.pop() ?? "";
    if (!selector.startsWith("@")) {
      allRules.push({
        selectors: selector.split(",").map((one) => one.trim()),
        body: text,
        media: open.filter((one) => one.startsWith("@media")),
      });
    }
  }
}
/** Every rule body whose selector is exactly this one, in order */
const rules = (selector) =>
  allRules.filter((rule) => rule.selectors.includes(selector)).map((rule) => rule.body);
/** The same, but only the rules that apply on a screen this wide */
const rulesAt = (width, selector) =>
  allRules
    .filter((rule) => rule.selectors.includes(selector))
    .filter((rule) =>
      rule.media.every((media) => {
        const max = Number(media.match(/max-width:\s*([\d.]+)px/)?.[1] ?? Infinity);
        const min = Number(media.match(/min-width:\s*([\d.]+)px/)?.[1] ?? 0);
        return width >= min && width <= max;
      })
    )
    .map((rule) => rule.body);
const PHONES = [320, 344, 360, 381, 390, 412, 430, 767];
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
  for (const width of PHONES) {
    const iconOnly = rulesAt(width, ".library-add").find((body) => /font-size:\s*0/.test(body));
    assert.match(iconOnly ?? "", /(^|\s)gap:\s*0;/, `${width}px`);
  }
});

test("23: the full logo stays, and Sign In gets smaller to make room", () => {
  const hidden = allRules.filter(
    (rule) => /display:\s*none/.test(rule.body) && rule.selectors.some((one) => /brand-wordmark/.test(one))
  );
  assert.deepEqual(hidden, [], "the wordmark is hidden somewhere");
  const display = (width, part) =>
    rulesAt(width, `.topbar .top-signin-btn ${part}`).pop()?.match(/display:\s*(\w+)/)?.[1] ?? "shown";
  for (const width of [360, 381, 390, 412, 430]) {
    assert.equal(display(width, "svg"), "none", `icon at ${width}px`);
    assert.equal(display(width, "span"), "shown", `text at ${width}px`);
  }
  for (const width of [320, 344]) {
    assert.equal(display(width, "svg"), "block", `icon at ${width}px`);
    assert.equal(display(width, "span"), "none", `text at ${width}px`);
  }
});

test("51: dropdown lists stay on the screen on phones", () => {
  const select = read("src/components/ui/glass-select.tsx");
  assert.match(select, /Math\.max\(EDGE, Math\.min\(left, window\.innerWidth - menu\.offsetWidth - EDGE\)\)/);
  const styles = read("src/components/ui/glass-select.module.css");
  assert.match(styles, /max-width: min\(340px, calc\(100vw - 20px\)\);/);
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
  global.window = {};
  global.localStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key),
  };
  const { isPasswordResetPending, setPasswordResetPending } = load("src/lib/auth/pending-reset.ts");
  assert.equal(isPasswordResetPending("a"), false);
  setPasswordResetPending("a");
  assert.equal(isPasswordResetPending("a"), true);
  assert.equal(isPasswordResetPending("b"), false);
  const now = Date.now;
  Date.now = () => now() + 61 * 60 * 1000;
  assert.equal(isPasswordResetPending("a"), false, "forgotten after an hour");
  Date.now = now;
  setPasswordResetPending(null);
  assert.equal(isPasswordResetPending("a"), false);
});

test("52: only a saved password finishes a reset, not any profile change", () => {
  const page = read("src/app/page.tsx");
  const from = page.indexOf('if (event === "USER_UPDATED")');
  assert.doesNotMatch(page.slice(from, page.indexOf("return;", from)), /setPasswordResetPending/);
  const service = read("src/services/auth-service.ts");
  const update = service.slice(service.indexOf("async updatePassword("), service.indexOf("async markWelcomeCompleted("));
  assert.ok(update.indexOf("finishPasswordReset(") > update.indexOf("if (error) throw error;"));
});

test("52: resets stay in step across tabs", () => {
  // Two tabs: writing in one sends a storage event to the other
  const store = new Map();
  const listeners = new Set();
  const write = (key, newValue) => {
    if (newValue === null) store.delete(key);
    else store.set(key, newValue);
    listeners.forEach((listener) => listener({ key, newValue }));
  };
  global.window = {
    addEventListener: (_, listener) => listeners.add(listener),
    removeEventListener: (_, listener) => listeners.delete(listener),
  };
  global.localStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: write,
    removeItem: (key) => write(key, null),
  };
  const reset = load("src/lib/auth/pending-reset.ts");
  const finished = [];
  const stop = reset.onPasswordResetFinished((userId) => finished.push(userId));
  reset.setPasswordResetPending("a");
  reset.setPasswordResetPending(null);
  assert.deepEqual(finished, [], "starting or dismissing isn't finishing");
  reset.setPasswordResetPending("a");
  reset.finishPasswordReset("a");
  assert.deepEqual(finished, ["a"]);
  assert.equal(reset.isPasswordResetPending("a"), false);
  stop();
  assert.equal(listeners.size, 0);

  const page = read("src/app/page.tsx");
  const close = page.slice(page.indexOf("onClose={", page.indexOf("<AuthModal")));
  assert.match(
    close.slice(0, close.indexOf("}}")),
    /if \(authModalMode === "update-password"\) setPasswordResetPending\(null\);/,
    "closing another sign-in screen must not end a reset"
  );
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
  const reloads = (controller, changes, requested = false) => {
    let count = 0;
    const change = new Function("navigator", "window", "updateRequested", outputText)(
      { serviceWorker: { controller } },
      { location: { reload: () => (count += 1) } },
      { current: requested }
    );
    for (let i = 0; i < changes; i += 1) change();
    return count;
  };
  assert.equal(reloads(null, 1), 0, "first visit");
  assert.equal(reloads(null, 2), 1, "update during a first visit");
  assert.equal(reloads({}, 1), 1, "update on a later visit");
  assert.equal(reloads({}, 3), 1, "never loops");
  assert.equal(reloads(null, 1, true), 1, "update asked for after a forced refresh");
  assert.match(
    source.slice(source.indexOf("const handleApplyUpdate")),
    /updateRequested\.current = true;\s*waitingWorker\.postMessage/
  );
});

test("theme switch: the reveal is the only thing that moves", () => {
  const still = rules("html.theme-revealing.theme-revealing *");
  assert.match(still[0] ?? "", /transition:\s*none !important/, "elements fade on their own");
  const source = read("src/lib/theme-transition.ts");
  const reveal = source.slice(source.indexOf('classList.add("theme-revealing")'));
  assert.ok(reveal.indexOf("flushSync(applyTheme)") > 0, "React updates after the new theme is captured");
  assert.ok(reveal.indexOf('classList.remove("theme-revealing")') > reveal.indexOf("finally"));
  assert.match(read("src/components/ui/lightfall.tsx"), /revealing && heldLightMode === s\.lightMode/);
});

if (failed) {
  console.error(`\n${failed} failed`);
  process.exit(1);
}
console.log("\nPhone fixes verified: 12/12 passed");
