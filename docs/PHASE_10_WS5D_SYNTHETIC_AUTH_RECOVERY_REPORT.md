# DevVault Phase 10 — WS5-D: Synthetic Auth Recovery Verification Report

**Repository:** `arman080325/DevVault`  
**Main Baseline (`origin/main`):** `d0a98a1ba1e641eddc450b0381053c5e961804e0`  
**Recovery Project:** `DevVault-Recovery-Drill` (`zsjrkwcdyxtbnbbkeleo`)  
**Organization:** `Arman's Dev Extra` (`faanwfjyoatpabufjfwd`, Free tier)  
**Region:** `ap-south-1` (Mumbai)  
**Documentation Branch:** `docs/phase-10-ws5d-synthetic-auth-recovery` (`D:\Projects\DevVault-phase10-ws5d`)

---

## 1. Test Results Matrix

| Test ID | Scope | Expected Result | Actual Result | Status |
| --- | --- | --- | --- | --- |
| `WS5D-01` | Auth trigger `on_auth_user_created` & `public.handle_new_user()` | Trigger enabled on `auth.users`; `SECURITY DEFINER`, `search_path=""` | `tgenabled: "O"`, `secdef: true`, `config: ["search_path=\"\""]` | **PASS** |
| `WS5D-02` | Recovery Auth email provider settings (`/auth/v1/settings`) | Inspect signup & confirmation settings without paid services | `disable_signup: false`, `mailer_autoconfirm: false`, `email_enabled: true` | **PASS** |
| `WS5D-03` | Unauthenticated (`anon`) access denial on `public.profiles` | `GET /rest/v1/profiles?select=id` rejected without user JWT | Returned HTTP `401` | **PASS** |
| `WS5D-04` | Synthetic user signup, `handle_new_user` execution & password session | Create 2 disposable users, verify `profiles.id = auth.users.id`, test login | `POST /auth/v1/signup` returned HTTP `429` (`over_email_send_rate_limit`: `email rate limit exceeded`) with `mailer_autoconfirm: false` | **BLOCKED** |
| `WS5D-05` | Cross-user profile read/update isolation via live sessions | User A cannot read/update User B's profile | Cannot obtain confirmed synthetic user JWTs because `WS5D-04` is blocked by email confirmation / SMTP rate limit | **BLOCKED** |

---

## 2. Cleanup & Isolation Confirmation

- **Database Row Counts (`execute_sql` after tests):** `auth.users = 0`, `public.profiles = 0` (no leftover synthetic users or orphaned profile records).
- **No Security Bypasses:** Did not insert directly into `auth.users`, did not weaken RLS, did not disable triggers or email confirmation, and did not enable paid SMTP/Auth services.
- **Production Isolation:** Production project `jjzwpydspnhpoxhckeko` was untouched; no production emails, credentials, or tokens were used or exposed.
- **Recovery Project:** `DevVault-Recovery-Drill` (`zsjrkwcdyxtbnbbkeleo`) remains intact on Free tier awaiting owner review.

---

## 3. Unblock Options for Owner Review

To complete `WS5D-04` and `WS5D-05` on `zsjrkwcdyxtbnbbkeleo`:
1. Temporarily enable **Confirm email = OFF** (auto-confirm) in `DevVault-Recovery-Drill` Auth settings (only on the isolated recovery project, never production) or configure a free test SMTP / create 2 confirmed test users via Dashboard -> Authentication -> Users, then re-run `WS5D-04` and `WS5D-05`.

---

## 4. Final Classification

**`BLOCKED`** *(Trigger/function hardening and unauthenticated `401` denial passed, but live synthetic user signup/session tests are blocked by `mailer_autoconfirm: false` and Supabase Free-tier `429 over_email_send_rate_limit`.)*
