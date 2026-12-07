# DevVault — Phase 10, Workstream 4: Production Observability & Uptime Monitoring Report

**Repository:** `arman080325/DevVault`  
**Production URL:** `https://devvault-nine.vercel.app`  
**Health Endpoint:** `https://devvault-nine.vercel.app/api/health`  
**Production Baseline (`origin/main`):** `d0a98a1ba1e641eddc450b0381053c5e961804e0`  
**Current Production Deployment:** `dpl_6gD4JLw3wfVZYTPbA8eH9zGY4j7g` (`READY`)  
**Documentation Branch:** `docs/phase-10-ws4-production-observability` (`D:\Projects\DevVault-phase10-ws4`)

---

## 1. Existing Code Inventory (WS4-A)

All observability, privacy redaction, and CSP integration code is already merged on `main` (`d0a98a1ba1e641eddc450b0381053c5e961804e0`):
- **Initialization & Boundaries:** `src/instrumentation-client.ts`, `sentry.server.config.ts`, `sentry.edge.config.ts`, `src/instrumentation.ts` (`register()` + `onRequestError`), `src/app/error.tsx`, `src/app/global-error.tsx`, `next.config.ts` (`withSentryConfig`).
- **Telemetry & Redaction:** `src/lib/observability/redaction.ts`, `src/lib/observability/telemetry.ts`, `src/lib/observability/sentry-config.ts`.
- **CSP Origin Resolution:** `src/lib/security/headers.ts` (`resolveSentryIngestOrigin()` appends only the exact origin of `NEXT_PUBLIC_SENTRY_DSN` to `connect-src` when configured).
- **Environment & Incident Docs:** `.env.example`, `docs/PRODUCTION_ENVIRONMENT_REFERENCE.md`, `docs/INCIDENT_AND_SECURITY_RESPONSE_RUNBOOK.md`.
- **Code Changes Required (WS4-C):** **None.** No application code changes are necessary.

---

## 2. Privacy & Redaction Assessment

- **Independent DSNs:** `resolveSentryDsn(true)` reads `NEXT_PUBLIC_SENTRY_DSN`; `resolveSentryDsn(false)` reads `SENTRY_DSN || NEXT_PUBLIC_SENTRY_DSN`. When absent or placeholder, Sentry remains inert.
- **Scrubbing (`sanitizeSentryEvent` / `sanitizeSentryBreadcrumb` / `redactSensitiveString`):** Strips `request.headers`, `request.cookies`, `request.data`, `request.query_string`, `user.email`, `user.ip_address`, raw `user.id`, and URL query parameters; redacts `Bearer` tokens, JWTs (`eyJ...`), connection strings, API keys, and `password`/`token`/`apikey` pairs.
- **Session Replay:** Disabled (`replaysSessionSampleRate: 0`, `replaysOnErrorSampleRate: 0`).
- **Source Maps:** Disabled unless `SENTRY_AUTH_TOKEN` is set at build time (`sourcemaps: { disable: !process.env.SENTRY_AUTH_TOKEN }`).

---

## 3. Current External Account & Vercel Status

- **Vercel Environment Variables (`devvault` / `prj_I3gPrl8479JBSntI5sKlr7f7SC9s`):** `NEXT_PUBLIC_SENTRY_DSN`, `SENTRY_DSN`, `SENTRY_ENVIRONMENT`, `SENTRY_ORG`, `SENTRY_PROJECT`, and `SENTRY_AUTH_TOKEN` are **absent**. Sentry is safely inert.
- **External Sentry / Uptime Accounts:** No Sentry or external uptime provider (e.g., Better Stack) is connected in this environment, and no monitor is provisioned yet.

---

## 4. Owner Configuration Approval Gate (WS4-B)

Explicit owner approval is required before provisioning external services or modifying Vercel:

### A. Sentry Configuration Plan
- **Project:** Create (or select existing) Sentry project (Platform: **Next.js**).
- **Required Vercel Variables (`target: ["production"]`):**
  - `NEXT_PUBLIC_SENTRY_DSN` (browser capture; also triggers exact ingest origin in CSP `connect-src` at build/runtime)
  - `SENTRY_DSN` (Node.js & Edge server capture)
  - `SENTRY_ENVIRONMENT=production`
- **Optional Source-Map Upload Variables (`target: ["production"]`, if source maps desired):**
  - `SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_AUTH_TOKEN`
- **Redeployment Requirement:** **Yes** — `NEXT_PUBLIC_SENTRY_DSN` is inlined into the client bundle and `headers.ts` CSP during `next build`, so a controlled production redeployment (separately authorized) is required after adding variables.

### B. External Uptime Monitoring Plan
- **Proposed Provider:** Better Stack (or owner-preferred uptime provider).
- **Target URL:** `https://devvault-nine.vercel.app/api/health`
- **HTTP Method / Expected Status:** `GET` -> HTTP `200` (unauthenticated, no cookies/headers)
- **Check Cadence:** Every `5 minutes`, timeout `10 seconds`, alert after `2` consecutive failures.
- **Notifications:** Recovery notifications enabled; owner-controlled email/Slack/webhook destination.

---

## 5. Verification Status (Live Evidence)

| Component | Status | Notes |
| --- | --- | --- |
| **Synthetic Sentry Event (`DEVVAULT_OBSERVABILITY_SMOKE_TEST`)** | **BLOCKED (Awaiting Owner DSN & Deploy)** | Cannot verify live ingestion until owner provisions Sentry project, approves Vercel env vars, and authorizes redeploy. |
| **External Uptime First Check & Test Alert** | **BLOCKED (Awaiting Owner Account & Approval)** | Cannot provision monitor or verify test alert without owner-authorized uptime account/destination. |

---

## 6. Operational Ownership & Response

Once provisioned and verified, incident triage follows `docs/INCIDENT_AND_SECURITY_RESPONSE_RUNBOOK.md` (filter Sentry by `environment: production` and `requestId`; disable by unsetting DSNs and redeploying if an event flood occurs).

---

## 7. Final Classification

**`BLOCKED — OWNER CONFIGURATION APPROVAL REQUIRED`**
