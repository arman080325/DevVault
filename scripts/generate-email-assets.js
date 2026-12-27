/**
 * Draws the pictures DevVault's emails use, from the same logo shapes as the app.
 *
 *   public/email/<name>.gif        animated, plays once and rests on its last frame
 *   public/email/<name>-still.png  that last frame, for people who turn motion off
 *   public/email/logo.png          the logo beside the name at the top of every email
 *
 * Needs Playwright and ffmpeg, which the app itself does not use:
 *   node scripts/generate-email-assets.js [name ...]
 */
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");
const { chromium } = require("playwright");
const sharp = require("sharp");
const shapes = require("../src/components/layout/logo-shapes.json");

const OUT = path.resolve(__dirname, "../public/email");
const SCENE = pathToFileURL(path.join(__dirname, "email-assets/scene.html")).href;
const SIZE = { width: 1200, height: 480 };
const SCALE = 0.8; // 960 x 384 in the file, shown at 600 x 240 or less, so it stays sharp on phones
const FPS = 20;
const SECONDS = 3.2;

const ALL = [
  "verify-email",
  "reset-password",
  "magic-link",
  "change-email",
  "security-code",
  "password-changed",
  "sign-in-removed",
  "invitation",
  "feedback-received",
  "feedback-new",
  "feedback-status-new",
  "feedback-status-triaged",
  "feedback-status-in-progress",
  "feedback-status-resolved",
  "feedback-status-wont-fix",
  "feedback-reply",
];

async function render(browser, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `email-${name}-`));
  try {
    const page = await browser.newPage({ viewport: SIZE, deviceScaleFactor: SCALE });
    await page.goto(SCENE);
    await page.evaluate((value) => window.setShapes(value), shapes);
    const last = Math.round(FPS * SECONDS);
    for (let frame = 0; frame <= last; frame++) {
      await page.evaluate(([kind, t]) => window.draw(kind, t), [name, frame / FPS]);
      await page.screenshot({ path: path.join(dir, `${String(frame).padStart(3, "0")}.png`) });
    }
    await page.close();

    const gif = path.join(OUT, `${name}.gif`);
    execFileSync("ffmpeg", [
      "-loglevel", "error", "-y", "-framerate", String(FPS), "-i", path.join(dir, "%03d.png"),
      "-filter_complex", "split[a][b];[a]palettegen=max_colors=64:stats_mode=full[p];[b][p]paletteuse=dither=none:diff_mode=rectangle",
      "-loop", "-1", // Play once. Movement that never stops is hard to read beside.
      gif,
    ]);
    const still = path.join(OUT, `${name}-still.png`);
    await sharp(path.join(dir, `${String(last).padStart(3, "0")}.png`)).png({ palette: true, colours: 128 }).toFile(still);
    const kb = (file) => `${Math.round(fs.statSync(file).size / 1024)} KB`;
    console.log(`✓ ${name}.gif ${kb(gif)}, still ${kb(still)}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const asked = process.argv.slice(2);
  const unknown = asked.filter((name) => !ALL.includes(name));
  if (unknown.length) throw new Error(`Unknown name: ${unknown.join(", ")}. Choose from ${ALL.join(", ")}`);

  fs.mkdirSync(OUT, { recursive: true });
  await sharp(path.resolve(__dirname, "../public/icons/icon-512x512.png")).resize(120, 120).png({ palette: true }).toFile(path.join(OUT, "logo.png"));

  const queue = asked.length ? asked : [...ALL];
  const browser = await chromium.launch();
  try {
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (queue.length) await render(browser, queue.shift());
    }));
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
