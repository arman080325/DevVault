# DevVault — Phase 09 Workstream 2 Report: Production Observability, Structured Telemetry & Alerting

**Branch:** `feat/phase-09-ws2-observability`  
**Worktree:** `D:\Projects\DevVault-phase09-ws2`  
**Baseline HEAD:** `0600874e4f1a79931bb3b0f73404819714207ea0` (`origin/main`)  
**Primary Finding Addressed:** `OPS-01` — Centralized error monitoring, uptime alerting readiness, and structured operational telemetry

---

## 1. Executive Summary

Implemented privacy-conscious client-side, server-side, and edge observability for DevVault using a shared structured telemetry layer (`src/lib/observability/`) integrated with `@sentry/nextjs` (`^11.23.0`). When `SENTRY_DSN` / `NEXT_PUBLIC_SENTRY_DSN` are absent or placeholder values, Sentry remains safely disabled and telemetry operates as a structured log / no-op external sink without breaking local development, CI, or production builds. All 18 verification runs (10 new WS2 assertions + all 17 Phase 05–08 suites), `tsc --noEmit`, `next lint`, and `next build` passed cleanly.

---

## 2. Branch & Baseline SHA

- **Branch:** `feat/phase-09-ws2-observability`
- **Baseline (`origin/main`):** `0600874e4f1a79931bb3b0f73404819714207ea0`
- **Isolation:** Created in `D:\Projects\DevVault-phase09-ws2`; Phase 08 (`D:\Projects\DevVault`), WS0 (`D:\Projects\DevVault-phase09-operations`), and WS1 (`D:\Projects\DevVault-phase09-ws1`) worktrees were left untouched and unmerged.

---

## 3. Architecture & Instrumentation Decisions

- **Shared Telemetry Layer (`src/lib/observability/telemetry.ts`):**
  - Consistent schema: `event`, `level`, `timestamp`, `environment`, `requestId`, `route`, `operation`, `errorCode`, `durationMs`, and allowlisted `metadata`.
  - **Expected vs. Unexpected Error Classification (`classifyOperationalError`):** Validation errors, invalid URLs, SSRF rejections, rate limits, cancellations, and `4xx` operational errors are classified as `isExpected: true` (`info`/`warning`) and are never forwarded to Sentry as high-severity exceptions. Unexpected `5xx`/system/storage/dead-letter failures are classified as `isExpected: false` (`error`/`fatal`) and captured via `captureOperationalException()`.
- **Decoupled Sink Pattern:** Application code calls `emitTelemetry()` / `captureOperationalException()` without importing `@sentry/nextjs` directly; Sentry hooks register a `TelemetrySink` only when a valid DSN is configured.
- **Process-Local Note:** Existing metadata rate limiting (`metadataRateLimiter`) and caching (`metadataCache`) remain process-local in-memory structures per serverless instance; telemetry does not alter or misrepresent them as distributed.

---

## 4. Monitoring Provider Choice & Rationale

- **Selected Provider:** `@sentry/nextjs` (`11.23.0`), verified compatible with Next.js `15.5.29`, React `19.0.0`, and Node `22`.
- **Rationale:** Native support for Next.js 15 `src/instrumentation.ts` (`register()` + `onRequestError`), `src/instrumentation-client.ts` (`captureRouterTransitionStart`), React App Router `error.tsx` / `global-error.tsx`, and Edge/Node runtimes in a single lightweight package without adding overlapping monitoring SDKs.
- **Uptime Alerting Contract (WS1 Integration):** Designed to pair with WS1's `GET https://devvault-nine.vercel.app/api/health` (`200` with `status: "ok"` / `503` with `status: "degraded"`, `Cache-Control: no-store`). External uptime probing (e.g., Better Stack) is **not** configured or active yet and requires owner account setup after WS1 + WS2 merge and deploy.

---

## 5. Client-Side Instrumentation

- **`src/instrumentation-client.ts`:** Initializes Sentry browser SDK only when `NEXT_PUBLIC_SENTRY_DSN` is present and valid; disables session replay (`replaysSessionSampleRate: 0`, `replaysOnErrorSampleRate: 0`) and attaches `beforeSend` / `beforeBreadcrumb` sanitizers.
- **React Error Boundaries:** Added `src/app/error.tsx` and `src/app/global-error.tsx` calling `captureOperationalException(..., { event: 'client.error_boundary.triggered' })` with accessible recovery UI.
- **Auth & Service Worker:** Instrumented `src/services/auth-service.ts` (`auth.session.error`, `auth.user.error` without credentials/emails) and `src/components/pwa/service-worker-register.tsx` (`pwa.sw.registration_failed`).

---

## 6. Server-Side Instrumentation

- **`src/instrumentation.ts`:** Imports `sentry.server.config.ts` (`nodejs`) or `sentry.edge.config.ts` (`edge`) inside `register()`, and exports `onRequestError` forwarding unhandled server request errors via `captureOperationalException` (`server.request.unhandled_error`) and `Sentry.captureRequestError` when enabled.
- **`next.config.ts`:** Wrapped with `withSentryConfig(..., { silent: true, telemetry: false, sourcemaps: { disable: !process.env.SENTRY_AUTH_TOKEN } })` so builds succeed cleanly without Sentry auth tokens.

---

## 7. Metadata Extraction Event Coverage

Instrumented `src/app/api/metadata/extract/route.ts` and `src/lib/metadata/extractor.ts` with `X-Request-Id` correlation propagation and non-reversible `correlationHash`:
- `metadata.extraction.started` (`info`)
- `metadata.extraction.succeeded` (`info`, `durationMs`, `provider`, sanitized `targetOrigin`)
- `metadata.provider.unavailable` (`warning`, including specialized-provider fallback in `extractor.ts`)
- `metadata.deadline.exceeded` (`warning`, on `TimeoutError`)
- `metadata.request.rejected` (`info`/`warning`, on `INVALID_JSON`, `VALIDATION_ERROR`, `INVALID_URL`, `SSRF_DETECTED`, `CONTENT_TYPE_REJECTED`, `SIZE_LIMIT_EXCEEDED`, `REDIRECT_LIMIT_EXCEEDED`, `CANCELLED`)
- `metadata.auth.rejected` (`warning`, on `401` / `503`)
- `metadata.rate_limit.exceeded` (`warning`, on `429`)
- `metadata.server.unexpected_error` (`error`, captured to Sentry when enabled)

All existing auth, SSRF, global deadline, cancellation, rate-limit, and JSON response contracts are preserved.

---

## 8. Offline & Persistence Event Coverage

Bounded state-transition telemetry (never per-click/high-volume events):
- **`src/lib/offline/offline-queue-db.ts`:** `offline.storage.memory_fallback` (when IDB unavailable or write fails), `offline.storage.idb_recovered` (when `promoteMemoryFallbackToIDB()` promotes records), `offline.lease.failed` (on fail-closed lease storage error).
- **`src/services/offline-sync-service.ts`:** `offline.sync.auth_paused`, `offline.lease.failed`, `offline.sync.retry_scheduled` (`warning`), `offline.sync.dead_letter` (`error` on `failed_permanent`).
- **`src/services/resource-service.ts`:** `persistence.remote.failed` (`warning` on transient/auth fallback), `persistence.remote.rejected_non_retryable` (`error` on non-retryable rejection).

---

## 9. Privacy & Redaction Controls

- **Allowlist (`src/lib/observability/redaction.ts`):** `ALLOWED_TELEMETRY_FIELDS` permits only operational keys (`provider`, `statusCode`, `attempt`, `queueStatus`, `storageMode`, `retryable`, `category`, `reason`, `correlationHash`, `cacheHit`, `fallbackUsed`, `promotedCount`, `operationType`, `errorName`, `targetOrigin`). Fields like `notes`, `description`, `email`, `cookie`, `headers`, and `userId` are stripped.
- **Pattern Redaction (`redactSensitiveString`):** Redacts `Bearer ...`, JWTs (`eyJ...`), `postgres://`/`redis://` connection strings, Supabase/GitHub/Google/secret keys, and `apikey=`/`token=`/`password=` pairs.
- **URL Sanitization (`sanitizeUrlForTelemetry`):** Strips query strings, fragments, and `user:pass@` credentials, retaining only `origin + pathname`.
- **Non-Reversible Correlation (`hashCorrelationId`):** 64-bit FNV-1a hex digest (`h_...`) replaces raw user UUIDs.
- **Sentry Hooks (`src/lib/observability/sentry-config.ts`):** `sanitizeSentryEvent` strips `request.headers`, `request.cookies`, `request.data`, `request.query_string`, `user.email`, `user.ip_address`, and raw `user.id`; `sanitizeSentryBreadcrumb` strips query strings from navigation/fetch URLs.

---

## 10. Environment Variables Required

Documented in `.env.example` (no values committed):
- `NEXT_PUBLIC_SENTRY_DSN` — Client-side Sentry DSN (optional; inert when omitted)
- `SENTRY_DSN` — Server/Edge Sentry DSN (optional; inert when omitted)
- `SENTRY_ENVIRONMENT` — Deployment environment tag (e.g., `production`, `preview`)
- `SENTRY_ORG` — Sentry organization slug (for source-map upload during CI/build)
- `SENTRY_PROJECT` — Sentry project slug (for source-map upload during CI/build)
- `SENTRY_AUTH_TOKEN` — Secret CI/Vercel build token for source-map upload (optional; source-map upload is disabled when absent)

---

## 11. Tests & Exact Results

- `node scripts/verify-phase-09-ws2.js` (`[Unit]`, `[Static]`): **10 passed, 0 failed**
  - Verified telemetry schema + allowlist, secret/token/JWT/connection-string redaction, URL query stripping, non-reversible correlation hash, expected vs. unexpected error classification, missing/placeholder DSN inert behavior, `beforeSend`/`beforeBreadcrumb` sanitization, disabled sink no-op, metadata route instrumentation, Next.js 15 Sentry & error boundary wiring, and offline/persistence/auth/SW telemetry.
- All 17 Phase 05–08 deterministic suites: **0 failures (`REGRESSION_FAILURES=0`)** (`279` asserted checks across suites printing numeric totals, plus `verify-uuid-migration-reliability.js` and `verify-phase-06-c.js` exiting `0`).

---

## 12. Build / Type-Check / Lint Results

- `npm run type-check` (`tsc --noEmit`): **PASS (0 errors)**
- `npm run lint` (`next lint`): **PASS (`✔ No ESLint warnings or errors`)**
- `npm run build` (`next build`): **PASS (Compiled in 26.9s, 7/7 static pages, `/api/metadata/extract` dynamic route built)**

---

## 13. External Owner Configuration Still Required

1. Create a Sentry project for DevVault and configure `NEXT_PUBLIC_SENTRY_DSN`, `SENTRY_DSN`, `SENTRY_ENVIRONMENT`, and optionally `SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_AUTH_TOKEN` in Vercel Environment Variables.
2. **WS1 CSP Compatibility Note:** When `NEXT_PUBLIC_SENTRY_DSN` is enabled in production, update WS1's `src/lib/security/headers.ts` `connect-src` directive to include the Sentry ingest origin (e.g., `https://*.ingest.sentry.io`) or configure a same-origin Sentry `tunnelRoute`.
3. Configure an external uptime monitor (e.g., Better Stack) targeting `GET https://devvault-nine.vercel.app/api/health` after WS1 and WS2 are merged and deployed.

---

## 14. Known Limitations

- Sentry event delivery and source-map upload are **not** live-verified because no owner Sentry DSN or auth token is configured in this repository.
- Uptime monitoring is **not** active (WS1 `/api/health` is on a separate unmerged branch and no external probe account is configured).
- Metadata rate limiting and caching remain process-local per serverless instance.

---

## 15. OPS-01 Status & Verification Matrix

- **Implemented & Locally Verified:** Shared telemetry schema, privacy redaction/allowlist, expected vs. unexpected error classification, Next.js 15 Sentry client/server/edge hooks, React error boundaries, metadata API instrumentation, offline/persistence/auth/SW bounded telemetry, and deterministic WS2 verification suite.
- **Implemented But Awaiting DSN/Configuration:** Live Sentry event ingestion (`NEXT_PUBLIC_SENTRY_DSN` / `SENTRY_DSN`) and build-time source-map upload (`SENTRY_AUTH_TOKEN`).
- **Externally Configured & Live Verified:** None (no external Sentry event or uptime alert has been triggered or verified).
- **Not Implemented (Out of WS2 Scope):** External uptime monitor provisioning (Better Stack), WS3 persistent degraded-storage banner (`OPS-06`), distributed rate limiting (`OPS-05`).

---

## 16. Production Verification Checklist

1. Merge WS1 (`feat/phase-09-ws1-health-security-ci`) and WS2 (`feat/phase-09-ws2-observability`) into `main`, adding the Sentry ingest origin to `connect-src` in `headers.ts` if client-side Sentry is enabled.
2. Configure `NEXT_PUBLIC_SENTRY_DSN`, `SENTRY_DSN`, `SENTRY_ENVIRONMENT=production` (and optional `SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_AUTH_TOKEN`) in Vercel.
3. Deploy to production and verify a controlled test exception appears in Sentry with scrubbed headers/cookies/user PII and clean `X-Request-Id` correlation.
4. Configure external uptime probe against `https://devvault-nine.vercel.app/api/health` expecting HTTP `200` and `status: "ok"`.
