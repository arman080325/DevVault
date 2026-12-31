const { spawn } = require("child_process");
const http = require("http");

const PORT = 3010;

function fetchUrl(path) {
  return new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${PORT}${path}`, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          data,
        });
      });
    }).on("error", reject);
  });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function run() {
  console.log("Starting Next.js production server on port " + PORT + "...");
  const nextBin = require.resolve("next/dist/bin/next");
  const server = spawn(process.execPath, [nextBin, "start", "-H", "127.0.0.1", "-p", String(PORT)], {
    stdio: ["ignore", "pipe", "pipe"],
  });

  server.stdout.on("data", (d) => process.stdout.write(d.toString()));
  server.stderr.on("data", (d) => process.stderr.write(d.toString()));

  // Wait for server ready
  let ready = false;
  for (let i = 0; i < 15; i++) {
    await wait(1000);
    try {
      const res = await fetchUrl("/manifest.json");
      if (res.status === 200) {
        ready = true;
        break;
      }
    } catch (e) {
      if (i % 3 === 0) console.log("probe attempt " + i + ":", e.message || e.code);
    }
  }

  if (!ready) {
    console.error("FAIL: Server failed to start within 30 seconds");
    server.kill();
    process.exit(1);
  }

  console.log("Server ready. Probing PWA foundation endpoints:\n");

  const endpoints = [
    { path: "/manifest.json", expectedType: "json" },
    { path: "/sw.js", expectedType: "javascript" },
    { path: "/offline", expectedType: "text/html" },
    { path: "/icons/icon-192x192.png", expectedType: "image/png" },
    { path: "/icons/icon-512x512.png", expectedType: "image/png" },
    { path: "/icons/maskable-icon-512x512.png", expectedType: "image/png" },
    { path: "/icons/apple-touch-icon.png", expectedType: "image/png" },
    { path: "/apple-touch-icon.png", expectedType: "image/png" },
    { path: "/icons/icon.svg", expectedType: "image/svg+xml" },
    { path: "/icons/favicon.svg", expectedType: "image/svg+xml" },
    { path: "/favicon.ico", expectedType: "image/x-icon" },
  ];

  let passed = true;

  for (const ep of endpoints) {
    try {
      const res = await fetchUrl(ep.path);
      const ct = res.headers["content-type"] || "";
      if (res.status === 200) {
        console.log(`✓ ${ep.path}: 200 OK (${ct})`);
      } else {
        console.error(`FAIL: ${ep.path} returned status ${res.status}`);
        passed = false;
      }
    } catch (err) {
      console.error(`FAIL: Error fetching ${ep.path}:`, err.message);
      passed = false;
    }
  }

  // Check HTML tags in root
  try {
    const htmlRes = await fetchUrl("/");
    const html = htmlRes.data;
    
    console.log("\nInspecting Head Meta Tags in HTML:");
    const metaMatches = html.match(/<meta[^>]+>/g) || [];
    metaMatches.forEach((m) => console.log("  " + m));
    const linkMatches = html.match(/<link[^>]+>/g) || [];
    linkMatches.forEach((l) => console.log("  " + l));

    const manifestTag = html.includes('rel="manifest"') && html.includes('href="/manifest.json"');
    const appleIconTag = html.includes('rel="apple-touch-icon"');
    const appleWebAppTag = html.includes('name="apple-mobile-web-app-title"') || html.includes('name="apple-mobile-web-app-capable"');

    console.log(`\nHTML Metadata Injection Check:`);
    console.log(`  ${manifestTag ? "✓" : "FAIL:"} <link rel="manifest" href="/manifest.json">`);
    console.log(`  ${appleIconTag ? "✓" : "FAIL:"} <link rel="apple-touch-icon" ...>`);
    console.log(`  ${appleWebAppTag ? "✓" : "FAIL:"} Apple Web App meta tags`);

    if (!manifestTag || !appleIconTag || !appleWebAppTag) {
      passed = false;
    }
  } catch (err) {
    console.error("FAIL: Error fetching / HTML:", err.message);
    passed = false;
  }

  // Terminate server cleanly
  console.log("\nShutting down test server...");
  try {
    const { execSync } = require("child_process");
    execSync(`taskkill /F /T /PID ${server.pid}`, { stdio: "ignore" });
  } catch {
    server.kill();
  }

  if (!passed) {
    console.error("Asset serving verification failed!");
    process.exit(1);
  }

  console.log("ALL ASSET SERVING CHECKS PASSED!");
  process.exit(0);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
