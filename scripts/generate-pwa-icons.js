const fs = require("fs");
const path = require("path");
const sharp = require("sharp");

const ICONS_DIR = path.resolve(__dirname, "../public/icons");
const ROOT_DIR = path.resolve(__dirname, "../public");

// Canonical artwork elements from public/icons/icon.svg
const VAULT_ARTWORK_PATHS = `
  <!-- Outer Chamfered Vault Boundary -->
  <path
    d="M148 64 h216 l96 96 v192 l-96 96 H148 l-96-96 V160 l96-96 z"
    stroke="#f1ece2"
    stroke-width="24"
    stroke-linejoin="round"
    fill="#211e1a"
  />

  <!-- Vault Door Arch (D Monogram) -->
  <path
    d="M176 144 v224 h88 a112 112 0 0 0 0-224 H176 z"
    stroke="#f1ece2"
    stroke-width="20"
    stroke-linejoin="round"
    fill="#f1ece2"
    fill-opacity="0.08"
  />

  <!-- Vault Locking Bolt (V Monogram) -->
  <path
    d="M256 244 L320 368 L384 244"
    stroke="#b6503a"
    stroke-width="26"
    stroke-linecap="round"
    stroke-linejoin="round"
  />

  <!-- Central Tumbler Keystone -->
  <circle cx="256" cy="256" r="32" fill="#b6503a" />
  <circle cx="256" cy="256" r="14" fill="#171512" />
`;

// 1. Standard SVG: Original rounded square with border
const standardSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" fill="none">
  <!-- DevVault App Icon: Warm Espresso and Rust Keystone Vault -->
  <rect width="512" height="512" rx="112" fill="#171512" />
  <rect x="24" y="24" width="464" height="464" rx="88" stroke="#3c3730" stroke-width="4" stroke-opacity="0.6" fill="none" />
  ${VAULT_ARTWORK_PATHS}
</svg>`;

// 2. Maskable SVG: Solid edge-to-edge background with artwork scaled within the central 80% safe zone
// Safe zone diameter = 512 * 0.8 = 409.6px (radius = 204.8px from center 256, 256).
// Artwork is scaled by 0.82 so every stroke, corner, and path falls within radius <= 186px (< 204.8px safe radius).
// The outer boundary rectangle is omitted in maskable to ensure the adaptive device mask frames the vault icon cleanly.
const maskableSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" fill="none">
  <!-- Solid edge-to-edge Warm Espresso background for adaptive masking -->
  <rect width="512" height="512" fill="#171512" />
  <g transform="translate(256, 256) scale(0.82) translate(-256, -256)">
    ${VAULT_ARTWORK_PATHS}
  </g>
</svg>`;

// 3. Apple Touch Icon SVG: Opaque background (no transparent rounded corners to avoid black iOS artifacts)
// Apple applies its own squircle mask, so the background must extend to edges.
const appleSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" fill="none">
  <rect width="512" height="512" fill="#171512" />
  <g transform="translate(256, 256) scale(0.85) translate(-256, -256)">
    <rect x="24" y="24" width="464" height="464" rx="88" stroke="#3c3730" stroke-width="4" stroke-opacity="0.6" fill="none" />
    ${VAULT_ARTWORK_PATHS}
  </g>
</svg>`;

async function generateIcons() {
  console.log("Generating DevVault PWA Icon Suite...");

  if (!fs.existsSync(ICONS_DIR)) {
    fs.mkdirSync(ICONS_DIR, { recursive: true });
  }

  const targets = [
    {
      name: "icon-192x192.png",
      svg: standardSvg,
      size: 192,
      path: path.join(ICONS_DIR, "icon-192x192.png"),
      desc: "Standard PWA icon (192×192)",
    },
    {
      name: "icon-512x512.png",
      svg: standardSvg,
      size: 512,
      path: path.join(ICONS_DIR, "icon-512x512.png"),
      desc: "High-resolution PWA icon (512×512)",
    },
    {
      name: "maskable-icon-512x512.png",
      svg: maskableSvg,
      size: 512,
      path: path.join(ICONS_DIR, "maskable-icon-512x512.png"),
      desc: "Adaptive maskable icon with 80% safe-zone (512×512)",
    },
    {
      name: "apple-touch-icon.png",
      svg: appleSvg,
      size: 180,
      path: path.join(ICONS_DIR, "apple-touch-icon.png"),
      desc: "iOS Home Screen apple-touch-icon (180×180)",
    },
    {
      name: "apple-touch-icon.png (root fallback)",
      svg: appleSvg,
      size: 180,
      path: path.join(ROOT_DIR, "apple-touch-icon.png"),
      desc: "iOS root fallback apple-touch-icon (180×180)",
    },
  ];

  for (const t of targets) {
    await sharp(Buffer.from(t.svg))
      .resize(t.size, t.size)
      .png({ compressionLevel: 9, quality: 100 })
      .toFile(t.path);

    const meta = await sharp(t.path).metadata();
    console.log(`✓ ${t.name}: ${meta.width}×${meta.height} (${meta.format}) - ${t.desc}`);
  }

  console.log("\nAll icons generated successfully!");
}

generateIcons().catch((err) => {
  console.error("Error generating icons:", err);
  process.exit(1);
});
