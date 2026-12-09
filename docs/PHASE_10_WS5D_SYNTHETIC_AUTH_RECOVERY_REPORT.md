# DevVault Phase 10 — WS5-D: Synthetic Auth Recovery Verification Report (Retry)

**Repository:** `arman080325/DevVault`  
**Main Baseline (`origin/main`):** `d0a98a1ba1e641eddc450b0381053c5e961804e0`  
**Recovery Project:** `DevVault-Recovery-Drill` (`zsjrkwcdyxtbnbbkeleo`)  
**Organization:** `Arman's Dev Extra` (`faanwfjyoatpabufjfwd`, Free tier)  
**Region:** `ap-south-1` (Mumbai)  
**Documentation Branch:** `docs/phase-10-ws5d-synthetic-auth-retry` (`D:\Projects\DevVault-phase10-ws5d-retry`)

---

## 1. Dashboard-Created Synthetic Users & Trigger Verification

Verified via read-only SQL on `zsjrkwcdyxtbnbbkeleo` (no emails, passwords, or tokens exposed):

| Synthetic Auth User ID | `email_confirmed_at` Present | Corresponding `public.profiles.id` | IDs Match | `role_title` |
| --- | --- | --- | --- | --- |
| `486b5f63-c242-497b-b980-ae2c6338d5c1` | `true` | `486b5f63-c242-497b-b980-ae2c6338d5c1` | `true` | `Personal vault` |
| `ad19e9bd-b084-4993-b5b3-f302ceccd782` | `true` | `ad19e9bd-b084-4993-b5b3-f302ceccd782` | `true` | `Personal vault` |

---

## 2. Test Results Matrix

| Test ID | Scope | Expected Result | Actual Result | Status |
| --- | --- | --- | --- | --- |
| `WS5D-01` | Auth trigger `on_auth_user_created` & `public.handle_new_user()` | Trigger enabled; `SECURITY DEFINER`, `search_path=""` | `tgenabled: "O"`, `secdef: true`, `config: ["search_path=\"\""]` | **PASS** |
| `WS5D-02` | Dashboard-created synthetic users & confirmation status | 2 confirmed users exist in `auth.users` | Both `486b5f63-...` and `ad19e9bd-...` have `email_confirmed_at` set | **PASS** |
| `WS5D-03` | `handle_new_user()` automatic `public.profiles` provisioning | 2 matching `public.profiles` rows created automatically | Both profiles exist with `profiles.id = auth.users.id` | **PASS** |
| `WS5D-04` | Unauthenticated (`anon`) access denial with 2 profiles present | `GET /rest/v1/profiles?select=id` rejected | Returned HTTP `401` | **PASS** |
| `WS5D-05` | Independent authenticated sessions, own-profile read/update & cross-user denial | Sign in via `/auth/v1/token?grant_type=password` and test REST RLS | **BLOCKED:** Passwords set in Dashboard are not available to the agent (and must not be pasted in chat or bypassed by spoofing `auth.uid()`) | **BLOCKED** |

---

## 3. Cleanup & Isolation Status

- **Synthetic Users Retained Temporarily:** Because `WS5D-05` requires the Dashboard-set passwords (or owner-executed session check), `486b5f63-c242-497b-b980-ae2c6338d5c1` and `ad19e9bd-b084-4993-b5b3-f302ceccd782` were **not** prematurely deleted.
- **Production Isolation:** Production project `jjzwpydspnhpoxhckeko` was untouched; no real user data, production credentials, or paid features were used.

---

## 4. Final Classification

**`PARTIAL`** *(Confirmed `on_auth_user_created` -> `public.handle_new_user()` profile provisioning for both Dashboard-created confirmed users and `anon` HTTP `401` denial; live password-session own/cross-user REST tests remain blocked because Dashboard user passwords are not available to the agent.)*
