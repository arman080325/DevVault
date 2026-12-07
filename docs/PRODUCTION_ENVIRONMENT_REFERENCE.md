# DevVault — Production Environment Variable Reference (`OPS-07`)

**Repository:** `arman080325/DevVault`  
**Production URL:** `https://devvault-nine.vercel.app/`  
**Supabase Project:** `jjzwpydspnhpoxhckeko` (`ap-south-1`, Mumbai)  

---

## 1. Build-Time vs. Runtime Implications (Next.js 15 & Vercel)

- **`NEXT_PUBLIC_*` variables are inlined at `next build` time.**
  - `src/lib/supabase/client.ts` reads `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
  - If `next build` runs without these two variables, the client bundle permanently disables cloud sync even if runtime environment variables are later added in Vercel.
  - Any change to `NEXT_PUBLIC_*` variables in Vercel **requires a fresh redeployment/build**.
- **Server-only variables** (no `NEXT_PUBLIC_` prefix) are read dynamically at runtime by Node.js serverless routes (`src/app/api/metadata/extract/route.ts`) and build-time Sentry plugins (WS2).

---

## 2. Complete Verified Environment Variable Inventory

### A. Public Client & Auth Variables (`main`)

| Variable | Scope | Required | Phase | Purpose | Sensitive | Example Placeholder |
| --- | --- | --- | --- | --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Client & Server | **Yes** | Build + Runtime | Hosted Supabase project URL (`client.ts`, `server.ts`, `auth-config.ts`) | No (public) | `https://your-project-ref.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Client & Server | **Yes** | Build + Runtime | Supabase `anon`/publishable key protected by RLS | No (public) | `eyJhbGci...your-anon-key-here` |
| `NEXT_PUBLIC_SITE_URL` | Client & Server | Optional | Build + Runtime | Explicit origin for OAuth/auth redirects | No | `https://devvault-nine.vercel.app` |
| `NEXT_PUBLIC_APP_ENV` | Client & Server | Optional | Build + Runtime | Environment identifier (`development` / `production`) | No | `production` |

### B. Server-Only Metadata & Provider Variables (`main`)

| Variable | Scope | Required | Phase | Purpose | Sensitive | Environments |
| --- | --- | --- | --- | --- | --- | --- |
| `METADATA_EXTRACTION_DEADLINE_MS` | Server | Optional | Runtime | Global metadata extraction deadline in ms (`250`–`25000`, default `8000`) | No | Prod / Preview / Dev |
| `GITHUB_TOKEN` | Server | Optional | Runtime | GitHub API token for higher rate limits in `github.provider.ts` | **Yes** | Prod / Preview / Dev |
| `YOUTUBE_API_KEY` | Server | Optional | Runtime | YouTube Data API key in `youtube.provider.ts` | **Yes** | Prod / Preview / Dev |
| `META_APP_TOKEN` | Server | Optional | Runtime | Meta oEmbed app token in `instagram.provider.ts` / `oembed.client.ts` | **Yes** | Prod / Preview / Dev |
| `INSTAGRAM_APP_TOKEN` | Server | Optional | Runtime | Alternative Instagram oEmbed token in `oembed.client.ts` | **Yes** | Prod / Preview / Dev |
| `INSTAGRAM_APP_ID` | Server | Optional | Runtime | Used with `INSTAGRAM_APP_SECRET` (`id|secret`) if `META_APP_TOKEN` is unset | **Yes** | Prod / Preview / Dev |
| `INSTAGRAM_APP_SECRET` | Server | Optional | Runtime | Paired with `INSTAGRAM_APP_ID` for Instagram oEmbed | **Yes** | Prod / Preview / Dev |
| `ALLOW_DEV_METADATA_TEST_AUTH` | Server | Dev/CI Only | Runtime | Enables test-token auth in `auth-config.ts` (`false`/unset in Prod & Preview; rejected automatically when `VERCEL_ENV` is `production` or `preview`) | No | Local Dev / CI only |
| `METADATA_TEST_AUTH_TOKEN` | Server | Dev/CI Only | Runtime | Bearer token (>= 16 chars) when `ALLOW_DEV_METADATA_TEST_AUTH=true` | **Yes** | Local Dev / CI only |

### C. Platform-Injected & Tooling Variables (`main`)

| Variable | Referenced In | Notes |
| --- | --- | --- |
| `VERCEL_ENV` | `src/lib/metadata/auth-config.ts` | Injected automatically by Vercel (`production`, `preview`, `development`). Never override manually in Vercel. |
| `NODE_ENV` | `layout.tsx`, `service-worker-register.tsx`, `dev-verify-rls/page.tsx`, `auth-config.ts` | Managed by Next.js / Node.js runtime. |
| `DATABASE_URL` | `prisma/schema.prisma:8` only | Used only by Prisma schema definition; **not** used by runtime Next.js `src/` code. |
| `SUPABASE_SERVICE_ROLE_KEY` | **Not used in `src/`** | Verified absent from runtime app code and `.env.example` (`verify-phase-02.js`, `verify-phase-06-c.js`). **Never** expose in client or Vercel runtime without explicit server-only need. |

### D. Observability Variables (Pending Phase 09 WS2 Merge)

These variables are supported on the unmerged `feat/phase-09-ws2-observability` branch (and remain safely inert when omitted):

| Variable | Scope | Required | Phase | Purpose | Sensitive |
| --- | --- | --- | --- | --- | --- |
| `NEXT_PUBLIC_SENTRY_DSN` | Client | Optional | Build + Runtime | Browser Sentry DSN | No (public DSN) |
| `SENTRY_DSN` | Server & Edge | Optional | Runtime | Server/Edge Sentry DSN | No (DSN) |
| `SENTRY_ENVIRONMENT` | Server & Client | Optional | Build + Runtime | Sentry environment tag (`production` / `preview`) | No |
| `SENTRY_ORG` | Build / CI | Optional | Build | Sentry org slug for source-map upload | No |
| `SENTRY_PROJECT` | Build / CI | Optional | Build | Sentry project slug for source-map upload | No |
| `SENTRY_AUTH_TOKEN` | Build / CI | Optional | Build | Secret token for uploading source maps | **Yes** |

---

## 3. Vercel Environment Distinctions

| Environment | `NEXT_PUBLIC_SUPABASE_*` | `ALLOW_DEV_METADATA_TEST_AUTH` | Provider Tokens (`GITHUB_TOKEN`, etc.) |
| --- | --- | --- | --- |
| **Production** (`main`) | Required (Build + Runtime) | **Must be unset / `false`** (enforced in code) | Optional (recommended for rate-limit headroom) |
| **Preview** (PR branches) | Required (Build + Runtime) | **Must be unset / `false`** (enforced in code) | Optional |
| **Development** (local `.env.local`) | Required for cloud sync | Optional (`true` + `>=16` char token for local API tests) | Optional |
