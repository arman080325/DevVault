/**
 * DevVault Native Service Worker
 * Version: v2
 * 
 * Strict Security Architecture:
 * - NEVER caches Supabase API, Auth, Storage, or Realtime requests.
 * - NEVER caches authenticated API responses or private user data.
 * - NEVER caches Next.js RSC (React Server Component) payloads.
 * - NEVER caches responses bearing Authorization or Cookie headers.
 * - Network-first HTML navigation with safe fallback to dedicated /offline page.
 * - Cache-first for immutable, content-hashed Next.js static assets and fonts.
 * - Stale-while-revalidate for public icons and manifest.
 */

const CACHE_VERSION = "v2";
const CORE_CACHE = `devvault-core-${CACHE_VERSION}`;
const STATIC_CACHE = `devvault-static-${CACHE_VERSION}`;

const CURRENT_CACHES = [CORE_CACHE, STATIC_CACHE];

// Core public assets required for offline shell
const PRECACHE_ASSETS = [
  "/offline",
  "/manifest.json",
  "/favicon.ico",
  "/icons/favicon.svg",
  "/icons/icon.svg",
  "/icons/icon-192x192.png",
  "/icons/icon-512x512.png",
  "/icons/maskable-icon-512x512.png",
  "/icons/apple-touch-icon.png",
  "/apple-touch-icon.png",
];

// Helper: Determine if request target is a Supabase service
function isSupabaseRequest(url) {
  const hostname = url.hostname.toLowerCase();
  if (hostname.endsWith(".supabase.co") || hostname.endsWith(".supabase.in")) {
    return true;
  }
  const pathname = url.pathname.toLowerCase();
  return (
    pathname.startsWith("/auth/v1/") ||
    pathname.startsWith("/rest/v1/") ||
    pathname.startsWith("/storage/v1/") ||
    pathname.startsWith("/realtime/v1/")
  );
}

// Helper: Determine if request is a Next.js Server Component or data request
function isNextJsDataOrRsc(request, url) {
  if (url.searchParams.has("_rsc")) return true;
  if (request.headers.get("RSC") === "1") return true;
  if (request.headers.get("Next-Router-State-Tree")) return true;
  if (request.headers.get("Next-Router-Prefetch")) return true;
  if (request.headers.get("Next-Action")) return true;
  return false;
}

// Helper: Determine if response is safe to store in public browser cache
function isCacheableResponse(response) {
  if (!response || response.status !== 200) {
    return false;
  }
  // Only basic (same-origin) or valid cors responses
  if (response.type !== "basic" && response.type !== "cors") {
    return false;
  }
  // Never cache if server explicitly sent Set-Cookie
  if (response.headers.has("Set-Cookie")) {
    return false;
  }
  // Never cache if Cache-Control explicitly forbids storage
  const cacheControl = (response.headers.get("Cache-Control") || "").toLowerCase();
  if (cacheControl.includes("no-store") || cacheControl.includes("private")) {
    return false;
  }
  return true;
}

// ============================================================================
// Service Worker Lifecycle Events
// ============================================================================

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CORE_CACHE)
      .then(async (cache) => {
        // Precache critical public assets; catch individually so one missing asset doesn't break installation
        for (const asset of PRECACHE_ASSETS) {
          try {
            const res = await fetch(asset, { cache: "no-cache" });
            if (res && res.status === 200) {
              await cache.put(asset, res);
            }
          } catch (err) {
            console.warn(`[SW] Warning: Optional precache item skipped (${asset}):`, err.message);
          }
        }
      })
      .catch((err) => {
        console.error("[SW] Installation precache error:", err);
      })
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((cacheNames) => {
        return Promise.all(
          cacheNames.map((cacheName) => {
            // Delete only older DevVault caches; do not touch unrelated CacheStorage entries
            if (cacheName.startsWith("devvault-") && !CURRENT_CACHES.includes(cacheName)) {
              console.log("[SW] Purging obsolete cache:", cacheName);
              return caches.delete(cacheName);
            }
            return Promise.resolve();
          })
        );
      })
      .then(() => {
        // Claim clients immediately upon activation
        return self.clients.claim();
      })
  );
});

// Controlled message listener for updates
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

// ============================================================================
// Request Interception & Secure Fetch Strategy
// ============================================================================

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // 1. Only handle standard HTTP/HTTPS GET requests
  if (request.method !== "GET" || !url.protocol.startsWith("http")) {
    return;
  }

  // 2. CRITICAL SECURITY DENYLIST: Network-Only
  // Always bypass cache for Supabase, Auth, Metadata API, and authenticated calls
  if (
    isSupabaseRequest(url) ||
    url.pathname.startsWith("/api/") ||
    request.headers.has("Authorization") ||
    request.headers.has("apikey") ||
    request.headers.has("Cookie") ||
    url.pathname.startsWith("/admin") ||
    url.pathname.startsWith("/api/admin/") ||
    isNextJsDataOrRsc(request, url)
  ) {
    return; // Native browser network execution, never cached
  }

  // 3. Navigation Requests (HTML Pages) -> Network-First with safe /offline fallback
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .catch(async () => {
          // Device is offline or network failed: serve dedicated pre-cached /offline shell
          const coreCache = await caches.open(CORE_CACHE);
          const offlineFallback = await coreCache.match("/offline");
          if (offlineFallback) {
            return offlineFallback;
          }
          // Fallback static inline HTML if /offline route was purged
          return new Response(
            `<!DOCTYPE html>
            <html lang="en">
              <head>
                <meta charset="utf-8">
                <meta name="viewport" content="width=device-width, initial-scale=1">
                <title>DevVault — Offline</title>
                <style>
                  body { font-family: -apple-system, sans-serif; background: #F5F1E9; color: #29241F; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; text-align: center; padding: 24px; box-sizing: border-box; }
                  h1 { font-size: 24px; margin-bottom: 8px; }
                  p { color: #71685D; margin-bottom: 24px; }
                  button { background: #B94F37; color: #fff; border: none; padding: 10px 20px; border-radius: 6px; font-weight: 500; cursor: pointer; }
                </style>
              </head>
              <body>
                <div>
                  <h1>You are currently offline</h1>
                  <p>DevVault requires a connection to synchronize. Check your network and try again.</p>
                  <button onclick="window.location.reload()">Retry Connection</button>
                </div>
              </body>
            </html>`,
            {
              headers: { "Content-Type": "text/html; charset=UTF-8" },
            }
          );
        })
    );
    return;
  }

  // 4. Next.js Immutable Static Chunks (/_next/static/*) -> Cache-First
  if (url.origin === self.location.origin && url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;

        return fetch(request).then((networkRes) => {
          if (isCacheableResponse(networkRes)) {
            const copy = networkRes.clone();
            caches.open(STATIC_CACHE).then((cache) => cache.put(request, copy));
          }
          return networkRes;
        });
      })
    );
    return;
  }

  // 5. Approved Public Static Assets (/icons/*, /manifest.json, /apple-touch-icon.png) -> Stale-While-Revalidate
  const isPublicIconOrManifest =
    url.origin === self.location.origin &&
    (url.pathname.startsWith("/icons/") ||
      url.pathname === "/manifest.json" ||
      url.pathname === "/apple-touch-icon.png" ||
      url.pathname === "/favicon.ico");

  if (isPublicIconOrManifest) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const fetchPromise = fetch(request)
          .then((networkRes) => {
            if (isCacheableResponse(networkRes)) {
              const copy = networkRes.clone();
              caches.open(CORE_CACHE).then((cache) => cache.put(request, copy));
            }
            return networkRes;
          })
          .catch(() => cached);

        return cached || fetchPromise;
      })
    );
    return;
  }

  // 6. Web Fonts (Google Fonts, gstatic, or local .woff2) -> Cache-First
  const isFontRequest =
    url.hostname === "fonts.googleapis.com" ||
    url.hostname === "fonts.gstatic.com" ||
    url.pathname.endsWith(".woff2") ||
    url.pathname.endsWith(".woff");

  if (isFontRequest) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;

        return fetch(request).then((networkRes) => {
          if (isCacheableResponse(networkRes)) {
            const copy = networkRes.clone();
            caches.open(STATIC_CACHE).then((cache) => cache.put(request, copy));
          }
          return networkRes;
        });
      })
    );
    return;
  }

  // Default: Normal browser network execution for all other requests
});
