# DevVault — Beta Authorization & Admin Setup (Phase 2)

## 1. Overview

Phase 2 introduces the database and server-side authorization foundation for DevVault's controlled beta program while leaving ordinary DevVault application usage completely unrestricted for non-beta users.

## 2. Database Migrations Prepared (Not Yet Applied)

1. `supabase/migrations/20261217000000_create_user_roles.sql`
   - Creates `public.user_roles` (`user_id`, `role IN ('admin')`, `granted_by`, `created_at`).
   - Enables RLS with self-read `SELECT` (`auth.uid() = user_id`), revokes `PUBLIC`/`anon` access, and revokes `INSERT`, `UPDATE`, and `DELETE` from `authenticated`.
   - Keeps `profiles.role_title` purely cosmetic.
2. `supabase/migrations/20261217010000_create_beta_testers.sql`
   - Creates `public.beta_testers` with `normalized_email` (`lower(trim(email))` `STORED UNIQUE`), `user_id`, `status IN ('invited', 'active', 'revoked')`, `notes`, `invited_by`, `invited_at`, `activated_at`, `revoked_at`.
   - Enables RLS and revokes all direct `SELECT`, `INSERT`, `UPDATE`, and `DELETE` access from `PUBLIC`, `anon`, and `authenticated` (`service_role` only), keeping admin `notes` and invitation metadata private behind server-side endpoints.

## 3. Server-Side Components & Fail-Closed Security

- `src/lib/supabase/admin.ts`: Server-only Supabase client guarded at compile time via `import "server-only";` and at runtime via `typeof window !== "undefined"`. Reads `SUPABASE_SERVICE_ROLE_KEY` exclusively from server environment variables with `persistSession: false`, `autoRefreshToken: false`, and `detectSessionInUrl: false`.
- `src/lib/auth/admin-guard.ts`: `authenticateRequestUser()` (verifies Bearer JWT or SSR cookie via `supabase.auth.getUser()`) and `requireAdmin()` (checks `public.user_roles` via `createAdminSupabase()`). Fails closed (`401` unauthenticated, `403` non-admin, `503` missing config or DB failure) without exposing internal DB errors or secrets.
- `src/lib/beta/beta-access.ts` & `src/app/api/beta/status/route.ts`: Evaluates beta eligibility and admin status exclusively via `adminSupabase` (no cookie-only fallback on Bearer requests).

## 4. Beta Invitation Lifecycle & `GET /api/beta/status`

- **Lifecycle:**
  - `invited`: Unverified emails remain `invited` (`isBetaTester: false`). Verified matching emails (`email_confirmed_at` present) atomically bind `user_id` (requiring `user_id IS NULL` and `status = 'invited'`) and transition to `active`.
  - Concurrent claims or revocations (0-row conditional `UPDATE`) trigger an authoritative re-query by `id`; activation `UPDATE` DB errors throw and fail closed (`503`).
  - `revoked`: Never auto-reactivated (`isBetaTester: false`, `status: "revoked"`).
  - Foreign `user_id` mismatch: Denied (`isBetaTester: false`, `status: null`).
- **Endpoint Responses (`Cache-Control: no-store` on all responses):**
  - Active tester (`200`): `{ "isBetaTester": true, "status": "active", "isAdmin": false }`
  - Ordinary user (`200`): `{ "isBetaTester": false, "status": null, "isAdmin": false }`
  - Revoked tester (`200`): `{ "isBetaTester": false, "status": "revoked", "isAdmin": false }`
  - Unauthenticated / invalid token (`401`): `{ "error": "Unauthorized", "code": "UNAUTHORIZED", "message": "Authentication required." }`
  - Missing config or DB failure (`503`): `{ "error": "Service Unavailable", "code": "AUTH_NOT_CONFIGURED" | "BETA_STATUS_UNAVAILABLE", "message": "..." }`

## 5. Controlled Owner Provisioning Procedure (Manual, After Migration Approval)

1. Ensure `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` are configured, and add `SUPABASE_SERVICE_ROLE_KEY` as a **server-only** environment variable in Vercel (Production/Preview) and local `.env.local` (never prefix with `NEXT_PUBLIC_`).
2. Apply migrations `20261217000000_create_user_roles.sql` and `20261217010000_create_beta_testers.sql` to the target Supabase project.
3. Look up the owner's verified `auth.users.id` in Supabase Dashboard -> Authentication -> Users, then run in Supabase SQL Editor:
   ```sql
   INSERT INTO public.user_roles (user_id, role, granted_by)
   VALUES ('<OWNER_AUTH_USER_UUID>', 'admin', '<OWNER_AUTH_USER_UUID>')
   ON CONFLICT (user_id) DO NOTHING;
   ```
4. To invite beta testers before Phase 4 Admin UI is built, insert rows into `public.beta_testers` via SQL Editor:
   ```sql
   INSERT INTO public.beta_testers (email, status, invited_by, notes)
   VALUES ('tester@example.com', 'invited', '<OWNER_AUTH_USER_UUID>', 'Cohort 1');
   ```

## 6. Reversibility

- `DROP TABLE IF EXISTS public.beta_testers;` removes beta invitation records without affecting core vault tables (`profiles`, `resources`, `collections`, `tags`, `activity_events`, `saved_searches`).
- `DROP TABLE IF EXISTS public.user_roles;` removes database-backed admin role grants.
