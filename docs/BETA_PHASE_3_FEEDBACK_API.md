# DevVault — Phase 3.3: Beta Feedback Submission APIs

## 1. Endpoints

### `POST /api/feedback`
- **Runtime:** Node.js (`force-dynamic`), `Cache-Control: no-store`.
- **Auth & Eligibility:** Requires valid Supabase user (`401` if unauthenticated) with `isBetaTester === true` or `isAdmin === true` (`403 BETA_ACCESS_REQUIRED` otherwise; `503` if auth/admin service unconfigured).
- **Rate Limiting:** `SlidingWindowRateLimiter` (`10` submissions / `10 min` per `userId`, `process-local`, returning `429` + `Retry-After`).
- **Validation (`CreateFeedbackSchema`, `.strict()`):**
  - `title`: 3–160 chars.
  - `description`: 10–4000 chars.
  - `category`: `bug | ux | feature | performance | other`.
  - `severity`: `low | medium | high | critical` (default `medium`).
  - `idempotencyKey`: optional UUID (`23505` returns existing report with `200`, `deduplicated: true`).
  - `diagnostics`: optional `{ appVersion, routeContext, viewport, browserInfo, isOnline, syncStatus }`.
  - Rejects forged `user_id`, `beta_tester_id`, `status`, `admin_notes`, `triaged_by`, etc. with `400`.
- **Privacy:** `sanitizeRouteContext()` strips origins, query strings, and fragments; `redactSensitiveString()` redacts JWTs/Bearer tokens/keys.

### `POST /api/feedback/[id]/attachments`
- **Runtime:** Node.js (`force-dynamic`), `Cache-Control: no-store`.
- **Auth & Ownership:** Requires valid UUID (`400`), authenticated beta tester/admin (`401`/`403`), existing `beta_feedback` row (`404`), and `feedback.user_id === requester.id` (`403`, even for admins).
- **File Validation:**
  - `multipart/form-data` with `file` field, `1..4,194,304` bytes (4 MiB per file; `413` if `> 4 MiB` or if multipart `Content-Length > 4,456,448` bytes / 4 MiB + 256 KiB).
  - Maximum screenshots per feedback report: `3`.
  - Accepted formats: JPEG, PNG, and WebP (`image/jpeg`, `image/png`, `image/webp` only; rejects SVG/HTML/spoofed files via **magic-byte verification**).
  - The 4 MiB application-level limit is intentionally lower than the private `feedback-attachments` Storage bucket's 5 MiB ceiling to remain compatible with Vercel's 4.5 MB serverless request-body limit.
  - Unpredictable Storage path `<userId>/<feedbackId>/<uuid>.<ext>` in private `feedback-attachments` bucket.
- **Atomicity & Orphan Cleanup:**
  - Pre-checks `< 3` attachments, uploads to Storage, then inserts `beta_feedback_attachments` (backed by DB `FOR UPDATE` trigger).
  - If DB insert fails (including concurrent `23514` limit), immediately calls `storage.from('feedback-attachments').remove([storagePath])`.

## 2. Accepted Limitations
- **Rate Limiting (`L-4`):** `SlidingWindowRateLimiter` defaults to `enforcementMode: 'process-local'` (per serverless instance) until a distributed store is configured. Any future distributed rate-limiter backend must handle backend failures with structured `503` service errors rather than throwing unhandled rejections.
- **Image Signature Validation (`L-3`):** Server-side validation checks file size, declared MIME type, and leading magic bytes (`JPEG`, `PNG`, `WebP`) rather than performing full image decoding or structural footer/chunk integrity validation. This is an accepted V1 beta limitation alongside private bucket storage (`public = false`) and non-executable image MIME restrictions.

