/**
 * Glass dropdowns (issue 33) and the glass search fields (issue 34).
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const ts = require("typescript");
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

const source = read("src/components/ui/glass-select.tsx");
const styles = read("src/components/ui/glass-select.module.css");
const css = read("src/app/globals.css");
const settings = read("src/components/views/settings-view.tsx");
const capture = read("src/components/modals/quick-capture-modal.tsx");
const library = read("src/components/views/library-view.tsx");
const topNav = read("src/components/layout/top-nav.tsx");

/** The component with its stylesheet replaced by plain class names. */
const loadSelect = () => {
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true },
  });
  const loaded = { exports: {} };
  const load = (id) => (id.endsWith(".css") ? new Proxy({}, { get: (_, name) => String(name) }) : require(id));
  new Function("require", "module", "exports", outputText)(load, loaded, loaded.exports);
  return loaded.exports.GlassSelect;
};

console.log("Glass fields");

check("a closed dropdown shows its choice and says what it is", () => {
  const html = renderToStaticMarkup(
    React.createElement(loadSelect(), {
      id: "status",
      label: "Status",
      value: "done",
      options: [{ value: "new", label: "To explore" }, { value: "done", label: "Explored" }],
      onChange() {},
    })
  );
  assert.match(html, /<button id="status" type="button" role="combobox" aria-haspopup="listbox" aria-expanded="false"/);
  assert.match(html, /aria-label="Status"/);
  assert.match(html, />Explored</);
  assert.doesNotMatch(html, /role="listbox"/);
});

check("every dropdown in Settings, the save form and the library filter uses it", () => {
  assert.strictEqual((settings.match(/<GlassSelect\b/g) || []).length, 3);
  assert.strictEqual((capture.match(/<GlassSelect\b/g) || []).length, 3);
  assert.strictEqual((library.match(/<GlassSelect\b/g) || []).length, 1);
  for (const view of [settings, capture, library]) {
    assert.doesNotMatch(view, /<select\b|role="listbox"/);
  }
});

check("every dropdown in the admin console uses it, outside a label", () => {
  const counts = {
    "src/app/admin/audit/page.tsx": 1,
    "src/app/admin/feedback/page.tsx": 8,
    "src/app/admin/operations/page.tsx": 8,
    "src/app/admin/testers/page.tsx": 1,
    "src/app/admin/users/page.tsx": 1,
    "src/components/admin/backup-check-form.tsx": 1,
  };
  for (const [file, count] of Object.entries(counts)) {
    const page = read(file);
    assert.strictEqual((page.match(/<GlassSelect\b/g) || []).length, count, file);
    assert.doesNotMatch(page, /<select\b/, file);
    // A label passes the click on an option back to the button, which would open the list again
    assert.doesNotMatch(page, /<label\b(?:(?!<\/label>)[\s\S])*<GlassSelect\b/, file);
  }
  assert.doesNotMatch(read("src/app/admin/admin.css"), /--glass-field-rim/);
});

check("it works with the keyboard, and Escape closes only the list", () => {
  for (const key of ["ArrowDown", "ArrowUp", "Home", "End", "Enter", "Escape", "Tab"]) {
    assert.ok(source.includes(`"${key}"`), key);
  }
  assert.match(source, /event\.preventDefault\(\);\n    event\.stopPropagation\(\);/);
});

check("windows and panels can't cut the list off", () => {
  assert.match(source, /popover="manual"/);
  assert.match(source, /menu\.showPopover\(\);\n      place\(\);/);
});

check("long collection names don't push the fields beside them off a phone", () => {
  assert.match(css, /\.capture-field-group \{[^}]*min-width: 0;/);
  assert.match(styles, /\.value \{[^}]*text-overflow: ellipsis;/);
});

check("both search fields are glass pills that show when they are in use", () => {
  assert.match(library, /className=\{`library-search glass-field /);
  assert.match(topNav, /className="global-search glass-field"/);
  assert.match(css, /\.glass-field:focus-within:has\(input:focus\) \{[^}]*var\(--accent\)/);
});

check("the colours come from the theme", () => {
  assert.match(css, /--glass-field: color-mix\(in srgb, var\(--raised\)/);
  assert.match(css, /--glass-sheet: color-mix\(in srgb, var\(--raised\)/);
  // --hover is almost the same as the list in dark mode
  assert.match(styles, /\.option\[data-active\] \{\n  background: color-mix\(in srgb, var\(--accent\) 16%/);
  assert.doesNotMatch(styles, /#[0-9a-f]{3,8}\b|oklch/i);
});

check("it stays still for people who asked for less motion", () => {
  assert.match(styles.slice(styles.indexOf("prefers-reduced-motion")), /\.list \{\n    animation: none;/);
});

console.log(`\n${passed} checks passed`);
