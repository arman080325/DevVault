/**
 * The site's fonts come from DevVault itself, so they still load when the service worker is running.
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8").replace(/\r\n/g, "\n");
const files = (dir) =>
  fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((one) => {
    const file = `${dir}/${one.name}`;
    return one.isDirectory() ? files(file) : /\.(css|tsx?)$/.test(file) ? [file] : [];
  });

let passed = 0;
const check = (name, run) => {
  run();
  passed += 1;
  console.log(`  ✓ ${name}`);
};

console.log("Fonts");

check("nothing on the site asks Google for a font", () => {
  for (const file of files("src")) assert.doesNotMatch(read(file), /fonts\.(googleapis|gstatic)\.com/, file);
});

check("the three fonts the styles name are loaded for every page", () => {
  const fonts = read("src/app/fonts.ts");
  for (const font of ["Newsreader", "Instrument_Sans", "IBM_Plex_Mono"]) assert.match(fonts, new RegExp(`= ${font}\\(`), font);
  assert.match(fonts, /axes: \["opsz"\]/);
  assert.match(read("src/app/layout.tsx"), /import "\.\/fonts";/);
});

console.log(`\n${passed} font checks passed\n`);
