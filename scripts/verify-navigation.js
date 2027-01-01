/**
 * Navigation: real collections and numbers, the phone bar, the sidebar's movement and the local vault card.
 * Issues 7, 18, 19, 26, 31 and 32.
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8").replace(/\r\n/g, "\n");
const jiti = require("jiti")(__filename, { alias: { "@": path.join(root, "src") }, interopDefault: false });
const { withLinkCounts, getVaultGlance, STARTER_COLLECTIONS } = jiti(path.join(root, "src/lib/vault/summary.ts"));
const { INITIAL_COLLECTIONS } = jiti(path.join(root, "src/data/figmaResources.ts"));

let passed = 0;
const check = (name, run) => {
  run();
  passed += 1;
  console.log(`  ✓ ${name}`);
};
const link = (extra = {}) => ({ id: String(Math.random()), status: "To explore", saved: "Today", ...extra });
const shelf = (name, count = 99) => ({ name, count, note: "", tone: "rust" });

const css = read("src/app/globals.css");
const sidebar = read("src/components/layout/sidebar.tsx");
const rail = read("src/components/ui/sidebar.tsx");
const shell = read("src/components/layout/app-shell.tsx");
const mobileNav = read("src/components/layout/mobile-nav.tsx");
const card = read("src/components/shared/local-vault-card.tsx");
const home = read("src/components/views/home-view.tsx");
const page = read("src/app/page.tsx");
const block = (selector, from = 0) => {
  const start = css.indexOf(`${selector} {`, from);
  assert.ok(start >= 0, `${selector} has no style`);
  return css.slice(start, css.indexOf("}", start));
};

console.log("\nReal numbers (18)");

check("a collection's number is the links really in it", () => {
  const counted = withLinkCounts(
    [shelf("Design"), shelf("Empty"), shelf("UI kits ")],
    [link({ collection: "Design" }), link({ collection: " design" }), link({ collection: "UI Kits" }), link()]
  );
  assert.deepEqual(counted.map((one) => one.count), [2, 0, 1]);
});

check("counting leaves the saved collections alone", () => {
  const saved = [shelf("Design", 5)];
  withLinkCounts(saved, []);
  assert.equal(saved[0].count, 5);
});

check("a vault too big to load at once keeps the server's own count", () => {
  const many = Array.from({ length: 1000 }, () => link({ collection: "Design" }));
  assert.equal(withLinkCounts([shelf("Design", 1400)], many)[0].count, 1400);
});

check("starter names show 0, and no collection ships with a made-up number", () => {
  assert.ok(STARTER_COLLECTIONS.length > 0);
  for (const one of [...STARTER_COLLECTIONS, ...INITIAL_COLLECTIONS]) assert.equal(one.count, 0, one.name);
});

check("the sidebar lists the person's collections, never a fixed list", () => {
  assert.doesNotMatch(sidebar, /Frontend inspiration|Backend engineering|Learning roadmaps/);
  assert.match(sidebar, /collections = \[\]/);
  assert.match(sidebar, /onSelectCollection\(collection\.name\)/);
  assert.match(page, /collections=\{countedCollections\}\n\s+onSelectCollection/);
});

check("At a glance counts the links", () => {
  const now = new Date(2027, 0, 15);
  const glance = getVaultGlance(
    [
      link({ createdAt: new Date(2027, 0, 2).toISOString() }),
      link({ createdAt: new Date(2026, 11, 30).toISOString(), status: "Completed" }),
      link({ status: "Exploring" }),
    ],
    now
  );
  assert.deepEqual(glance, { saved: 3, waiting: 2, explored: 1, note: "1 link added this month." });
  assert.match(getVaultGlance([], now).note, /Save your first link/);
  assert.match(getVaultGlance([link()], now).note, /Nothing new/);
  assert.match(getVaultGlance([link({ status: "Completed" })], now).note, /explored everything/);
  assert.doesNotMatch(home, /<b>\d+<\/b>|\/ MAY|Five more/);
});

check("every collection colour has a card on Home, so its text can be read", () => {
  for (const tone of ["rust", "ink", "sage", "sand", "paper"]) assert.match(block(`.collection-mini.${tone}`), /background/);
});

console.log("\nPhone bar (19, 32)");

check("five places in order, with + in the middle", () => {
  const order = [...mobileNav.matchAll(/label: "(\w+)", icon: "\w+", slot: (\d)/g)].map((one) => one[1] + one[2]);
  assert.deepEqual(order, ["Home0", "Library1", "Explore3", "Collections4"]);
  assert.match(mobileNav, /slice\(0, 2\)[\s\S]+mobile-capture[\s\S]+slice\(2\)/);
  assert.match(mobileNav, /onClick=\{onCapture\} aria-label="Save a link"/);
});

check("the selection follows the page you're on", () => {
  assert.match(mobileNav, /item\.id === page/);
  assert.match(mobileNav, /aria-current=\{item\.id === page \? "page" : undefined\}/);
  assert.match(block("  .mobile-nav-selection"), /translateX\(calc\(var\(--slot\) \* 100%\)\)/);
});

check("the bar floats, clears the phone's own edge and uses DevVault's colours", () => {
  const bar = block("  .mobile-nav");
  assert.match(bar, /position: fixed/);
  assert.match(bar, /border-radius: 9999px/);
  assert.match(bar, /env\(safe-area-inset-bottom/);
  assert.match(bar, /backdrop-filter: blur/);
  assert.match(block("  .mobile-nav .mobile-capture"), /background: var\(--accent\)/);
});

check("notices on phones sit above the bar and its + button", () => {
  const number = (text, pattern) => Number(text.match(pattern)?.[1]);
  const bar = block("  .mobile-nav");
  const top = number(bar, /bottom: calc\((\d+)px/) + number(bar, /height: (\d+)px/);
  const lift = number(block("  .mobile-nav .mobile-capture"), /translateY\(-(\d+)px\)/);
  const space = number(css, /--above-mobile-nav: calc\((\d+)px/);
  assert.ok(space >= top + lift + 4, `${space}px is too close to ${top + lift}px`);
  assert.equal(css.match(/bottom: var\(--above-mobile-nav\)/g).length, 5);
  assert.doesNotMatch(css, /bottom: calc\(7\dpx \+ env/);
});

console.log("\nSidebar (7)");

check("the rail and the page move together, and stop for reduced motion", () => {
  assert.match(block(".sidebar-desktop-container", css.indexOf("--rail-motion:")), /width var\(--rail-motion\)/);
  assert.match(css, /transition: margin-left var\(--rail-motion\), width var\(--rail-motion\)/);
  assert.match(css, /\.sidebar-desktop-container \.sidebar-explore-dot \{\n\s+transition: none !important/);
  assert.ok(Number(css.match(/--rail-motion: (\d+)ms/)[1]) >= 350);
});

check("nothing is swapped out while the rail opens", () => {
  assert.doesNotMatch(sidebar, /\{open \?|\{open &&|\{!open/);
});

console.log("\nGlass sidebar (31)");

check("the sidebar and the phone menu are floating glass", () => {
  for (const selector of [".sidebar-desktop-container", ".sidebar-drawer"]) {
    const style = block(selector);
    assert.match(style, /backdrop-filter: blur/);
    assert.match(style, /box-shadow: var\(--glass-field-rim\)/);
    assert.match(style, /border-radius: 2\dpx/);
  }
  assert.match(block(".sidebar-desktop-container"), /inset: var\(--rail-gap\) auto var\(--rail-gap\) var\(--rail-gap\)/);
  assert.match(css, /--rail-space: calc\(var\(--sidebar-width, 72px\) \+ 2 \* var\(--rail-gap\)\)/);
  assert.match(css, /prefers-reduced-transparency: reduce\) \{\n  \.sidebar-desktop-container,\n  \.sidebar-drawer/);
});

check("one highlight slides to the open page, a row at a time", () => {
  assert.equal(sidebar.match(/className="sidebar-selection"/g).length, 1);
  assert.match(sidebar, /"--at": navItems\.findIndex\(\(item\) => item\.id === page\)/);
  // 40px rows with a 4px gap (gap-1)
  assert.match(block(".sidebar-nav-button"), /min-height: 40px/);
  assert.match(sidebar, /sidebar-nav-list flex flex-col gap-1/);
  assert.match(block(".sidebar-selection"), /translateY\(calc\(var\(--at\) \* 44px\)\)/);
  assert.match(css, /\.app-column,\n  \.sidebar-selection,\n  \.sidebar-desktop-container,[^}]*transition: none !important/);
});

check("it can stay open, and that is remembered without opening the phone menu", () => {
  assert.match(sidebar, /aria-label="Keep sidebar open"\n\s+aria-pressed=\{pinned\}/);
  assert.match(sidebar, /\{!drawer && \(\n\s+<button\n\s+type="button"\n\s+onClick=\{togglePinned\}/);
  assert.match(rail, /localStorage\.setItem\(PIN_KEY, next \? "open" : "icons"\)/);
  assert.match(rail, /const expanded = open \|\| pinned;/);
  assert.match(rail.slice(rail.indexOf("export const MobileSidebar")), /const \{ open, setOpen \} = useSidebar\(\);/);
  assert.match(shell, /"--sidebar-width": open \|\| pinned \? "260px" : "72px"/);
});

console.log("\nLocal vault card (26)");

check("the card says what the issue asked for", () => {
  for (const text of [
    "Local Vault Active",
    "Saved on this device",
    "Your resources are stored locally. Sign in to sync across devices.",
    "Sign In to Sync",
    "Create Account",
  ]) {
    assert.ok(card.includes(text), text);
  }
  assert.match(card, /aria-label="Dismiss notice"/);
});

check("it opens the same sign-in and sign-up, and only for people who aren't signed in", () => {
  assert.match(page, /!authUser && !isLocalBannerDismissed && \(\n\s+<LocalVaultCard/);
  assert.match(page, /onSignIn=\{\(\) => handleOpenAuth\("sign-in"\)\}/);
  assert.match(page, /onCreateAccount=\{\(\) => handleOpenAuth\("sign-up"\)\}/);
  assert.match(page, /"devvault-dismiss-local-banner", "true"/);
});

console.log(`\n${passed} navigation checks passed\n`);
