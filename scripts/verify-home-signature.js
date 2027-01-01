/**
 * The signature on Home (issue 69): who gets one, when it draws itself, and that it stays quiet.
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

const source = read("src/components/shared/home-signature.tsx");
const styles = read("src/components/shared/home-signature.module.css");
const home = read("src/components/views/home-view.tsx");
const page = read("src/app/page.tsx");

/** The component with its stylesheet and font replaced by plain class names. */
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true },
});
const loaded = { exports: {} };
const load = (id) => {
  if (id.endsWith(".css")) return { __esModule: true, default: { signature: "signature" } };
  if (id === "next/font/google") return { Pinyon_Script: () => ({ className: "script", style: { fontFamily: "script" } }) };
  return require(id);
};
new Function("require", "module", "exports", "React", outputText)(load, loaded, loaded.exports, React);
const { HomeSignature, canSign } = loaded.exports;
const draw = (firstName) => renderToStaticMarkup(React.createElement(HomeSignature, { firstName, signedInAt: "1" }));

console.log("Home signature");

check("names the font can write get a signature, others get none", () => {
  for (const name of ["Arman", "Zoë", "D'Arcy", "Łukasz"]) assert.ok(canSign(name), name);
  for (const name of [null, undefined, "", "A", "अरमान", "أرمان", "Nguyễn", "arman82", "<b>", "x".repeat(21)]) assert.ok(!canSign(name), String(name));
  assert.equal(draw("अरमान"), "");
  assert.equal(draw(null), "");
});

check("it is decoration: hidden from screen readers and never in the way of a click", () => {
  assert.match(draw("Arman"), /^<span class="signature script" data-state="waiting"[^>]*aria-hidden="true">Arman<\/span>$/);
  assert.match(styles, /pointer-events: none/);
});

check("long names get smaller", () => {
  assert.match(draw("Arman"), /--fit:1"/);
  assert.match(draw("Maximiliano"), /--fit:0\.7/);
});

check("only signed-in people get one, with their first name, on Home", () => {
  assert.match(page, /signedInAt=\{authUser \? authUser\.last_sign_in_at \?\? authUser\.id : undefined\}/);
  assert.match(home, /\{signedInAt && <HomeSignature firstName=\{displayName\} signedInAt=\{signedInAt\} \/>\}/);
});

check("it draws once for each sign-in, and waits for its font", () => {
  assert.match(source, /localStorage\.getItem\(DRAWN_KEY\) === signedInAt/);
  assert.match(source, /setState\(drawn \? "still" : "drawing"\)/);
  assert.match(styles, /\[data-state="waiting"\] \{\n  visibility: hidden/);
});

check("it moves to the corner when there is no room beside the words", () => {
  assert.match(read("src/app/globals.css"), /container: home-intro \/ inline-size/);
  assert.match(styles, /@container home-intro \(max-width: 740px\) \{\n  \.signature \{\n    top: -29px/);
});

check("it is tilted and pressed in, and doesn't move with reduced motion", () => {
  assert.match(styles, /rotate\(-8deg\)/);
  assert.equal(styles.match(/text-shadow:/g).length, 2);
  assert.match(styles.slice(styles.indexOf("prefers-reduced-motion")), /mask: none;\n    animation: none/);
});

console.log(`\n${passed} home signature checks passed\n`);
