/**
 * DevVault — Link preview reader, form rule and build tool checks.
 *
 * Covers the move from cheerio to parse5 and from zod 3 to zod 4:
 * 1. Page metadata is still read with the same priorities.
 * 2. A deeply nested page is read quickly instead of holding up the server.
 * 3. Missing feedback fields still get their plain messages.
 * 4. Sentry's upload filter works with the glob version pinned in package.json.
 *    Only the production build, which has Sentry's key, runs that filter.
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const Module = require("module");
const ts = require("typescript");

const root = path.join(__dirname, "..");

function loadTs(relativePath) {
  const filename = path.join(root, relativePath);
  const mod = new Module(filename, module);
  mod.filename = filename;
  mod.paths = Module._nodeModulePaths(path.dirname(filename));
  const requireFromFile = mod.require.bind(mod);
  mod.require = (id) =>
    id.startsWith("@/") ? loadTs(`src/${id.slice(2)}.ts`) : requireFromFile(id);
  mod._compile(
    ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    }).outputText,
    filename
  );
  return mod.exports;
}

const { parseHtmlMetadata } = loadTs("src/lib/metadata/metadata-parser.ts");
const PAGE = "https://example.com/blog/post";
const read = (html) => parseHtmlMetadata(html, PAGE, PAGE);

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

console.log("Link preview reader");

check("social tags win over the page title, and relative links are resolved", () => {
  const result = read(`<!doctype html><head><title>Plain</title>
    <meta property="og:title" content="Tom &amp; Jerry">
    <meta name="description" content="  two
      lines ">
    <meta property="og:image" content="/cover.png">
    <link rel="Canonical" href="/blog/canonical"></head>`);
  assert.strictEqual(result.title, "Tom & Jerry");
  assert.strictEqual(result.description, "two lines");
  assert.strictEqual(result.image, "https://example.com/cover.png");
  assert.strictEqual(result.canonicalUrl, "https://example.com/blog/canonical");
  assert.strictEqual(result.extractionStatus, "success");
});

check("an empty tag falls through to the next source", () => {
  const result = read(`<meta property="og:title" content=""><meta name="twitter:title" content="Second">`);
  assert.strictEqual(result.title, "Second");
});

check("structured data is read, and broken structured data is ignored", () => {
  const result = read(`<script type="application/ld+json">{broken</script>
    <script type="application/LD+JSON">{"@graph":[{"headline":"From data","author":[{"name":"Sam"}]}]}</script>`);
  assert.strictEqual(result.title, "From data");
  assert.strictEqual(result.author, "Sam");
});

check("tags inside comments, text boxes and noscript are not used", () => {
  const result = read(`<!-- <meta property="og:title" content="no"> -->
    <noscript><meta property="og:title" content="no"></noscript>
    <body><textarea><meta property="og:title" content="no"></textarea>`);
  assert.strictEqual(result.title, null);
  assert.strictEqual(result.extractionStatus, "manual_required");
});

check("unsafe image addresses are dropped", () => {
  assert.strictEqual(read(`<meta property="og:image" content="javascript:alert(1)">`).image, null);
});

check("deeply nested pages are read quickly and without an error", () => {
  const pages = [
    "<div>".repeat(20000) + `<meta property="og:title" content="Deep">`,
    "<table><tr><td>".repeat(5000) + `<meta property="og:title" content="Deep">`,
    "<svg><title>" + "<g>".repeat(20000) + "Deep",
  ];
  const startedAt = Date.now();
  for (const html of pages) assert.strictEqual(read(html).title, "Deep");
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 5000, `took ${elapsed}ms`);
});

console.log("Feedback form rules");

check("missing fields keep their plain messages", () => {
  const { CreateFeedbackSchema } = loadTs("src/lib/beta/feedback-validation.ts");
  const messageFor = (input) => CreateFeedbackSchema.safeParse(input).error?.issues[0].message;
  const valid = { title: "A title", description: "Long enough text", category: "bug" };
  assert.strictEqual(messageFor(valid), undefined);
  assert.strictEqual(messageFor({ ...valid, title: undefined }), "Title is required.");
  assert.strictEqual(messageFor({ ...valid, description: undefined }), "Description is required.");
  assert.strictEqual(messageFor({ ...valid, category: undefined }), "Category is required.");
});

console.log("Build tools");

check("Sentry can choose which files to upload with the pinned glob version", () => {
  const { createUploadFilter } = require(
    path.join(root, "node_modules/@sentry/bundler-plugins/build/cjs/core/upload-filter.js")
  );
  const shouldUpload = createUploadFilter({
    sourcemaps: { assets: [".next/static/**"], ignore: ["**/webpack-*"] },
  });
  assert.strictEqual(shouldUpload(".next/static/chunks/main.js"), true);
  assert.strictEqual(shouldUpload(".next/static/chunks/webpack-1.js"), false);
  assert.strictEqual(shouldUpload("other/main.js"), false);
});

console.log(`\nAll ${passed} link preview, form rule and build tool checks passed.`);
