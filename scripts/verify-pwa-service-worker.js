const fs = require("fs");
const path = require("path");
const vm = require("vm");

/**
 * DevVault Service Worker Lifecycle & Cache Security Verification Suite
 * Tests public/sw.js against all strict architectural boundaries:
 * 1. Lifecycle (Install precache, Activate cache pruning, Skip-waiting messaging)
 * 2. Security Boundaries (Supabase denylist, Auth headers, Cookies, RSC, Non-GET, no-store)
 * 3. Static Asset Caching (Immutable Next.js assets, Fonts, Public icons)
 * 4. HTML Navigation (Network-first with /offline fallback, zero personalized HTML caching)
 * 5. Client Registration Behavior (Production-only, controllerchange protection)
 */

async function runServiceWorkerVerification() {
  console.log("==================================================================");
  console.log("DevVault PWA Service Worker & Cache Security Verification Suite");
  console.log("==================================================================\n");

  let allPassed = true;

  // 1. Static Syntax & Source Integrity Check
  const swPath = path.resolve(__dirname, "../public/sw.js");
  console.log("1. Inspecting public/sw.js...");
  if (!fs.existsSync(swPath)) {
    console.error("  FAIL: public/sw.js does not exist!");
    process.exit(1);
  }

  const swSource = fs.readFileSync(swPath, "utf-8");
  console.log(`  ✓ sw.js exists (${Buffer.byteLength(swSource, "utf-8")} bytes)`);

  // Verify critical security declarations in source code
  const codeChecks = [
    { label: "Supabase host boundary", pattern: /isSupabaseRequest/ },
    { label: "Next.js RSC denylist", pattern: /isNextJsDataOrRsc/ },
    { label: "Cookie & Auth header denylist", pattern: /Authorization.*apikey.*Cookie/s },
    { label: "Cache-Control no-store/private validation", pattern: /no-store.*private/s },
    { label: "Dedicated /offline fallback route", pattern: /\/offline/ },
    { label: "Non-GET request pass-through", pattern: /request\.method !== "GET"/ },
  ];

  for (const c of codeChecks) {
    if (c.pattern.test(swSource)) {
      console.log(`  ✓ Pattern verified: ${c.label}`);
    } else {
      console.error(`  FAIL: Missing critical pattern: ${c.label}`);
      allPassed = false;
    }
  }

  // 2. Mock Service Worker Environment & Lifecycle Execution
  console.log("\n2. Executing Service Worker Lifecycle in Isolated Sandbox...");

  const mockCaches = new Map();
  class MockCache {
    constructor(name) {
      this.name = name;
      this.store = new Map();
    }
    async put(req, res) {
      const key = typeof req === "string" ? req : req.url;
      this.store.set(key, res);
    }
    async match(req) {
      const key = typeof req === "string" ? req : req.url;
      return this.store.get(key) || null;
    }
    async delete(req) {
      const key = typeof req === "string" ? req : req.url;
      return this.store.delete(key);
    }
    async keys() {
      return Array.from(this.store.keys());
    }
  }

  const cachesApi = {
    async open(name) {
      if (!mockCaches.has(name)) {
        mockCaches.set(name, new MockCache(name));
      }
      return mockCaches.get(name);
    },
    async match(req) {
      for (const cache of mockCaches.values()) {
        const found = await cache.match(req);
        if (found) return found;
      }
      return null;
    },
    async keys() {
      return Array.from(mockCaches.keys());
    },
    async delete(name) {
      return mockCaches.delete(name);
    },
  };

  const listeners = new Map();
  const mockClients = {
    claim: async () => true,
  };

  let skippedWaiting = false;

  const sandbox = {
    self: {
      location: { origin: "https://devvault.app" },
      addEventListener: (evt, handler) => {
        if (!listeners.has(evt)) listeners.set(evt, []);
        listeners.get(evt).push(handler);
      },
      skipWaiting: () => {
        skippedWaiting = true;
      },
      clients: mockClients,
    },
    caches: cachesApi,
    fetch: async (urlOrReq) => {
      const url = typeof urlOrReq === "string" ? urlOrReq : urlOrReq.url;
      return {
        status: 200,
        type: "basic",
        headers: new Map([["Content-Type", "text/html"]]),
        clone() {
          return { ...this };
        },
      };
    },
    console,
    URL,
  };

  vm.createContext(sandbox);
  vm.runInContext(swSource, sandbox);

  // Trigger Install event
  const installHandlers = listeners.get("install") || [];
  let installPromise = null;
  for (const h of installHandlers) {
    h({
      waitUntil: (p) => {
        installPromise = p;
      },
    });
  }
  await installPromise;

  const coreCache = mockCaches.get("devvault-core-v1");
  if (coreCache && coreCache.store.has("/offline")) {
    console.log("  ✓ Install event: Precached core /offline shell successfully");
  } else {
    console.error("  FAIL: Install event did not precache /offline");
    allPassed = false;
  }

  // Pre-seed an obsolete cache to verify activate cleanup
  mockCaches.set("devvault-core-v0-old", new MockCache("devvault-core-v0-old"));
  mockCaches.set("thirdparty-analytics-cache", new MockCache("thirdparty-analytics-cache"));

  // Trigger Activate event
  const activateHandlers = listeners.get("activate") || [];
  let activatePromise = null;
  for (const h of activateHandlers) {
    h({
      waitUntil: (p) => {
        activatePromise = p;
      },
    });
  }
  await activatePromise;

  const remainingCacheKeys = await cachesApi.keys();
  if (
    !remainingCacheKeys.includes("devvault-core-v0-old") &&
    remainingCacheKeys.includes("devvault-core-v1") &&
    remainingCacheKeys.includes("thirdparty-analytics-cache")
  ) {
    console.log("  ✓ Activate event: Obsolete DevVault cache purged");
    console.log("  ✓ Activate event: Current DevVault version retained");
    console.log("  ✓ Activate event: Unrelated third-party cache preserved");
  } else {
    console.error("  FAIL: Cache cleanup logic failed. Remaining keys:", remainingCacheKeys);
    allPassed = false;
  }

  // Trigger SKIP_WAITING message
  const messageHandlers = listeners.get("message") || [];
  for (const h of messageHandlers) {
    h({ data: { type: "SKIP_WAITING" } });
  }
  if (skippedWaiting) {
    console.log("  ✓ Message event: SKIP_WAITING controlled update handled cleanly");
  } else {
    console.error("  FAIL: SKIP_WAITING message did not trigger skipWaiting()");
    allPassed = false;
  }

  // 3. Security Boundary & Fetch Interception Tests
  console.log("\n3. Testing Security Denylist Boundaries on Fetch...");

  const fetchHandlers = listeners.get("fetch") || [];
  const handleFetch = async (reqOptions) => {
    let responded = false;
    let responsePromise = null;

    const event = {
      request: {
        method: reqOptions.method || "GET",
        url: reqOptions.url,
        mode: reqOptions.mode || "cors",
        headers: {
          get: (headerName) => (reqOptions.headers ? reqOptions.headers[headerName] || null : null),
          has: (headerName) => (reqOptions.headers ? Boolean(reqOptions.headers[headerName]) : false),
        },
      },
      respondWith: (promise) => {
        responded = true;
        responsePromise = promise;
      },
    };

    for (const h of fetchHandlers) {
      h(event);
      if (responded) break;
    }

    return { responded, responsePromise };
  };

  // Test Matrix for Security Denylist:
  // MUST NEVER be intercepted/cached by Service Worker -> responded must be false (Network-Only)
  const securityTests = [
    {
      desc: "Supabase REST endpoint (resources query)",
      req: { url: "https://jjzwpydspnhpoxhckeko.supabase.co/rest/v1/resources?select=*" },
    },
    {
      desc: "Supabase Auth token endpoint",
      req: { url: "https://jjzwpydspnhpoxhckeko.supabase.co/auth/v1/token?grant_type=refresh_token" },
    },
    {
      desc: "Supabase Storage avatars bucket endpoint",
      req: { url: "https://jjzwpydspnhpoxhckeko.supabase.co/storage/v1/object/avatars/user-123/avatar.webp" },
    },
    {
      desc: "Metadata extraction API endpoint (/api/metadata/extract)",
      req: { url: "https://devvault.app/api/metadata/extract?url=https://github.com" },
    },
    {
      desc: "Request bearing Authorization header",
      req: {
        url: "https://devvault.app/api/private-data",
        headers: { Authorization: "Bearer eyJhbGciOiJIUzI1NiIsIn..." },
      },
    },
    {
      desc: "Request bearing apikey header",
      req: {
        url: "https://devvault.app/query",
        headers: { apikey: "eyJhbGciOiJIUzI1NiIsIn..." },
      },
    },
    {
      desc: "Request bearing Cookie header",
      req: {
        url: "https://devvault.app/account",
        headers: { Cookie: "sb-auth-token=secret123" },
      },
    },
    {
      desc: "Next.js React Server Component request (RSC: 1 header)",
      req: {
        url: "https://devvault.app/",
        headers: { RSC: "1" },
      },
    },
    {
      desc: "Next.js data request (_rsc query parameter)",
      req: {
        url: "https://devvault.app/?_rsc=1a2b3c",
      },
    },
    {
      desc: "Next.js router prefetch request (Next-Router-Prefetch: 1)",
      req: {
        url: "https://devvault.app/settings",
        headers: { "Next-Router-Prefetch": "1" },
      },
    },
    {
      desc: "Non-GET request (POST mutation)",
      req: {
        method: "POST",
        url: "https://devvault.app/api/resources",
      },
    },
    {
      desc: "Non-GET request (DELETE mutation)",
      req: {
        method: "DELETE",
        url: "https://devvault.app/api/resources/123",
      },
    },
  ];

  for (const test of securityTests) {
    const res = await handleFetch(test.req);
    if (!res.responded) {
      console.log(`  ✓ PASS (Network-Only): ${test.desc}`);
    } else {
      console.error(`  FAIL (Accidentally intercepted): ${test.desc}`);
      allPassed = false;
    }
  }

  // 4. Test Allowed Static & Navigation Strategies
  console.log("\n4. Testing Allowed Caching Strategies...");

  // A. Next.js immutable chunk (/_next/static/*) -> should be intercepted with Cache-First
  const staticChunkTest = await handleFetch({
    url: "https://devvault.app/_next/static/chunks/main-12345.js",
  });
  if (staticChunkTest.responded) {
    console.log("  ✓ PASS (Cache-First Intercepted): Next.js immutable static chunk");
  } else {
    console.error("  FAIL: Next.js immutable static chunk was not handled by SW");
    allPassed = false;
  }

  // B. Public icon (/icons/icon-192x192.png) -> should be intercepted with Stale-While-Revalidate
  const iconTest = await handleFetch({
    url: "https://devvault.app/icons/icon-192x192.png",
  });
  if (iconTest.responded) {
    console.log("  ✓ PASS (Stale-While-Revalidate Intercepted): Public icon asset");
  } else {
    console.error("  FAIL: Public icon asset was not handled by SW");
    allPassed = false;
  }

  // C. Google Fonts stylesheet & webfont -> should be intercepted
  const fontTest = await handleFetch({
    url: "https://fonts.gstatic.com/s/newsreader/v22/6xKtdSZaM9iE8KbpRA_hK1QN.woff2",
  });
  if (fontTest.responded) {
    console.log("  ✓ PASS (Cache-First Intercepted): Web font (.woff2)");
  } else {
    console.error("  FAIL: Web font was not handled by SW");
    allPassed = false;
  }

  // D. HTML Navigation Request -> Network-First with /offline fallback
  const navTest = await handleFetch({
    url: "https://devvault.app/",
    mode: "navigate",
  });
  if (navTest.responded) {
    console.log("  ✓ PASS (Network-First Intercepted): HTML Navigation request");
  } else {
    console.error("  FAIL: HTML navigation was not intercepted for offline resilience");
    allPassed = false;
  }

  // 5. Registration Component & Layout Integration Check
  console.log("\n5. Validating ServiceWorkerRegister Component...");
  const registerComponentPath = path.resolve(
    __dirname,
    "../src/components/pwa/service-worker-register.tsx"
  );
  if (!fs.existsSync(registerComponentPath)) {
    console.error("  FAIL: src/components/pwa/service-worker-register.tsx does not exist!");
    allPassed = false;
  } else {
    const compSrc = fs.readFileSync(registerComponentPath, "utf-8");
    const compChecks = [
      { label: "Production environment guard", pattern: /process\.env\.NODE_ENV !== "production"/ },
      { label: "Browser feature check", pattern: /"serviceWorker" in navigator/ },
      { label: "controllerchange listener", pattern: /controllerchange/ },
      { label: "Reload loop protection flag", pattern: /let refreshing = false/ },
      { label: "updatefound listener", pattern: /updatefound/ },
      { label: "Accessible update banner", pattern: /pwa-update-toast/ },
    ];
    for (const cc of compChecks) {
      if (cc.pattern.test(compSrc)) {
        console.log(`  ✓ ${cc.label}`);
      } else {
        console.error(`  FAIL: Missing in ServiceWorkerRegister: ${cc.label}`);
        allPassed = false;
      }
    }
  }

  // Check integration in layout.tsx
  const layoutPath = path.resolve(__dirname, "../src/app/layout.tsx");
  const layoutSrc = fs.readFileSync(layoutPath, "utf-8");
  if (layoutSrc.includes("<ServiceWorkerRegister />")) {
    console.log("  ✓ ServiceWorkerRegister mounted in src/app/layout.tsx");
  } else {
    console.error("  FAIL: ServiceWorkerRegister not mounted in layout.tsx");
    allPassed = false;
  }

  console.log("\n==================================================================");
  if (allPassed) {
    console.log("ALL SERVICE WORKER & CACHE SECURITY CHECKS PASSED!");
  } else {
    console.error("SOME SERVICE WORKER CHECKS FAILED!");
    process.exit(1);
  }
  console.log("==================================================================");
}

runServiceWorkerVerification().catch((err) => {
  console.error("Test execution failed:", err);
  process.exit(1);
});
