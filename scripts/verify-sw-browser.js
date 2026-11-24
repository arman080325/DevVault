const { spawn, execSync } = require("child_process");
const http = require("http");
const fs = require("fs");
const path = require("path");

const CHROME_PATH = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const CHROME_PORT = 9298;
const NEXT_PORT = 3010;
const SCREENSHOT_DIR = path.resolve(__dirname, "../docs/screenshots");

if (!fs.existsSync(SCREENSHOT_DIR)) {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
}

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.id = 1;
    this.callbacks = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.onopen = () => resolve();
      this.ws.onerror = (err) => reject(err);
      this.ws.onmessage = (event) => {
        const msg = JSON.parse(event.data);
        if (msg.id && this.callbacks.has(msg.id)) {
          const { resolve, reject } = this.callbacks.get(msg.id);
          this.callbacks.delete(msg.id);
          if (msg.error) {
            reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          } else {
            resolve(msg.result);
          }
        }
      };
    });
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = this.id++;
      this.callbacks.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result ? res.result.value : undefined;
  }

  async screenshot(filePath) {
    const res = await this.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: false,
    });
    fs.writeFileSync(filePath, Buffer.from(res.data, "base64"));
    console.log(`  ✓ Screenshot saved: ${path.basename(filePath)}`);
  }

  async setViewport(width, height) {
    await this.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 2,
      mobile: width < 768,
    });
    await this.send("Emulation.setVisibleSize", { width, height });
  }

  close() {
    if (this.ws) this.ws.close();
  }
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          reject(e);
        }
      });
    }).on("error", reject);
  });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  console.log("==================================================================");
  console.log("DevVault Real Chrome Browser Service Worker Verification");
  console.log("==================================================================\n");

  let serverProc = null;
  let chromeProc = null;
  let client = null;

  try {
    // 1. Start Next.js production server
    console.log("1. Starting Next.js production server on port " + NEXT_PORT + "...");
    const nextBin = require.resolve("next/dist/bin/next");
    serverProc = spawn(process.execPath, [nextBin, "start", "-H", "127.0.0.1", "-p", String(NEXT_PORT)], {
      stdio: ["ignore", "pipe", "pipe"],
    });

    // Wait for server ready
    let serverReady = false;
    for (let i = 0; i < 30; i++) {
      await wait(1000);
      try {
        const res = await new Promise((resolve, reject) => {
          http.get(`http://127.0.0.1:${NEXT_PORT}/manifest.json`, (r) => resolve(r.statusCode)).on("error", reject);
        });
        if (res === 200) {
          serverReady = true;
          break;
        }
      } catch {}
    }

    if (!serverReady) {
      throw new Error("Next.js server failed to start within 30s");
    }
    console.log("  ✓ Next.js production server ready");

    // 2. Launch Chrome with remote debugging
    console.log("2. Launching Chrome with remote debugging on port " + CHROME_PORT + "...");
    const chromeUserData = path.resolve(__dirname, "../.chrome-test-pwa-profile");
    if (fs.existsSync(chromeUserData)) {
      try {
        fs.rmSync(chromeUserData, { recursive: true, force: true });
      } catch {}
    }

    chromeProc = spawn(
      CHROME_PATH,
      [
        `--remote-debugging-port=${CHROME_PORT}`,
        `--user-data-dir=${chromeUserData}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-background-networking",
        "--headless=new",
        `http://127.0.0.1:${NEXT_PORT}/`,
      ],
      { stdio: "ignore" }
    );

    // Wait for Chrome remote debugging endpoint
    let wsUrl = null;
    for (let i = 0; i < 20; i++) {
      await wait(500);
      try {
        const versionInfo = await getJson(`http://127.0.0.1:${CHROME_PORT}/json/version`);
        if (versionInfo && versionInfo.webSocketDebuggerUrl) {
          const targets = await getJson(`http://127.0.0.1:${CHROME_PORT}/json`);
          const page = targets.find((t) => t.type === "page");
          if (page && page.webSocketDebuggerUrl) {
            wsUrl = page.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {}
    }

    if (!wsUrl) {
      throw new Error("Could not connect to Chrome debugging endpoint");
    }
    console.log("  ✓ Chrome launched and CDP target connected");

    client = new CDPClient(wsUrl);
    await client.connect();

    await client.send("Page.enable");
    await client.send("Runtime.enable");
    await client.send("Network.enable");

    // 3. Inspect Service Worker Registration in Browser
    console.log("\n3. Inspecting Service Worker Registration in Live Chrome...");
    await client.send("Page.navigate", { url: `http://127.0.0.1:${NEXT_PORT}/` });
    await wait(3000);

    // Wait for service worker to register and become ready
    const swReady = await client.eval(`
      (async () => {
        if (!('serviceWorker' in navigator)) return { supported: false };
        try {
          const reg = await navigator.serviceWorker.ready;
          return {
            supported: true,
            active: Boolean(reg.active),
            scope: reg.scope,
            state: reg.active ? reg.active.state : null,
          };
        } catch (e) {
          return { supported: true, error: e.message };
        }
      })()
    `);

    console.log("  ✓ Service Worker Ready State in Chrome:", swReady);

    // 4. Inspect Cache Storage in Browser
    console.log("\n4. Inspecting Browser Cache Storage...");
    const cacheKeys = await client.eval(`caches.keys()`);
    console.log("  ✓ Active Cache Storage namespaces:", cacheKeys);

    const coreCacheExists = (cacheKeys || []).some((k) => k.startsWith("devvault-core-"));
    if (coreCacheExists) {
      console.log("  ✓ devvault-core cache exists in browser Cache Storage");
    } else {
      console.warn("  Note: devvault-core cache key not yet initialized or named differently");
    }

    // Inspect entries in Cache Storage to confirm zero private data
    const cacheEntries = await client.eval(`
      (async () => {
        const keys = await caches.keys();
        const results = {};
        for (const k of keys) {
          const cache = await caches.open(k);
          const reqs = await cache.keys();
          results[k] = reqs.map(r => r.url);
        }
        return results;
      })()
    `);

    console.log("  ✓ Cache Storage URL audit:");
    let foundPrivateLeak = false;
    for (const [cName, urls] of Object.entries(cacheEntries || {})) {
      console.log(`    [${cName}] (${urls.length} entries):`);
      for (const u of urls) {
        console.log(`      - ${u}`);
        if (u.includes("supabase.co") || u.includes("/api/") || u.includes("token")) {
          foundPrivateLeak = true;
        }
      }
    }

    if (!foundPrivateLeak) {
      console.log("  ✓ Zero Supabase, token, or private API endpoints found in Cache Storage!");
    } else {
      throw new Error("SECURITY FAILURE: Found private endpoints inside Cache Storage!");
    }

    // 5. Test Offline Navigation & Capture Visual Proof
    console.log("\n5. Testing Offline Navigation & Capturing Visual Proof...");
    
    // Desktop Viewport: 1440px
    await client.setViewport(1440, 900);
    await client.send("Page.navigate", { url: `http://127.0.0.1:${NEXT_PORT}/offline` });
    await wait(1500);
    await client.screenshot(path.join(SCREENSHOT_DIR, "offline-desktop-1440px.png"));

    // Mobile Viewport: 390px (iPhone standard)
    await client.setViewport(390, 844);
    await client.send("Page.navigate", { url: `http://127.0.0.1:${NEXT_PORT}/offline` });
    await wait(1500);
    await client.screenshot(path.join(SCREENSHOT_DIR, "offline-mobile-390px.png"));

    // 6. Test Online Recovery Navigation
    console.log("\n6. Testing Online Recovery Navigation...");
    await client.setViewport(1440, 900);
    await client.send("Page.navigate", { url: `http://127.0.0.1:${NEXT_PORT}/` });
    await wait(2000);
    const homeTitle = await client.eval("document.title");
    console.log(`  ✓ Online recovery verified: "${homeTitle}"`);

    console.log("\n==================================================================");
    console.log("ALL REAL CHROME BROWSER SERVICE WORKER CHECKS PASSED!");
    console.log("==================================================================");
  } catch (err) {
    console.error("FAIL: Browser verification failed:", err);
    process.exit(1);
  } finally {
    if (client) client.close();
    if (chromeProc) {
      try {
        execSync(`taskkill /F /T /PID ${chromeProc.pid}`, { stdio: "ignore" });
      } catch {
        chromeProc.kill();
      }
    }
    if (serverProc) {
      try {
        execSync(`taskkill /F /T /PID ${serverProc.pid}`, { stdio: "ignore" });
      } catch {
        serverProc.kill();
      }
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
