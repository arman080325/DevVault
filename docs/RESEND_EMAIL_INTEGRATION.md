# DevVault — Resend Transactional Email Integration

**Branch:** `feat/resend-transactional-emails`
**Verified Sending Domain:** `mail.devvault.site`
**Default Sender:** `DevVault <notifications@mail.devvault.site>`
**Canonical Production URL:** `https://devvault.site`

---

## 1. Architecture & Data Flow

DevVault uses a centralized, server-only transactional email layer under `src/lib/email/`:

- **`src/lib/email/config.ts`** (`server-only`): Reads `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `NEXT_PUBLIC_SITE_URL`, `ADMIN_NOTIFICATION_EMAILS`, and `RESEND_WEBHOOK_SECRET`. Validates sender formatting and canonical URLs without ever trusting arbitrary request `Host` headers.
- **`src/lib/email/resend-service.ts`** (`server-only`): Maintains a single lazy `Resend` SDK client per API key, enforces a `5000ms` timeout and bounded retry (`2` attempts for transient `429`/`5xx`/timeouts only; permanent `4xx` errors are not retried), forwards `idempotencyKey`, deduplicates in-memory within a 10-minute window, and records privacy-safe telemetry + operational counters.
- **`src/lib/email/templates.ts`**: The 5 application emails, each with a plain-text alternative, strict `escapeHtml()`, and `sanitizeEmailUrl()` origin pinning.
- **`src/lib/email/layout.ts`**: The shared look. Pictures load from `public/email` on the deployed site; every email still reads fully when images are blocked.
- **`src/lib/email/auth-templates.ts`**: The emails Supabase Auth sends, in the same look. `node scripts/build-auth-emails.js` writes them to `supabase/templates` (see the README there for how to put them live).
- **`src/lib/email/workflows.ts`** (`server-only`): Orchestrates the 5 application workflows and resolves recipients via `profiles` / `user_roles` without ever throwing into database mutation handlers.
- **`src/app/api/webhooks/resend/route.ts`**: Verifies Svix `svix-id`, `svix-timestamp`, and `svix-signature` (`HMAC-SHA256`, 5-minute replay window) against `RESEND_WEBHOOK_SECRET` and updates delivery/bounce/complaint counters.

---

## 2. Email Workflow Matrix

| Workflow | Trigger | Recipient | Idempotency Key | Non-Blocking |
|---|---|---|---|---|
| **Beta Invitation** | `POST /api/admin/testers` | Invited tester email | `beta-invite:<testerId>` | Yes (`emailSent` reflects outcome) |
| **Feedback Confirmation** | `POST /api/feedback` (new only) | Authenticated submitter | `feedback-confirm:<feedbackId>` | Yes (never rolls back `201`) |
| **Admin Feedback Alert** | `POST /api/feedback` (new only) | `ADMIN_NOTIFICATION_EMAILS` or `user_roles` admins | `feedback-admin:<feedbackId>` | Yes |
| **Feedback Status Update** | `PATCH /api/admin/feedback/[id]` (status changed) | Feedback owner (`profiles.email`) | `feedback-status:<id>:<updatedAt>:<status>` | Yes |
| **Admin Reply** | `POST /api/admin/feedback/[id]/replies` | Feedback owner (`profiles.email`) | `feedback-reply:<replyId>` | Yes |

### Supabase Auth vs. Resend Responsibility
- **Managed by Supabase Auth:** Signup confirmation, password recovery, magic links, and email-change security notifications.
- **Managed by Resend:** Application-level beta invitations, feedback submission confirmations, administrator feedback alerts, status updates, and administrator replies.

---

## 3. Environment Variable Requirements

| Variable | Scope | Required | Notes |
|---|---|---|---|
| `RESEND_API_KEY` | Server-only Secret | Production (Yes), Preview/Local (Optional) | Fails safely (`EMAIL_NOT_CONFIGURED`) when absent. |
| `RESEND_FROM_EMAIL` | Server Config | Production (Recommended) | Defaults to `DevVault <notifications@mail.devvault.site>`. |
| `NEXT_PUBLIC_SITE_URL` | Public / Canonical Origin | Yes (`https://devvault.site` in prod) | Pins all email CTA links; never uses `Host` headers. |
| `ADMIN_NOTIFICATION_EMAILS` | Server Config | Optional | Comma-separated override; falls back to `user_roles` admins. |
| `RESEND_WEBHOOK_SECRET` | Server-only Secret | Optional | Svix `whsec_...` secret for `/api/webhooks/resend`. |

---

## 4. Security Model & Reliability

- **Secret isolation:** `RESEND_API_KEY` and `RESEND_WEBHOOK_SECRET` are read strictly inside `server-only` modules. `/api/admin/health` exposes only `'set' | 'missing'`, `fromDomain`, and aggregate counters.
- **Injection & Redirect Safety:** Dynamic fields are escaped with `escapeHtml()`; URLs are validated by `sanitizeEmailUrl()` against `NEXT_PUBLIC_SITE_URL`'s origin.
- **Privacy Minimization:** Private screenshot signed URLs, internal `admin_notes`, and raw diagnostics are never included in emails or telemetry.
- **Duplicate & Failure Safety:** Database persistence always completes first; `23505` idempotency retries on `POST /api/feedback` do not re-send emails; unchanged status updates do not notify.

---

## 5. Local Testing & Rollout

- **Offline mocked test suite:** `node scripts/verify-resend-emails.js` (zero real emails sent).
- **Production rollout:** Merge `feat/resend-transactional-emails` to `main` (Production already has `RESEND_API_KEY` and `RESEND_FROM_EMAIL` configured), optionally configure `ADMIN_NOTIFICATION_EMAILS` and `RESEND_WEBHOOK_SECRET` pointing to `https://devvault.site/api/webhooks/resend`, and verify `/api/admin/health` reports `services.emailProvider === "configured"`.
