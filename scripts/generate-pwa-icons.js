/**
 * Draws every DevVault icon file from one set of shapes.
 *
 * The mark is a D that is also a vault door: hung on two hinges, with the V cut
 * through it. The shapes live in src/components/layout/logo-shapes.json, which
 * the in-app logo (src/components/layout/brand.tsx) reads too.
 *
 * Run: node scripts/generate-pwa-icons.js
 */
const fs = require("fs");
const path = require("path");
const sharp = require("sharp");
const shapes = require("../src/components/layout/logo-shapes.json");

const ICONS_DIR = path.resolve(__dirname, "../public/icons");
const ROOT_DIR = path.resolve(__dirname, "../public");

const PARCHMENT = "#F5F1E9";

// The face of the door, and the same outline pulled 20 units down for its thickness
const { door: DOOR, opening: OPENING } = shapes;
const DOOR_EDGE =
  "M155.28 74H271.44C368.64 74 447.44 152.8 447.44 250V270C447.44 367.2 368.64 446 271.44 446H155.28C133.9 446 116.56 428.66 116.56 407.28V112.72C116.56 91.34 133.9 74 155.28 74Z";

const HINGES = [142, 312];

const DEFS = `
  <defs>
    <linearGradient id="plate" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FFFEFA"/><stop offset=".45" stop-color="#F6F1E8"/><stop offset="1" stop-color="#E0D6C3"/>
    </linearGradient>
    <linearGradient id="rim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FFFFFF"/><stop offset=".5" stop-color="#EAE4D8"/><stop offset="1" stop-color="#978E7F"/>
    </linearGradient>
    <linearGradient id="face" x1=".25" y1="0" x2=".6" y2="1">
      <stop offset="0" stop-color="#E8876C"/><stop offset=".45" stop-color="#CC5B3F"/><stop offset="1" stop-color="#A53C27"/>
    </linearGradient>
    <linearGradient id="gleam" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity=".85"/><stop offset=".5" stop-color="#FFFFFF" stop-opacity=".12"/><stop offset="1" stop-color="#FFFFFF" stop-opacity=".1"/>
    </linearGradient>
    <linearGradient id="inside" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#F3ECDF"/><stop offset="1" stop-color="#FFFEFB"/>
    </linearGradient>
    <linearGradient id="brass" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#EFE0BE"/><stop offset=".55" stop-color="#C2A877"/><stop offset="1" stop-color="#957C51"/>
    </linearGradient>
    <filter id="cast" x="-20%" y="-20%" width="140%" height="150%"><feGaussianBlur stdDeviation="9"/></filter>
    <filter id="soft" x="-40%" y="-40%" width="180%" height="200%"><feGaussianBlur stdDeviation="4"/></filter>
    <filter id="well" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="5"/></filter>
    <clipPath id="cut"><path d="${OPENING}"/></clipPath>
  </defs>`;

const hinge = (y) => `
    <rect x="78" y="${y + 8}" width="74" height="46" rx="12" fill="#4A2A17" opacity=".45" filter="url(#soft)"/>
    <rect x="76" y="${y + 5}" width="76" height="46" rx="12" fill="#5C4B30"/>
    <rect x="76" y="${y}" width="76" height="46" rx="12" fill="url(#brass)"/>
    <rect x="77.5" y="${y + 1.5}" width="73" height="43" rx="10.5" fill="none" stroke="#FFF8E6" stroke-opacity=".55" stroke-width="2"/>
    <circle cx="132" cy="${y + 24}" r="6.5" fill="#6B5533"/>
    <circle cx="132" cy="${y + 22}" r="6.5" fill="#F4E8CB"/>`;

const DOOR_ART = `
  <path d="${DOOR_EDGE}" transform="translate(2 12)" fill="#7A3A22" opacity=".42" filter="url(#cast)"/>
  <path d="${DOOR_EDGE}" fill="#6D2416"/>
  <path d="${DOOR}" fill="url(#face)"/>
  <path d="${DOOR}" fill="none" stroke="url(#gleam)" stroke-width="3"/>
  <path d="${OPENING}" fill="url(#inside)"/>
  <g clip-path="url(#cut)">
    <path d="M0 0H512V512H0Z${OPENING}" fill-rule="evenodd" transform="translate(0 15)" fill="#2B1A12" opacity=".68" filter="url(#well)"/>
  </g>
  <path d="${OPENING}" fill="none" stroke="#FFFFFF" stroke-opacity=".3" stroke-width="2"/>
  ${HINGES.map(hinge).join("")}`;

const svg = (body, viewBox = "0 0 512 512") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" fill="none">${body}\n</svg>\n`;
const scaled = (scale) =>
  `<g transform="translate(256 256) scale(${scale}) translate(-262 -260)">${DOOR_ART}\n  </g>`;

// 1. App icon: the door on a parchment plate with rounded corners
const standardSvg = svg(`${DEFS}
  <rect width="512" height="512" rx="115" fill="url(#rim)"/>
  <rect x="9" y="9" width="494" height="494" rx="106" fill="url(#plate)"/>
  ${DOOR_ART}`);

// 2. Maskable: flat parchment to every edge. At 0.84 the whole mark, hinges
// included, stays inside the 204.8px circle that no Android mask cuts into.
const maskableSvg = svg(`${DEFS}
  <rect width="512" height="512" fill="${PARCHMENT}"/>
  ${scaled(0.84)}`);

// 3. Apple touch icon: square and opaque, because iOS rounds the corners itself
const appleSvg = svg(`${DEFS}
  <rect width="512" height="512" fill="url(#plate)"/>
  ${scaled(0.94)}`);

// 4. Browser tab: no plate and no hinges, which turn to mush at 16px
const faviconSvg = svg(
  `
  <style>.door{fill:#B94F37}@media (prefers-color-scheme:dark){.door{fill:#DA755C}}</style>
  <path class="door" d="${DOOR}"/>
  <path d="${OPENING}" fill="#FFFDF8"/>`,
  "102 70 360 360",
);

const renderPng = (source, size) =>
  sharp(Buffer.from(source), { density: 288 })
    .resize(size, size)
    .png({ compressionLevel: 9 })
    .toBuffer();

/** An .ico file is a small directory followed by ordinary PNGs. */
function toIco(images) {
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + i * 16;
    header.writeUInt8(size, at);
    header.writeUInt8(size, at + 1);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map(({ png }) => png)]);
}

async function generateIcons() {
  console.log("Generating DevVault icon suite...");
  fs.mkdirSync(ICONS_DIR, { recursive: true });

  const appleIcon = await renderPng(appleSvg, 180);
  const tabIcons = await Promise.all(
    [16, 32, 48].map(async (size) => ({ size, png: await renderPng(faviconSvg, size) })),
  );

  const files = [
    [path.join(ICONS_DIR, "icon.svg"), standardSvg],
    [path.join(ICONS_DIR, "favicon.svg"), faviconSvg],
    [path.join(ICONS_DIR, "icon-192x192.png"), await renderPng(standardSvg, 192)],
    [path.join(ICONS_DIR, "icon-512x512.png"), await renderPng(standardSvg, 512)],
    [path.join(ICONS_DIR, "maskable-icon-512x512.png"), await renderPng(maskableSvg, 512)],
    [path.join(ICONS_DIR, "apple-touch-icon.png"), appleIcon],
    [path.join(ROOT_DIR, "apple-touch-icon.png"), appleIcon],
    [path.join(ROOT_DIR, "favicon.ico"), toIco(tabIcons)],
  ];

  for (const [file, content] of files) {
    fs.writeFileSync(file, content);
    console.log(`✓ ${path.relative(ROOT_DIR, file)} (${(content.length / 1024).toFixed(1)} KB)`);
  }
}

generateIcons().catch((err) => {
  console.error("Error generating icons:", err);
  process.exit(1);
});
