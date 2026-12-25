/**
 * DevVault — Local Supabase CSP Allowlist Verification Suite
 *
 * Verifies resolveLocalSupabaseConnectOrigin and buildContentSecurityPolicy
 * across all 12 required production-denial and local-allowlist scenarios.
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

function loadHeadersModule() {
  const filePath = path.resolve(__dirname, "../src/lib/security/headers.ts");
  const source = fs.readFileSync(filePath, "utf8");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });
  const mod = { exports: {} };
  const wrapper = new Function("exports", "require", "module", transpiled.outputText);
  wrapper(mod.exports, require, mod);
  return mod.exports;
}

const { resolveLocalSupabaseConnectOrigin, buildContentSecurityPolicy } = loadHeadersModule();

const EXPECTED_PROD_CONNECT = "connect-src 'self' https://*.supabase.co wss://*.supabase.co;";
const cases = [
  {
    name: "Explicit flag absent -> no loopback origin added",
    env: { NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321" },
    expectedOrigin: null,
  },
  {
    name: "Flag is false -> no loopback origin added",
    env: { DEVVAULT_LOCAL_SUPABASE_CSP: "false", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321" },
    expectedOrigin: null,
  },
  {
    name: "Valid local 127.0.0.1:54321 + flag + no Vercel env -> exact origin added",
    env: { DEVVAULT_LOCAL_SUPABASE_CSP: "true", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321" },
    expectedOrigin: "http://127.0.0.1:54321",
  },
  {
    name: "Valid localhost:54321 + flag + no Vercel env -> exact origin added",
    env: { DEVVAULT_LOCAL_SUPABASE_CSP: "true", NEXT_PUBLIC_SUPABASE_URL: "http://localhost:54321" },
    expectedOrigin: "http://localhost:54321",
  },
  {
    name: "Arbitrary public HTTP hostname -> rejected",
    env: { DEVVAULT_LOCAL_SUPABASE_CSP: "true", NEXT_PUBLIC_SUPABASE_URL: "http://evil.example.com:54321" },
    expectedOrigin: null,
  },
  {
    name: "Arbitrary port -> rejected",
    env: { DEVVAULT_LOCAL_SUPABASE_CSP: "true", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54322" },
    expectedOrigin: null,
  },
  {
    name: "HTTPS URL -> rejected",
    env: { DEVVAULT_LOCAL_SUPABASE_CSP: "true", NEXT_PUBLIC_SUPABASE_URL: "https://127.0.0.1:54321" },
    expectedOrigin: null,
  },
  {
    name: "URL credentials present -> rejected",
    env: { DEVVAULT_LOCAL_SUPABASE_CSP: "true", NEXT_PUBLIC_SUPABASE_URL: "http://user:pass@127.0.0.1:54321" },
    expectedOrigin: null,
  },
  {
    name: "URL query present -> rejected",
    env: { DEVVAULT_LOCAL_SUPABASE_CSP: "true", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321/?foo=bar" },
    expectedOrigin: null,
  },
  {
    name: "URL fragment present -> rejected",
    env: { DEVVAULT_LOCAL_SUPABASE_CSP: "true", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321/#frag" },
    expectedOrigin: null,
  },
  {
    name: "VERCEL=1 -> rejected",
    env: { DEVVAULT_LOCAL_SUPABASE_CSP: "true", VERCEL: "1", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321" },
    expectedOrigin: null,
  },
  {
    name: "VERCEL_ENV=production -> rejected",
    env: { DEVVAULT_LOCAL_SUPABASE_CSP: "true", VERCEL_ENV: "production", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321" },
    expectedOrigin: null,
  },
  {
    name: "VERCEL_ENV=preview -> rejected",
    env: { DEVVAULT_LOCAL_SUPABASE_CSP: "true", VERCEL_ENV: "preview", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321" },
    expectedOrigin: null,
  },
];

let passed = 0;
for (const c of cases) {
  const origin = resolveLocalSupabaseConnectOrigin(c.env);
  assert.equal(origin, c.expectedOrigin, `Failed origin check: ${c.name}`);

  const csp = buildContentSecurityPolicy(true, undefined, c.env);
  if (c.expectedOrigin === null) {
    assert.ok(csp.includes(EXPECTED_PROD_CONNECT), `Expected unchanged production connect-src for: ${c.name}`);
    assert.ok(!csp.includes("127.0.0.1") && !csp.includes("localhost"), `Unexpected loopback origin in CSP for: ${c.name}`);
  } else {
    assert.ok(
      csp.includes(`connect-src 'self' https://*.supabase.co wss://*.supabase.co ${c.expectedOrigin};`),
      `Expected ${c.expectedOrigin} in connect-src for: ${c.name}`
    );
  }
  // Other directives remain unchanged
  assert.ok(csp.includes("default-src 'self'"));
  assert.ok(csp.includes("object-src 'none'"));
  assert.ok(csp.includes("form-action 'self' https://*.supabase.co"));
  assert.ok(csp.includes("frame-ancestors 'none'"));
  passed++;
  console.log(`  PASS: ${c.name}`);
}

console.log(`\nCSP Verification Complete: ${passed}/${cases.length} passed`);
