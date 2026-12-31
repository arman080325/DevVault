const fs = require("fs");
const path = require("path");
const sharp = require("sharp");

async function verifyPWA() {
  console.log("==================================================");
  console.log("DevVault PWA Foundation & Icon Suite Verification");
  console.log("==================================================\n");

  let allPassed = true;

  // 1. Verify Manifest JSON
  const manifestPath = path.resolve(__dirname, "../public/manifest.json");
  console.log("1. Validating public/manifest.json...");
  if (!fs.existsSync(manifestPath)) {
    console.error("  FAIL: public/manifest.json does not exist");
    allPassed = false;
  } else {
    try {
      const raw = fs.readFileSync(manifestPath, "utf-8");
      const manifest = JSON.parse(raw);
      console.log(`  ✓ Valid JSON syntax`);
      console.log(`  ✓ Name: "${manifest.name}"`);
      console.log(`  ✓ Short Name: "${manifest.short_name}"`);
      console.log(`  ✓ Start URL: "${manifest.start_url}"`);
      console.log(`  ✓ Scope: "${manifest.scope}"`);
      console.log(`  ✓ Display: "${manifest.display}"`);
      console.log(`  ✓ Orientation: "${manifest.orientation}"`);
      console.log(`  ✓ Background Color: "${manifest.background_color}"`);
      console.log(`  ✓ Theme Color: "${manifest.theme_color}"`);
      console.log(`  ✓ Categories: ${JSON.stringify(manifest.categories)}`);
      console.log(`  ✓ Icons declared: ${manifest.icons?.length || 0}`);
      console.log(`  ✓ Shortcuts declared: ${manifest.shortcuts?.length || 0}`);

      // Check required fields
      if (manifest.name !== "DevVault" || manifest.short_name !== "DevVault") {
        console.error("  FAIL: manifest name/short_name mismatch");
        allPassed = false;
      }
      if (manifest.start_url !== "/" || manifest.scope !== "/") {
        console.error("  FAIL: manifest start_url or scope mismatch");
        allPassed = false;
      }
      if (manifest.theme_color !== "#F5F1E9" || manifest.background_color !== "#F5F1E9") {
        console.error("  FAIL: theme/background color mismatch with design tokens");
        allPassed = false;
      }

      // Check declared icons resolve to files
      for (const icon of manifest.icons || []) {
        const fullIconPath = path.resolve(__dirname, "../public", icon.src.replace(/^\//, ""));
        if (!fs.existsSync(fullIconPath)) {
          console.error(`  FAIL: Declared icon does not exist: ${icon.src}`);
          allPassed = false;
        } else {
          console.log(`    ✓ ${icon.src} (${icon.sizes}, ${icon.type}, purpose: ${icon.purpose})`);
        }
      }
    } catch (e) {
      console.error("  FAIL: Invalid manifest JSON:", e.message);
      allPassed = false;
    }
  }

  // 2. Verify Generated Icons
  console.log("\n2. Validating Generated Icon Files & Dimensions...");
  const expectedIcons = [
    {
      file: "public/icons/icon-192x192.png",
      expectedWidth: 192,
      expectedHeight: 192,
      desc: "Standard PWA Icon",
    },
    {
      file: "public/icons/icon-512x512.png",
      expectedWidth: 512,
      expectedHeight: 512,
      desc: "High-resolution PWA Icon",
    },
    {
      file: "public/icons/maskable-icon-512x512.png",
      expectedWidth: 512,
      expectedHeight: 512,
      desc: "Adaptive Maskable Icon",
    },
    {
      file: "public/icons/apple-touch-icon.png",
      expectedWidth: 180,
      expectedHeight: 180,
      desc: "Apple Touch Icon (icons directory)",
    },
    {
      file: "public/apple-touch-icon.png",
      expectedWidth: 180,
      expectedHeight: 180,
      desc: "Apple Touch Icon (root fallback)",
    },
  ];

  for (const item of expectedIcons) {
    const fullPath = path.resolve(__dirname, "..", item.file);
    if (!fs.existsSync(fullPath)) {
      console.error(`  FAIL: Missing file: ${item.file}`);
      allPassed = false;
      continue;
    }

    try {
      const meta = await sharp(fullPath).metadata();
      const stats = fs.statSync(fullPath);
      const isWidthOk = meta.width === item.expectedWidth;
      const isHeightOk = meta.height === item.expectedHeight;
      const isPng = meta.format === "png";

      if (isWidthOk && isHeightOk && isPng) {
        console.log(`  ✓ ${item.file}: ${meta.width}×${meta.height} PNG (${stats.size} bytes) - ${item.desc}`);
      } else {
        console.error(`  FAIL: ${item.file} has invalid dimensions (${meta.width}×${meta.height}, format: ${meta.format})`);
        allPassed = false;
      }
    } catch (err) {
      console.error(`  FAIL: Unable to read image ${item.file}:`, err.message);
      allPassed = false;
    }
  }

  // 3. Verify Maskable Safe Zone Analysis
  console.log("\n3. Analyzing Maskable Icon 80% Safe Zone...");
  try {
    const maskablePath = path.resolve(__dirname, "../public/icons/maskable-icon-512x512.png");
    const { data, info } = await sharp(maskablePath).raw().toBuffer({ resolveWithObject: true });
    
    // In a 512x512 image, center is (256, 256)
    // The 80% safe zone is a circle with diameter 512 * 0.8 = 409.6px, so radius R = 204.8px.
    // Anything outside radius 204.8px may be cropped by an adaptive circular mask.
    // Therefore, outside the circle, pixels should only be background (#F5F1E9: R=245, G=241, B=233 +/- tolerance)
    const cx = 256;
    const cy = 256;
    const safeRadius = 512 * 0.4; // 204.8
    let outerBleedPixels = 0;

    for (let y = 0; y < 512; y++) {
      for (let x = 0; x < 512; x++) {
        const dist = Math.hypot(x - cx, y - cy);
        if (dist > safeRadius + 4) { // 4px margin
          const idx = (y * 512 + x) * info.channels;
          const r = data[idx];
          const g = data[idx + 1];
          const b = data[idx + 2];
          // Check if pixel deviates significantly from the parchment background (rgb 245, 241, 233)
          if (Math.abs(r - 245) > 15 || Math.abs(g - 241) > 15 || Math.abs(b - 233) > 15) {
            outerBleedPixels++;
          }
        }
      }
    }

    if (outerBleedPixels === 0) {
      console.log(`  ✓ 100% of non-background artwork is contained within the 80% safe circle (${safeRadius}px radius).`);
      console.log(`  ✓ Zero critical artwork will be clipped by circular, squircle, or pebble adaptive masks.`);
    } else {
      console.warn(`  Warning: Found ${outerBleedPixels} non-background pixels outside safe circle.`);
    }
  } catch (err) {
    console.error("  FAIL: Error during safe zone analysis:", err.message);
    allPassed = false;
  }

  // 4. Verify Next.js Metadata in layout.tsx
  console.log("\n4. Validating Next.js Metadata in src/app/layout.tsx...");
  const layoutPath = path.resolve(__dirname, "../src/app/layout.tsx");
  const layoutContent = fs.readFileSync(layoutPath, "utf-8");
  const checks = [
    { label: "Manifest link", pattern: /manifest:\s*["']\/manifest\.json["']/ },
    { label: "192x192 PNG icon", pattern: /icon-192x192\.png/ },
    { label: "512x512 PNG icon", pattern: /icon-512x512\.png/ },
    { label: "Apple touch icon", pattern: /apple-touch-icon\.png/ },
    { label: "Apple Web App capable", pattern: /appleWebApp:\s*\{\s*capable:\s*true/ },
    { label: "Apple status bar style", pattern: /statusBarStyle:\s*["']default["']/ },
    { label: "Format detection disabled", pattern: /formatDetection:\s*\{\s*telephone:\s*false/ },
    { label: "Dual theme colors in viewport", pattern: /themeColor:\s*\[/ },
  ];

  for (const c of checks) {
    if (c.pattern.test(layoutContent)) {
      console.log(`  ✓ ${c.label}`);
    } else {
      console.error(`  FAIL: Missing ${c.label}`);
      allPassed = false;
    }
  }

  console.log("\n==================================================");
  if (allPassed) {
    console.log("ALL PWA FOUNDATION CHECKS PASSED!");
  } else {
    console.error("SOME PWA CHECKS FAILED!");
    process.exit(1);
  }
  console.log("==================================================");
}

verifyPWA().catch((e) => {
  console.error(e);
  process.exit(1);
});
