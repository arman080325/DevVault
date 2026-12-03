/**
 * DevVault — Phase 08 Workstream 4 Verification Suite
 * Runtime Isolation, Metadata Deadlines & API Security Hardening
 * (RT-01, RT-02, RT-03, RT-04)
 *
 * Test classifications:
 *   [Unit]           — Direct execution of TS helpers via jiti
 *   [Mocked Fetch]   — Execution against deterministic mock Response / ReadableStream
 *   [Mocked Backend] — Execution with injected mock distributed rate-limit backend
 *   [Mocked Auth]    — Execution against mocked Supabase server auth client
 *   [Static]         — Source code contract / security hygiene check
 *
 * Note: Live distributed Redis/Upstash across multiple server instances and live
 * external network calls were NOT performed on this machine.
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

function readSource(relPath) {
  return fs.readFileSync(path.resolve(__dirname, "..", relPath), "utf-8");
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

const jiti = require("jiti")(process.cwd(), {
  alias: { "@": path.resolve(__dirname, "..", "src") },
  interopDefault: true,
  requireCache: true,
});

const {
  SlidingWindowRateLimiter,
  ConfigurableMetadataRateLimiter,
} = jiti("@/lib/metadata/rate-limiter");
const { MetadataCache, metadataCache } = jiti("@/lib/metadata/metadata-cache");
const { MetadataExtractor } = jiti("@/lib/metadata/extractor");
const { safeFetch, safeFetchJson } = jiti("@/lib/metadata/safe-fetch");
const {
  CancelledError,
  ContentTypeError,
  HTTPError,
  InvalidURLError,
  NetworkError,
  RedirectLimitError,
  SizeLimitError,
  SSRFError,
  TimeoutError,
} = jiti("@/lib/metadata/errors");
const {
  isProductionLikeRuntime,
  isDevTestAuthEnabled,
  verifyDevTestToken,
  authenticateMetadataRequest,
  DEV_TEST_USER_ID,
} = jiti("@/lib/metadata/auth-config");

function makeSampleMetadata(overrides = {}) {
  return {
    title: "Sample Title",
    description: "Sample Description",
    image: "https://example.com/img.png",
    siteName: "Example",
    sourceUrl: "https://example.com/post",
    canonicalUrl: "https://example.com/post",
    platform: "WEBSITE",
    contentType: "article",
    author: "Author",
    publishedAt: null,
    extractionStatus: "success",
    confidence: 0.9,
    extractedAt: new Date().toISOString(),
    ...overrides,
  };
}

function makeMockResponse({ status = 200, statusText = "OK", headers = {}, bodyText = "" } = {}) {
  let cancelCount = 0;
  const encoded = new TextEncoder().encode(bodyText);
  const body = {
    getReader() {
      let readDone = false;
      return {
        async read() {
          if (readDone) return { done: true, value: undefined };
          readDone = true;
          return { done: false, value: encoded };
        },
        async cancel() {
          cancelCount++;
        },
      };
    },
    async cancel() {
      cancelCount++;
    },
  };

  const headerMap = new Map();
  for (const [k, v] of Object.entries(headers)) {
    headerMap.set(k.toLowerCase(), String(v));
  }

  return {
    status,
    statusText,
    ok: status >= 200 && status < 300,
    bodyUsed: false,
    body,
    headers: {
      get: (k) => headerMap.get(String(k).toLowerCase()) ?? null,
      entries: () => headerMap.entries(),
    },
    getCancelCount: () => cancelCount,
  };
}

async function run() {
  console.log(`\n${BOLD}${CYAN}=== Phase 08 Workstream 4 Verification Suite ===${RESET}\n`);

  // ─── RT-01: Rate Limiter & Cache Runtime Isolation ──────────────────────────
  console.log(`${BOLD}RT-01: Rate Limiter & Cache Runtime Isolation${RESET}`);

  await itAsync("[Unit] Cache enforces TTL expiration and bounded LRU retention", async () => {
    const cache = new MetadataCache(2, 50);
    cache.set("https://example.com/1?utm_source=x", makeSampleMetadata({ title: "One" }));
    cache.set("https://example.com/2", makeSampleMetadata({ title: "Two" }));
    // Touch /1 so /2 becomes LRU
    assert.strictEqual(cache.get("https://example.com/1")?.title, "One");
    cache.set("https://example.com/3", makeSampleMetadata({ title: "Three" }));

    assert.strictEqual(cache.size(), 2);
    assert.strictEqual(cache.get("https://example.com/2"), null, "LRU entry evicted");
    assert.strictEqual(cache.get("https://example.com/1")?.title, "One");

    // Wait for TTL expiry
    await new Promise((r) => setTimeout(r, 70));
    assert.strictEqual(cache.get("https://example.com/1"), null, "Expired entry evicted");
  });

  await itAsync("[Unit] Process-local rate limiter enforces limits, window expiration, and maxKeys bound", async () => {
    const limiter = new SlidingWindowRateLimiter(2, 60, 2);
    const r1 = limiter.check("user-1");
    const r2 = limiter.check("user-1");
    const r3 = limiter.check("user-1");
    assert.strictEqual(r1.limited, false);
    assert.strictEqual(r1.enforcementMode, "process-local");
    assert.strictEqual(r2.remaining, 0);
    assert.strictEqual(r3.limited, true);

    // Bounded maxKeys eviction
    limiter.check("user-2");
    limiter.check("user-3");
    assert.ok(limiter.size() <= 2, "Rate limiter map stays bounded by maxKeys");

    // Wait for window expiry
    await new Promise((r) => setTimeout(r, 75));
    const r4 = limiter.check("user-1");
    assert.strictEqual(r4.limited, false);
  });

  await itAsync("[Mocked Backend] ConfigurableMetadataRateLimiter distinguishes distributed vs process-local fallback", async () => {
    const localOnly = new ConfigurableMetadataRateLimiter(null);
    const localRes = await localOnly.check("u1");
    assert.strictEqual(localOnly.mode, "process-local");
    assert.strictEqual(localRes.enforcementMode, "process-local");

    const mockDistributed = {
      mode: "distributed",
      async check() {
        return {
          limited: false,
          remaining: 29,
          resetMs: 60000,
          totalLimit: 30,
          enforcementMode: "distributed",
        };
      },
      async reset() {},
    };
    const distLimiter = new ConfigurableMetadataRateLimiter(mockDistributed);
    const distRes = await distLimiter.check("u1");
    assert.strictEqual(distLimiter.mode, "distributed");
    assert.strictEqual(distRes.enforcementMode, "distributed");

    // Backend failure falls back safely and reports process-local
    distLimiter.setBackend({
      mode: "distributed",
      async check() {
        throw new Error("Distributed store unreachable");
      },
      async reset() {},
    });
    const fallbackRes = await distLimiter.check("u1");
    assert.strictEqual(fallbackRes.enforcementMode, "process-local");
  });

  await itAsync("[Unit] Concurrent extractions for the same URL are deduplicated in-flight", async () => {
    metadataCache.clear();
    const extractor = new MetadataExtractor();
    let providerCalls = 0;

    extractor.registerProvider({
      name: "website",
      priority: 0,
      supports: () => true,
      async extract() {
        providerCalls++;
        await new Promise((r) => setTimeout(r, 25));
        return makeSampleMetadata({ title: "Deduped" });
      },
    });

    const [a, b, c] = await Promise.all([
      extractor.extract("https://example.com/dedupe"),
      extractor.extract("https://example.com/dedupe?utm_medium=social"),
      extractor.extract("https://example.com/dedupe"),
    ]);

    assert.strictEqual(providerCalls, 1, "Provider invoked only once for concurrent burst");
    assert.strictEqual(a.title, "Deduped");
    assert.strictEqual(b.title, "Deduped");
    assert.strictEqual(c.title, "Deduped");
  });

  // ─── RT-02: Global Metadata Extraction Deadline ─────────────────────────────
  console.log(`\n${BOLD}RT-02: Global Metadata Extraction Deadline${RESET}`);

  await itAsync("[Unit] Global deadline caps stacked primary + fallback providers and passes remaining budget", async () => {
    metadataCache.clear();
    const extractor = new MetadataExtractor();
    const observedBudgets = [];

    extractor.registerProvider({
      name: "github",
      priority: 30,
      supports: (u) => u.hostname === "github.com",
      async extract(_url, opts) {
        observedBudgets.push({ stage: "primary", timeoutMs: opts?.timeoutMs, deadlineAt: opts?.deadlineAt });
        await new Promise((r) => setTimeout(r, 50));
        throw new NetworkError("Simulated primary failure");
      },
    });
    extractor.registerProvider({
      name: "website",
      priority: 0,
      supports: () => true,
      async extract(_url, opts) {
        observedBudgets.push({ stage: "fallback", timeoutMs: opts?.timeoutMs, deadlineAt: opts?.deadlineAt });
        await new Promise((r) => setTimeout(r, 300));
        return makeSampleMetadata({ title: "Too Late" });
      },
    });

    await assert.rejects(
      () => extractor.extract("https://github.com/org/repo", { timeoutMs: 220, skipCache: true }),
      (err) => err instanceof TimeoutError && err.code === "TIMEOUT" && err.statusCode === 504
    );

    assert.strictEqual(observedBudgets.length, 2);
    assert.strictEqual(observedBudgets[0].deadlineAt, observedBudgets[1].deadlineAt);
    assert.ok(observedBudgets[1].timeoutMs < observedBudgets[0].timeoutMs, "Fallback receives shrunk remaining budget");
  });

  await itAsync("[Unit] External AbortSignal cancels extraction, prevents late results, and cleans up listeners", async () => {
    metadataCache.clear();
    const extractor = new MetadataExtractor();
    let providerAborted = false;
    let providerResolvedLate = false;

    extractor.registerProvider({
      name: "website",
      priority: 0,
      supports: () => true,
      async extract(_url, opts) {
        opts?.signal?.addEventListener("abort", () => {
          providerAborted = true;
        });
        await new Promise((r) => setTimeout(r, 100));
        providerResolvedLate = true;
        return makeSampleMetadata({ title: "Late Result" });
      },
    });

    const controller = new AbortController();
    let removeCalls = 0;
    const origRemove = controller.signal.removeEventListener.bind(controller.signal);
    controller.signal.removeEventListener = (...args) => {
      removeCalls++;
      return origRemove(...args);
    };

    setTimeout(() => controller.abort(), 20);

    await assert.rejects(
      () => extractor.extract("https://example.com/cancel", { signal: controller.signal, skipCache: true }),
      (err) => err instanceof CancelledError && err.code === "CANCELLED" && err.statusCode === 499
    );

    assert.strictEqual(providerAborted, true, "Abort propagated to provider signal");
    assert.ok(removeCalls >= 1, "External abort listener cleaned up");
    await new Promise((r) => setTimeout(r, 110));
    assert.strictEqual(providerResolvedLate, true);
    assert.strictEqual(metadataCache.get("https://example.com/cancel"), null, "Late cancelled result never cached");
  });

  // ─── RT-03: Safe-Fetch Response Lifecycle & Error Classification ────────────
  console.log(`\n${BOLD}RT-03: Safe-Fetch Response Lifecycle & Error Classification${RESET}`);

  await itAsync("[Mocked Fetch] Cancels response body on rejected HTTP status, Content-Type, SizeLimit, and redirects", async () => {
    // 1. Non-OK HTTP status
    const res404 = makeMockResponse({ status: 404, statusText: "Not Found", bodyText: "missing" });
    await assert.rejects(
      () => safeFetch("https://example.com/404", { fetchImpl: async () => res404 }),
      (err) => err instanceof HTTPError && err.httpStatus === 404
    );
    assert.strictEqual(res404.getCancelCount(), 1, "404 response body cancelled");

    // 2. Invalid Content-Type
    const resPdf = makeMockResponse({
      status: 200,
      headers: { "content-type": "application/pdf" },
      bodyText: "%PDF",
    });
    await assert.rejects(
      () => safeFetch("https://example.com/doc.pdf", { fetchImpl: async () => resPdf }),
      (err) => err instanceof ContentTypeError && err.code === "CONTENT_TYPE_REJECTED"
    );
    assert.strictEqual(resPdf.getCancelCount(), 1, "Rejected content-type body cancelled");

    // 3. Oversized Content-Length
    const resLarge = makeMockResponse({
      status: 200,
      headers: { "content-type": "text/html", "content-length": "99999999" },
      bodyText: "<html></html>",
    });
    await assert.rejects(
      () => safeFetch("https://example.com/huge", { maxBodySizeBytes: 1024, fetchImpl: async () => resLarge }),
      (err) => err instanceof SizeLimitError && err.code === "SIZE_LIMIT_EXCEEDED"
    );
    assert.strictEqual(resLarge.getCancelCount(), 1, "Oversized response body cancelled");

    // 4. Redirect hop + redirect limit exceeded
    const redirectResponses = [];
    await assert.rejects(
      () =>
        safeFetchJson("https://example.com/r", {
          maxRedirects: 1,
          fetchImpl: async () => {
            const r = makeMockResponse({
              status: 302,
              headers: { location: "https://example.com/next" },
              bodyText: "redirecting",
            });
            redirectResponses.push(r);
            return r;
          },
        }),
      (err) => err instanceof RedirectLimitError && err.code === "REDIRECT_LIMIT_EXCEEDED"
    );
    assert.ok(redirectResponses.length === 2 && redirectResponses.every((r) => r.getCancelCount() === 1));
  });

  await itAsync("[Mocked Fetch] Classifies ECONNREFUSED, TLS, and DNS errors safely without leaking internal details", async () => {
    const connRefusedErr = Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:5432"), {
      cause: Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:5432"), { code: "ECONNREFUSED" }),
    });
    await assert.rejects(
      () => safeFetch("https://example.com/down", { fetchImpl: async () => { throw connRefusedErr; } }),
      (err) =>
        err instanceof NetworkError &&
        err.code === "NETWORK_ERROR" &&
        err.statusCode === 502 &&
        !err.message.includes("10.0.0.5")
    );

    const tlsErr = Object.assign(new Error("self-signed cert"), {
      cause: Object.assign(new Error("DEPTH_ZERO_SELF_SIGNED_CERT"), { code: "DEPTH_ZERO_SELF_SIGNED_CERT" }),
    });
    await assert.rejects(
      () => safeFetch("https://example.com/tls", { fetchImpl: async () => { throw tlsErr; } }),
      (err) => err instanceof NetworkError && err.code === "NETWORK_ERROR" && err.statusCode === 502
    );

    const dnsErr = Object.assign(new Error("getaddrinfo ENOTFOUND internal.corp"), {
      cause: Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" }),
    });
    await assert.rejects(
      () => safeFetch("https://example.com/dns", { fetchImpl: async () => { throw dnsErr; } }),
      (err) => err instanceof InvalidURLError && err.statusCode === 400
    );
  });

  await itAsync("[Unit] SSRF and unsafe redirect protections remain intact", async () => {
    await assert.rejects(
      () => safeFetch("http://127.0.0.1/admin"),
      (err) => err instanceof SSRFError && err.code === "SSRF_DETECTED"
    );
    await assert.rejects(
      () =>
        safeFetch("https://example.com/redirect-ssrf", {
          fetchImpl: async () =>
            makeMockResponse({
              status: 302,
              headers: { location: "http://169.254.169.254/latest/meta-data/" },
            }),
        }),
      (err) => err instanceof SSRFError && err.code === "SSRF_DETECTED"
    );
  });

  // ─── RT-04: Test Authentication & Environment Configuration ─────────────────
  console.log(`\n${BOLD}RT-04: Test Authentication & Environment Configuration${RESET}`);

  await itAsync("[Mocked Auth] Rejects test-token bypass in production and preview runtimes", async () => {
    const prodEnv = {
      NODE_ENV: "production",
      ALLOW_DEV_METADATA_TEST_AUTH: "true",
      METADATA_TEST_AUTH_TOKEN: "explicit-local-secret-token-123456",
    };
    assert.strictEqual(isProductionLikeRuntime(prodEnv), true);
    assert.strictEqual(isDevTestAuthEnabled(prodEnv), false);
    assert.strictEqual(verifyDevTestToken("explicit-local-secret-token-123456", prodEnv), null);

    const previewEnv = {
      NODE_ENV: "development",
      VERCEL_ENV: "preview",
      ALLOW_DEV_METADATA_TEST_AUTH: "true",
      METADATA_TEST_AUTH_TOKEN: "explicit-local-secret-token-123456",
    };
    assert.strictEqual(isProductionLikeRuntime(previewEnv), true);
    assert.strictEqual(isDevTestAuthEnabled(previewEnv), false);

    const authRes = await authenticateMetadataRequest(
      "Bearer explicit-local-secret-token-123456",
      async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
      prodEnv
    );
    assert.strictEqual(authRes.ok, false);
    assert.strictEqual(authRes.statusCode, 401);
  });

  await itAsync("[Mocked Auth] Development-only test auth requires explicit opt-in & token, rejects hardcoded/invalid tokens", async () => {
    const devEnv = {
      NODE_ENV: "development",
      ALLOW_DEV_METADATA_TEST_AUTH: "true",
      METADATA_TEST_AUTH_TOKEN: "explicit-local-secret-token-123456",
    };

    // Valid configured test token works only in local dev
    const okRes = await authenticateMetadataRequest(
      "Bearer explicit-local-secret-token-123456",
      async () => null,
      devEnv
    );
    assert.strictEqual(okRes.ok, true);
    assert.strictEqual(okRes.userId, DEV_TEST_USER_ID);

    // Legacy hardcoded token is strictly rejected
    const legacyRes = await authenticateMetadataRequest(
      "Bearer devvault-test-token",
      async () => null,
      devEnv
    );
    assert.strictEqual(legacyRes.ok, false);
    assert.strictEqual(legacyRes.statusCode, 401);
  });

  await itAsync("[Mocked Auth] Missing production configuration fails closed (503 AUTH_NOT_CONFIGURED)", async () => {
    const prodMissingSupabase = { NODE_ENV: "production" };
    const res = await authenticateMetadataRequest(
      "Bearer some-token",
      async () => null,
      prodMissingSupabase
    );
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.statusCode, 503);
    assert.strictEqual(res.code, "AUTH_NOT_CONFIGURED");
  });

  it("[Static] No hardcoded devvault-test-token in client or API route; route declares nodejs runtime", () => {
    const modalSrc = readSource("src/components/modals/quick-capture-modal.tsx");
    assert.ok(!modalSrc.includes("devvault-test-token"), "Client modal must not contain test bypass token");

    const routeSrc = readSource("src/app/api/metadata/extract/route.ts");
    assert.ok(!routeSrc.includes("devvault-test-token"), "API route must not contain hardcoded test bypass token");
    assert.ok(routeSrc.includes("export const runtime = 'nodejs'"), "Route declares nodejs runtime");
    assert.ok(routeSrc.includes("export const maxDuration = 10"), "Route declares maxDuration = 10");
    assert.ok(routeSrc.includes("X-RateLimit-Scope"), "Route exposes rate-limit enforcement scope header");
  });

  console.log(`\n${BOLD}Results:${RESET} ${GREEN}${passCount} passed${RESET}, ${failCount > 0 ? RED : GREEN}${failCount} failed${RESET}\n`);
  process.exit(failCount > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
