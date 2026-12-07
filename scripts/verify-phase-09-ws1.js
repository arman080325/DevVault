/**
 * DevVault — Phase 09 Workstream 1 Verification Suite
 * Production Health Endpoint (OPS-02), Security Headers & CSP (OPS-03),
 * and GitHub Actions CI/CD Quality Gates (OPS-04)
 *
 * Test classifications:
 *   [Unit]   — Direct execution of health/security helpers & route handler via jiti
 *   [Static] — Configuration, workflow, and package.json contract verification
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const CYAN = "\x1b[36m";
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";

let passCount = 0;
let failCount = 0;

const ROOT_DIR = path.resolve(__dirname, "..");

function readText(relPath) {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), "utf-8");
}

function it(description, fn) {
  try {
    fn();
    console.log(`  ${GREEN}✓${RESET} ${description}`);
    passCount++;
  } catch (err) {
    console.error(`  ${RED}✗${RESET} ${description}`);
    console.error(`    ${RED}${err && err.stack ? err.message : String(err)}${RESET}`);
    failCount++;
  }
}

async function itAsync(description, fn) {
  try {
    await fn();
    console.log(`  ${GREEN}✓${RESET} ${description}`);
    passCount++;
  } catch (err) {
    console.error(`  ${RED}✗${RESET} ${description}`);
    console.error(`    ${RED}${err && err.stack ? err.message : String(err)}${RESET}`);
    failCount++;
  }
}

const jiti = require("jiti")(ROOT_DIR, {
  alias: { "@": path.join(ROOT_DIR, "src") },
  interopDefault: true,
  requireCache: true,
});

const { evaluateHealthStatus, isRuntimeConfigurationPresent } = jiti(
  "@/lib/health/health-check"
);
const { GET: healthGET } = jiti("@/app/api/health/route");
const { buildSecurityHeaders, buildContentSecurityPolicy } = jiti(
  "@/lib/security/headers"
);

async function run() {
  console.log(`\n${BOLD}${CYAN}=== Phase 09 Workstream 1 Verification Suite ===${RESET}\n`);

  // ─── WS1-A: Health Endpoint (OPS-02) ────────────────────────────────────────
  console.log(`${BOLD}WS1-A: Production Health Endpoint (OPS-02)${RESET}`);

  await itAsync("[Unit] GET /api/health returns 200, Cache-Control: no-store, and sanitized JSON when configured", async () => {
    const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const prevKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example-project.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "eyJ_mock_public_anon_key_123456";

    try {
      const response = await healthGET();
      assert.strictEqual(response.status, 200);
      assert.strictEqual(response.headers.get("cache-control"), "no-store");

      const body = await response.json();
      const rawJson = JSON.stringify(body);
      assert.strictEqual(body.status, "ok");
      assert.strictEqual(body.service, "devvault");
      assert.strictEqual(body.checks.liveness, "ok");
      assert.strictEqual(body.checks.configuration, "ok");
      assert.ok(Date.parse(body.timestamp) > 0, "timestamp must be valid ISO date");

      // Must never leak URLs, keys, env var names, or paths
      assert.ok(!rawJson.includes("example-project.supabase.co"));
      assert.ok(!rawJson.includes("eyJ_mock"));
      assert.ok(!rawJson.includes("NEXT_PUBLIC_"));
    } finally {
      if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
      if (prevKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevKey;
    }
  });

  await itAsync("[Unit] GET /api/health returns 503 degraded when required runtime config is missing or placeholder", async () => {
    const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const prevKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    try {
      const response = await healthGET();
      assert.strictEqual(response.status, 503);
      assert.strictEqual(response.headers.get("cache-control"), "no-store");

      const body = await response.json();
      assert.strictEqual(body.status, "degraded");
      assert.strictEqual(body.checks.liveness, "ok");
      assert.strictEqual(body.checks.configuration, "degraded");

      // Placeholder URL must also fail readiness
      assert.strictEqual(
        isRuntimeConfigurationPresent({
          NEXT_PUBLIC_SUPABASE_URL: "https://your-project-ref.supabase.co",
          NEXT_PUBLIC_SUPABASE_ANON_KEY: "some-key",
        }),
        false
      );
      const evalDegraded = evaluateHealthStatus({});
      assert.strictEqual(evalDegraded.statusCode, 503);
    } finally {
      if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
      if (prevKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevKey;
    }
  });

  it("[Static] Health route does not perform DB queries or mutations", () => {
    const src = readText("src/app/api/health/route.ts");
    assert.ok(!src.includes("supabase"), "Health route must not query Supabase on every probe");
    assert.ok(src.includes('"no-store"'), "Health route sets Cache-Control: no-store");
  });

  // ─── WS1-B: HTTP Security Headers & CSP (OPS-03) ────────────────────────────
  console.log(`\n${BOLD}WS1-B: HTTP Security Headers & CSP (OPS-03)${RESET}`);

  it("[Unit] Production security headers include all required headers without duplicates or unsafe-eval", () => {
    const headers = buildSecurityHeaders(true);
    const map = new Map();
    for (const h of headers) {
      const k = h.key.toLowerCase();
      assert.ok(!map.has(k), `Duplicate header key detected: ${h.key}`);
      map.set(k, h.value);
    }

    assert.strictEqual(map.get("x-content-type-options"), "nosniff");
    assert.strictEqual(map.get("x-frame-options"), "DENY");
    assert.strictEqual(map.get("referrer-policy"), "strict-origin-when-cross-origin");
    assert.ok(map.get("permissions-policy").includes("camera=()"));

    const hsts = map.get("strict-transport-security");
    assert.strictEqual(hsts, "max-age=31536000");
    assert.ok(!hsts.includes("includeSubDomains"), "HSTS must omit includeSubDomains until verified");
    assert.ok(!hsts.includes("preload"), "HSTS must omit preload until verified");

    const csp = map.get("content-security-policy");
    assert.ok(csp.includes("default-src 'self'"));
    assert.ok(!csp.includes("'unsafe-eval'"), "Production CSP must not allow unsafe-eval");
    assert.ok(csp.includes("https://fonts.googleapis.com"));
    assert.ok(csp.includes("https://fonts.gstatic.com"));
    assert.ok(csp.includes("https://*.supabase.co"));
    assert.ok(csp.includes("wss://*.supabase.co"));
    assert.ok(csp.includes("worker-src 'self'"));
    assert.ok(csp.includes("manifest-src 'self'"));
    assert.ok(csp.includes("frame-ancestors 'none'"));
    assert.ok(csp.includes("object-src 'none'"));
    assert.ok(csp.includes("upgrade-insecure-requests"));
  });

  it("[Unit] Development CSP stays usable for Next.js HMR and omits HSTS", () => {
    const devHeaders = buildSecurityHeaders(false);
    assert.ok(!devHeaders.some((h) => h.key.toLowerCase() === "strict-transport-security"));
    const devCsp = buildContentSecurityPolicy(false);
    assert.ok(devCsp.includes("'unsafe-eval'"));
    assert.ok(devCsp.includes("ws: wss:"));
  });

  it("[Static] next.config.ts preserves images/reactStrictMode and wires buildSecurityHeaders", () => {
    const cfgSrc = readText("next.config.ts");
    assert.ok(cfgSrc.includes("reactStrictMode: true"));
    assert.ok(cfgSrc.includes("avatars.githubusercontent.com"));
    assert.ok(cfgSrc.includes("async headers()"));
    assert.ok(cfgSrc.includes("buildSecurityHeaders()"));
  });

  // ─── WS1-C: GitHub Actions CI/CD Quality Gates (OPS-04) ─────────────────────
  console.log(`\n${BOLD}WS1-C: GitHub Actions CI/CD Quality Gates (OPS-04)${RESET}`);

  it("[Static] .github/workflows/ci.yml has valid triggers, least privilege, existing scripts, and no deploy steps", () => {
    const ciSrc = readText(".github/workflows/ci.yml");
    const pkg = JSON.parse(readText("package.json"));

    assert.ok(ciSrc.includes("pull_request:") && ciSrc.includes("push:"));
    assert.ok(ciSrc.includes("- main"));
    assert.ok(ciSrc.includes("contents: read"), "CI must use least-privilege contents: read");
    assert.ok(ciSrc.includes("node-version: 22"));
    assert.ok(ciSrc.includes("npm ci"));

    for (const scriptName of ["type-check", "lint", "build"]) {
      assert.ok(pkg.scripts[scriptName], `package.json missing script ${scriptName}`);
      assert.ok(ciSrc.includes(`npm run ${scriptName}`), `ci.yml missing npm run ${scriptName}`);
    }

    // Verify every script path referenced in ci.yml exists on disk
    const scriptMatches = ciSrc.match(/scripts\/verify-[a-z0-9-]+\.js/g) || [];
    assert.ok(scriptMatches.length >= 18, "ci.yml must run all Phase 05-09 WS1 verification suites");
    for (const rel of scriptMatches) {
      assert.ok(fs.existsSync(path.join(ROOT_DIR, rel)), `Referenced script missing: ${rel}`);
    }

    // Must not deploy or invoke Vercel CLI
    assert.ok(!ciSrc.toLowerCase().includes("vercel deploy"));
    assert.ok(!ciSrc.toLowerCase().includes("amondnet/vercel-action"));
  });

  console.log(`\n${BOLD}Results:${RESET} ${GREEN}${passCount} passed${RESET}, ${failCount > 0 ? RED : GREEN}${failCount} failed${RESET}\n`);
  process.exit(failCount > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});

