# Phase 08 Workstream 4 Report — Runtime Isolation, Metadata Deadlines & API Security Hardening

**Branch:** `feat/phase-08-persistence-runtime-reliability`  
**Starting HEAD:** `b053fc7`  
**Scope:** `RT-01`, `RT-02`, `RT-03`, `RT-04`  

---

## 1. Audit Findings & Root Causes

- **`RT-01` (HIGH) — Process-local rate limiter & cache:**
  - `SlidingWindowRateLimiter` and `MetadataCache` kept state in process-local `Map`s without distinguishing process-local enforcement from distributed enforcement, and `MetadataCache` lacked in-flight request deduplication (`inFlightPromises`), allowing concurrent bursts for the same canonical URL to trigger duplicate upstream fetches.
- **`RT-02` (HIGH) — Stacked provider timeouts without global deadline:**
  - `safeFetch`, `safeFetchJson`, and specialized providers (`youtube`, `github`, `instagram`, `oembed.client`) each started independent `4s–6s` timers, allowing sequential primary + fallback calls to exceed standard `10s` serverless execution limits, while `/api/metadata/extract` did not declare `runtime = 'nodejs'` or `maxDuration`.
- **`RT-03` (MEDIUM) — Uncancelled response bodies & opaque 500 network errors:**
  - `safeFetch` and `safeFetchJson` threw on redirects, non-OK HTTP status, unsupported `Content-Type`, and oversized `Content-Length` without cancelling `response.body`, and did not classify transport/TLS errors (`ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT`, `DEPTH_ZERO_SELF_SIGNED_CERT`, etc.) into sanitized `MetadataError` subclasses.
- **`RT-04` (MEDIUM) — Test-token auth bypass & build-time env risks:**
  - `/api/metadata/extract` accepted a hardcoded `'devvault-test-token'` whenever `NODE_ENV !== 'production'`, and `src/components/modals/quick-capture-modal.tsx` embedded `'Bearer devvault-test-token'` in client-side JavaScript.

---

## 2. Before / After Behavior

| Item | Before | After |
| --- | --- | --- |
| `RT-01` | Process-local `Map` with no `enforcementMode` distinction and no concurrent burst deduplication | `ConfigurableMetadataRateLimiter` (`RateLimiterBackend`) with explicit `enforcementMode` (`'process-local'` vs `'distributed'`), `X-RateLimit-Scope` header, `maxKeys = 5000` bound, and `MetadataCache.dedupeInFlight()` + `pruneExpired()` |
| `RT-02` | Independent `4s–6s` provider timers stacking up to ~16s; no `runtime`/`maxDuration` export | Shared `deadlineAt` + `AbortController` (`METADATA_EXTRACTION_DEADLINE_MS`, default `8000ms`), `signal` propagation across all providers and `safeFetch`/`safeFetchJson`, late-result suppression, and `export const runtime = 'nodejs'; export const maxDuration = 10` |
| `RT-03` | Rejected responses left `response.body` open; `ECONNREFUSED`/TLS errors surfaced as unhandled 500s | `cancelResponseBody()` called on every redirect hop and early rejection; `NetworkError` (`502`) & `CancelledError` (`499`) with sanitized client messages and server-only diagnostics |
| `RT-04` | Hardcoded `'devvault-test-token'` in API route and client modal | Hardcoded token removed from client & route; `authenticateMetadataRequest()` fails closed (`503 AUTH_NOT_CONFIGURED` in production when unconfigured, `401` otherwise) and rejects test auth in production/preview |

---

## 3. Architecture & Design Decisions

- **No mandatory paid external dependencies (`RT-01`):** Preserved zero-dependency local operation via `SlidingWindowRateLimiter` and `MetadataCache`. `MetadataCache` is strictly **process-local** (`mode = 'process-local'`); `MetadataCacheBackend` and `RateLimiterBackend` are TypeScript extension interfaces only—no operational distributed cache or rate-limit adapter is implemented or wired in the repository. `ConfigurableMetadataRateLimiter` operates in `process-local` mode unless an external `RateLimiterBackend` instance is explicitly injected via constructor or `setBackend()`.
- **Shared budget & fail-fast cancellation (`RT-02`):** `MetadataExtractor.extract()` computes a single `deadlineAt` and passes shrinking `timeoutMs` + `deadlineAt` + `signal` into primary, enrichment, and fallback providers, racing execution via `raceWithDeadlineSignal()` so late completions cannot overwrite cancelled or timed-out outcomes.
- **Server-only auth decision (`RT-04`):** `src/lib/metadata/auth-config.ts` uses `NODE_ENV`, `VERCEL_ENV`, `ALLOW_DEV_METADATA_TEST_AUTH`, and `METADATA_TEST_AUTH_TOKEN` (>= 16 chars) with `crypto.timingSafeEqual`. `NEXT_PUBLIC_*` variables remain restricted to browser-public Supabase client configuration and never gate security bypasses.

---

## 4. Exact Files Changed

- `src/lib/metadata/rate-limiter.ts` (`5645dcf`)
- `src/lib/metadata/metadata-cache.ts` (`5645dcf`)
- `src/lib/metadata/types.ts` (`834b940`)
- `src/lib/metadata/extractor.ts` (`834b940`)
- `src/lib/metadata/providers/website.provider.ts` (`834b940`)
- `src/lib/metadata/providers/oembed.client.ts` (`834b940`)
- `src/lib/metadata/providers/youtube.provider.ts` (`834b940`)
- `src/lib/metadata/providers/github.provider.ts` (`834b940`)
- `src/lib/metadata/providers/instagram.provider.ts` (`834b940`)
- `src/lib/metadata/errors.ts` (`62b6448`)
- `src/lib/metadata/safe-fetch.ts` (`62b6448`)
- `src/lib/metadata/auth-config.ts` (`62b6448`, new)
- `src/app/api/metadata/extract/route.ts` (`62b6448`)
- `src/components/modals/quick-capture-modal.tsx` (`62b6448`)
- `scripts/verify-phase-08-ws4.js` (`0dc5206`, new)

---

## 5. Runtime Configuration Variables & Safe Defaults

| Variable | Scope | Default | Notes |
| --- | --- | --- | --- |
| `METADATA_EXTRACTION_DEADLINE_MS` | Server | `8000` | Clamped to `250..25000` ms; conservative under `maxDuration = 10` |
| `ALLOW_DEV_METADATA_TEST_AUTH` | Server | unset (`false`) | Ignored when `NODE_ENV === 'production'` or `VERCEL_ENV` is `'production'`/`'preview'` |
| `METADATA_TEST_AUTH_TOKEN` | Server | unset | Required (>= 16 chars) alongside `ALLOW_DEV_METADATA_TEST_AUTH=true` in local dev/test |
| `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public client/server | — | Public Supabase project coordinates only; never used for auth bypass |

---

## 6. Security Implications & Threat-Model Considerations

- SSRF protections in `url-validator.ts` and `safe-fetch.ts` (socket-level DNS validation, private/loopback/metadata IP blocking, non-standard port blocking, manual redirect re-validation) remain strictly enforced on every hop.
- Upstream transport and TLS error messages are logged server-side only; clients receive sanitized `NETWORK_ERROR` (`502`), `TIMEOUT` (`504`), `CANCELLED` (`499`), or `INVALID_URL` (`400`) payloads without internal IPs, ports, or stack traces.
- Hardcoded `'devvault-test-token'` is completely eliminated from both client bundles and server routes.

---

## 7. Verification Commands & Exact Results

- `node scripts/verify-phase-08-ws4.js` (`[Unit]`, `[Mocked Fetch]`, `[Mocked Backend]`, `[Mocked Auth]`, `[Static]`): **13 passed, 0 failed**
- All Phase 05–08 regression suites (`verify-phase-08-ws3.js`, `verify-phase-08-ws2.js`, `verify-phase-08-ws1.js`, `verify-atomic-rpc.js`, `verify-offline-sync.js`, `verify-storage-isolation.js`, `verify-auth-lifecycle.js`, `verify-schema-and-rls.js`, `verify-uuid-migration-reliability.js`, `verify-phase-06-c.js`, `verify-phase-07-ws1.js` through `ws5.js`): **all passed (`FAILED_COUNT=0`)**

---

## 8. Build, Type-Check & Lint Results

- `npm run type-check` (`tsc --noEmit`): **PASS (0 errors)**
- `npm run lint` (`next lint`): **PASS (0 warnings or errors)**
- `npm run build` (`next build`): **PASS (Compiled in 7.9s, 7/7 static pages generated)**

---

## 9. Known Limitations & External Infrastructure Requirements

- Both `metadataCache` and `metadataRateLimiter` operate in **`process-local`** mode in this repository; `MetadataCache` does not support runtime injection of a distributed cache backend, and `ConfigurableMetadataRateLimiter` remains process-local unless an explicit `RateLimiterBackend` adapter is injected by the host runtime.
- Neither distributed caching nor multi-instance rate-limit enforcement is implemented or tested in this codebase.
- Live external provider fetches and multi-instance serverless deployments were not executed in this CLI environment; tests used deterministic unit, mocked-fetch, mocked-backend, mocked-auth, and static checks.

---

## 10. Rate-Limit Enforcement Scope Statement

In the tested environment, rate limiting and caching are **process-local only** (`enforcementMode: 'process-local'`, advertised via `X-RateLimit-Scope: process-local`). `RateLimiterBackend` (`ConfigurableMetadataRateLimiter`) is an extension interface verified only against an in-process mocked backend; distributed caching and multi-instance enforcement were **not** implemented or tested.
