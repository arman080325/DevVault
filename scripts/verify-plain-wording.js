/**
 * What people read in DevVault: no technical details, no made-up name, problems shown as problems.
 * Issues 6, 8, 9, 10 and 16.
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8").replace(/\r\n/g, "\n");

const stored = new Map();
const localStorage = {
  getItem: (key) => (stored.has(key) ? stored.get(key) : null),
  setItem: (key, value) => void stored.set(key, String(value)),
  removeItem: (key) => void stored.delete(key),
  key: (index) => [...stored.keys()][index] ?? null,
  get length() {
    return stored.size;
  },
};
global.localStorage = localStorage;
global.window = {
  localStorage,
  location: { hash: "", search: "", pathname: "/", href: "http://localhost/" },
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent() {},
};

const jiti = require("jiti")(__filename, { alias: { "@": path.join(root, "src") }, interopDefault: false });
const messages = jiti(path.join(root, "src/lib/user-messages.ts"));
const storage = jiti(path.join(root, "src/lib/storage/partitioned-storage.ts"));
const { parseAndNormalizeVaultBackup } = jiti(path.join(root, "src/lib/storage/backup-codec.ts"));

let passed = 0;
const check = (name, run) => {
  run();
  passed += 1;
  console.log(`  ✓ ${name}`);
};

const TECHNICAL =
  /supabase|postgres|row[- ]level|\bRLS\b|indexed ?db|local ?storage|service worker|metadata|quota|in[- ]memory|temporary memory|cloud vault|cache|\bschema\b|\bJSON\b|standalone|index updated|\.env|unresolved|alex lin|alex@devvault/i;

console.log("\nMessages for people");

check("raw errors never reach the screen", () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    const raw = [
      new Error('new row violates row-level security policy for table "resources"'),
      new Error('duplicate key value violates unique constraint "uq_resources"'),
      new Error("JWT expired"),
      new TypeError("Failed to fetch"),
      { code: "503", message: "upstream connect error" },
      new Error("Supabase is not configured."),
      new Error("Storage upload failed: bucket not found"),
      "boom",
      null,
    ];
    for (const err of raw) {
      const text = messages.plainError(err, "save this link");
      assert.match(text, /save this link/);
      assert.ok(!TECHNICAL.test(text) && !/violates|jwt|bucket|upstream|boom|fetch/i.test(text), text);
    }
    assert.match(messages.plainError(new TypeError("Failed to fetch"), "save this link"), /Check your connection/);
    assert.match(messages.plainError(new Error("JWT expired"), "save this link"), /Sign in again/);
  } finally {
    console.warn = warn;
  }
  assert.strictEqual(messages.plainError(new messages.UserMessage("Give this view a name"), "x"), "Give this view a name");
});

check("the text in the app holds no technical terms", () => {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const file = `${dir}/${entry.name}`;
      // The admin console is for the owner, and /how-it-works explains the technology on purpose
      if (entry.isDirectory()) ["admin", "how-it-works"].includes(entry.name) || walk(file);
      else if (entry.name.endsWith(".tsx")) files.push(file);
    }
  };
  walk("src/components");
  files.push("src/app/page.tsx", "src/app/error.tsx", "src/app/global-error.tsx", "src/app/offline/page.tsx");

  const found = [];
  for (const file of files) {
    const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node) => {
      if (ts.isImportDeclaration(node)) return;
      if (ts.isCallExpression(node) && /^(console\.|localStorage\.|sessionStorage\.)/.test(node.expression.getText())) return;
      if (ts.isNewExpression(node) && node.expression.getText() === "Error") return;
      const text = ts.isJsxText(node) || ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)
        ? node.text.trim()
        : "";
      // A single lower-case word is a value in the code, not a sentence
      if (!text.startsWith("(display-mode") && (/\s/.test(text) || ts.isJsxText(node)) && TECHNICAL.test(text)) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart());
        found.push(`${file}:${line + 1} ${text.replace(/\s+/g, " ").slice(0, 100)}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  assert.deepStrictEqual(found, []);
});

check("problems are not shown with the success tick", () => {
  const page = read("src/app/page.tsx");
  assert.ok(page.includes("data-tone={toastMessage.tone}"));
  assert.ok(page.includes('toastMessage.tone === "success" ? "check"'));
  const calls = [...page.matchAll(/showToast\(([\s\S]*?)\);/g)].map((match) => match[1]);
  const problems = calls.filter((call) => /couldn’t|could be lost|plainError|isn’t/.test(call));
  assert.ok(problems.length > 20, `only ${problems.length} found`);
  for (const call of problems) assert.match(call, /"(error|info)",?\s*$/, call);
});

console.log("\nGuests without a name");

check("a new guest gets no made-up name or email", () => {
  stored.clear();
  const profile = storage.getUserProfile(null);
  assert.deepStrictEqual([profile.name, profile.email], ["", ""]);
  assert.strictEqual(messages.profileLabel(profile), "Guest");
});

check("the sample name is dropped from browsers that saved it", () => {
  storage.setUserProfile(null, { name: "Alex Lin", email: "alex@devvault.app", role: "Personal vault" });
  assert.strictEqual(messages.profileLabel(storage.getUserProfile(null)), "Guest");
  storage.setUserProfile("user-1", { name: "Alex Lin", email: "someone@example.com", role: "" });
  assert.strictEqual(storage.getUserProfile("user-1").name, "");
});

check("the sample name is not used anywhere else, and an account never starts as a guest", () => {
  const walk = (dir) =>
    fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
      const file = `${dir}/${entry.name}`;
      return entry.isDirectory() ? walk(file) : /\.tsx?$/.test(entry.name) ? [file] : [];
    });
  assert.deepStrictEqual(
    walk("src").filter((file) => /alex lin|alex@devvault/i.test(read(file))),
    ["src/lib/storage/partitioned-storage.ts"],
  );
  assert.ok(read("src/app/page.tsx").includes("cachedProfile : resolveProfileDisplayName(null, session.user)"));
});

check("names people chose are kept", () => {
  storage.setUserProfile(null, { name: "Priya", email: "alex@devvault.app", role: "Designer" });
  const own = storage.getUserProfile(null);
  assert.deepStrictEqual([own.name, own.email, own.role], ["Priya", "", "Designer"]);
  storage.setUserProfile(null, { name: "Alex Lin", email: "alex.lin@example.com", role: "" });
  assert.strictEqual(storage.getUserProfile(null).name, "Alex Lin");
});

check("an old backup can’t bring the sample name back", () => {
  const backup = (userProfile) => JSON.stringify({ schemaVersion: 1, resources: [], collections: [], userProfile });
  assert.strictEqual(
    parseAndNormalizeVaultBackup(backup({ name: "Alex Lin", email: "alex@devvault.app" }), [], []).userProfile,
    undefined,
  );
  assert.strictEqual(
    parseAndNormalizeVaultBackup(backup({ name: "Priya", email: "p@example.com" }), [], []).userProfile.name,
    "Priya",
  );
});

console.log("\nSettings");

check("the account shows when it was created, with the time", () => {
  const settings = read("src/components/views/settings-view.tsx");
  assert.ok(read("src/app/page.tsx").includes("accountCreatedAt={authUser?.created_at || null}"));
  assert.match(settings, /Account created/);
  assert.match(settings, /dateStyle: "long", timeStyle: "short"/);
});

check("the install option appears once, and not inside the installed app", () => {
  const settings = read("src/components/views/settings-view.tsx");
  assert.strictEqual(settings.split("install-setting-row").length - 1, 1);
  assert.match(settings, /\{!isStandalone && \(\s*<div className="setting-row install-setting-row">/);
});

console.log(`\n${passed} checks passed\n`);
