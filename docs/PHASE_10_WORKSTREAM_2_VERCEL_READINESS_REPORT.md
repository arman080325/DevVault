# DevVault — Phase 10, WS2: Vercel Production Readiness Audit Report

**Repository:** `arman080325/DevVault`  
**Main Baseline (`origin/main`):** `d0a98a1ba1e641eddc450b0381053c5e961804e0`  
**Documentation Branch:** `docs/phase-10-ws2-vercel-readiness` (`D:\Projects\DevVault-phase10-ws2`)  
**Mode:** Strictly Read-Only Audit (no deployments, env changes, or setting mutations performed)

---

## 1. Vercel Project Identity

- **Project Name:** `devvault`
- **Project ID:** `prj_I3gPrl8479JBSntI5sKlr7f7SC9s`
- **Team / Account ID:** `team_IYbzRXWXjdEqxMq9I5gP8VsE`
- **Framework Preset:** `nextjs`
- **Node.js Version:** `22.x`
- **Deployment Protection:**
  - `passwordProtection.enabled`: `false`
  - `ssoProtection.enabled`: `true` (`deploymentType: "all_except_custom_domains"`) — protects `.vercel.app` preview URLs via SSO while keeping the primary domain accessible.
  - `trustedIps.enabled`: `false`
- **Production Domain:** `devvault-nine.vercel.app` (`verified: true`, `gitBranch: null` -> production target)
- **Additional Project Aliases:** `devvault-armans-projects-a8a7242b.vercel.app`, `devvault-git-main-armans-projects-a8a7242b.vercel.app`

---

## 2. Git Integration & Production Branch

- Connected GitHub repository: `arman080325/DevVault`
- Production deployments (`target: "production"`) deploy from `main`; feature/docs branches deploy as preview deployments (`target: null`).

---

## 3. Build Configuration Alignment

| Setting | Vercel Project | Repository (`package.json`, `.github/workflows/ci.yml`, `next.config.ts`) | Alignment |
| --- | --- | --- | --- |
| **Framework** | `nextjs` | `next: 15.5.29` | **Aligned** |
| **Node.js Runtime** | `22.x` | CI uses Node `22` | **Aligned** |
| **Build / Lint / Type-Check** | Default Next.js build | `next build`, `next lint`, `tsc --noEmit` | **Aligned** |

---

## 4. Environment Variable Audit (Names & Presence Only — Zero Decryption)

Inspected via Vercel `filter_project_envs` with `decrypt: "false"` (`hiddenProductionEnvCount: 0`):

| Variable | Exists in Vercel | Target Environment | Required / Optional | Status |
| --- | --- | --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | **Yes** (encrypted) | `production` | **Required** | Configured (value not decrypted) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | **Yes** (encrypted) | `production` | **Required** | Configured (value not decrypted) |
| `NEXT_PUBLIC_APP_ENV` | **Yes** (encrypted) | `production` | Optional | Configured |
| `NEXT_PUBLIC_SITE_URL` | **Yes** (encrypted) | `production` | Optional | Configured |
| `NEXT_PUBLIC_SENTRY_DSN` | **No** | — | Optional | Absent (Sentry safely inert) |
| `SENTRY_DSN` | **No** | — | Optional | Absent (Sentry safely inert) |
| `SENTRY_ENVIRONMENT` | **No** | — | Optional | Absent |
| `SENTRY_ORG` / `SENTRY_PROJECT` / `SENTRY_AUTH_TOKEN` | **No** | — | Optional | Absent (source-map upload disabled) |
| `METADATA_EXTRACTION_DEADLINE_MS` | **No** | — | Optional | Absent (defaults to `8000ms`) |
| `GITHUB_TOKEN`, `YOUTUBE_API_KEY`, `META_APP_TOKEN`, `INSTAGRAM_APP_*` | **No** | — | Optional | Absent (optional provider headroom) |
| `ALLOW_DEV_METADATA_TEST_AUTH`, `METADATA_TEST_AUTH_TOKEN` | **No** | — | Dev/CI Only | Absent (desired for production) |

---

## 5. Deployment History & Live Read-Only Verification

- **Latest Production Deployment:** `dpl_6gD4JLw3wfVZYTPbA8eH9zGY4j7g`
  - **State:** `READY` (`target: "production"`, `isRollbackCandidate: true`)
  - **Commit Ref / SHA:** `main` / `d0a98a1ba1e641eddc450b0381053c5e961804e0` (matches `origin/main` HEAD)
- **Recent History (Last 10 Deployments):** `1` production deployment + `9` preview deployments, all `READY` (`0` failed or canceled).
- **Read-Only Live Probe (`GET https://devvault-nine.vercel.app/api/health`):**
  - HTTP `200`, `Cache-Control: no-store`
  - Body: `{"status":"ok","service":"devvault","checks":{"liveness":"ok","configuration":"ok"}}`
  - Security headers verified on response: `Content-Security-Policy` present, `Strict-Transport-Security: max-age=31536000`, `X-Frame-Options: DENY`.

---

## 6. Sentry & CSP Configuration

- `src/lib/security/headers.ts` (`resolveSentryIngestOrigin()`) appends the exact `NEXT_PUBLIC_SENTRY_DSN` origin to `connect-src` only when configured.
- Because `NEXT_PUBLIC_SENTRY_DSN` and `SENTRY_DSN` are currently absent in Vercel, Sentry client/server/edge hooks remain safely disabled/inert, and `connect-src` contains no Sentry ingest origin.

---

## 7. Findings & Severity

| Severity | Finding | Evidence | Recommended Action |
| --- | --- | --- | --- |
| **MEDIUM** | **Sentry observability not yet provisioned** | `NEXT_PUBLIC_SENTRY_DSN` / `SENTRY_DSN` absent in Vercel | Provision Sentry project and set `NEXT_PUBLIC_SENTRY_DSN`, `SENTRY_DSN`, `SENTRY_ENVIRONMENT` (and optional source-map vars), then redeploy. |
| **MEDIUM** | **Preview env vars not targeted** | All 4 Supabase/app env vars target `["production"]` only | Optionally add `preview` target for `NEXT_PUBLIC_SUPABASE_*` if testing authenticated flows on PR previews. |
| **LOW** | **Optional metadata provider tokens absent** | `GITHUB_TOKEN`, `YOUTUBE_API_KEY`, `META_APP_TOKEN` absent | Optional; add only if metadata extraction hits upstream rate limits. |

*(Zero `CRITICAL` or `HIGH` blocking findings identified.)*

---

## 8. Exact Owner Actions Required

1. Decide whether to enable Sentry in production (provision DSN/tokens in Vercel and redeploy).
2. Provision external uptime monitoring (e.g., Better Stack) targeting `https://devvault-nine.vercel.app/api/health`.
3. Optionally target `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` to `preview` if PR previews need live Supabase auth.

---

## 9. Final Readiness Classification

**`READY WITH DOCUMENTED CONDITIONS`**

*Production deployment `dpl_6gD4JLw3wfVZYTPbA8eH9zGY4j7g` (`d0a98a1ba1e641eddc450b0381053c5e961804e0`) is `READY`, aligned with `origin/main`, configured with required `NEXT_PUBLIC_SUPABASE_*` env vars, and serving HTTP `200` on `/api/health` with security headers. Remaining conditions are owner-controlled Sentry provisioning and external uptime monitoring.*
