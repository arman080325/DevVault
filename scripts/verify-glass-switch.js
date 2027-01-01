/**
 * The glass switch (issue 30): every on/off setting uses it, in DevVault's own colours.
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8").replace(/\r\n/g, "\n");

let passed = 0;
const check = (name, run) => {
  run();
  passed += 1;
  console.log(`  ✓ ${name}`);
};

const source = read("src/components/ui/glass-switch.tsx");
const styles = read("src/components/ui/glass-switch.module.css");
const settings = read("src/components/views/settings-view.tsx");
const operations = read("src/app/admin/operations/page.tsx");

/** The component with its stylesheet replaced by plain class names. */
const loadSwitch = () => {
  const ts = require("typescript");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true },
  });
  const loaded = { exports: {} };
  const load = (id) => (id.endsWith(".css") ? { track: "track", thumb: "thumb", lens: "lens", cover: "cover" } : require(id));
  new Function("require", "module", "exports", outputText)(load, loaded, loaded.exports);
  return loaded.exports.GlassSwitch;
};

console.log("Glass switch");

check("it tells screen readers what it is, its name and whether it is on", () => {
  const GlassSwitch = loadSwitch();
  const html = (checked) =>
    renderToStaticMarkup(React.createElement(GlassSwitch, { checked, label: "Dark theme", onToggle() {} }));
  assert.match(html(true), /<button type="button" role="switch" aria-checked="true" aria-label="Dark theme"/);
  assert.match(html(false), /aria-checked="false"/);
  assert.match(html(true), /--x:20px/);
  assert.match(html(false), /--x:0px/);
});

check("every on/off setting uses it", () => {
  assert.strictEqual((settings.match(/<GlassSwitch\b/g) || []).length, 5);
  assert.doesNotMatch(settings, /role="switch"/);
  assert.strictEqual((operations.match(/<GlassSwitch\b/g) || []).length, 1);
});

check("its colour is the theme's accent, not iOS green", () => {
  assert.match(styles, /\.track\[aria-checked="true"\] \{\n  background: var\(--accent\);/);
  assert.doesNotMatch(styles + source, /oklch|#34c759|#30d158/i);
});

check("the solid thumb clears to glass while it is held", () => {
  assert.match(styles, /\.track\[data-pressed\] \.cover \{\n  opacity: 0;/);
  assert.match(source, /data-pressed=\{pressed \|\| undefined\}/);
});

check("a slide flips it once, and a key press still works after one", () => {
  assert.match(source, /if \(slid\.current && event\.detail > 0\)/);
});

check("phones can still scroll when a finger starts on it", () => {
  assert.match(styles, /touch-action: pan-y;/);
});

check("it stays still for people who asked for less motion", () => {
  const reduced = styles.slice(styles.indexOf("prefers-reduced-motion"));
  assert.match(reduced, /\.thumb,\n  \.cover \{\n    transition: none;/);
  assert.match(reduced, /transform: translateX\(var\(--x\)\);/);
});

check("the old switch styles are gone", () => {
  assert.doesNotMatch(read("src/app/globals.css"), /^\.toggle\b/m);
});

console.log(`\n${passed} checks passed`);
