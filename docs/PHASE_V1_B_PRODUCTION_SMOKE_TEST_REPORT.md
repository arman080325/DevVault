# DevVault V1-B — Production Smoke-Test Report

**Date:** 2026-12-16  
**Workstream:** V1-B (Authorized Production Smoke Testing)  
**Production URL:** `https://devvault-nine.vercel.app/`  
**Vercel Deployment:** `dpl_7xH8tN6WsHVwo14Z5YbeAUw6ebMm` (`READY`, `target: production`, `main` @ `d0a98a1ba1e641eddc450b0381053c5e961804e0`)  
**Supabase Project:** `jjzwpydspnhpoxhckeko` (`ap-south-1`)  
**Release Worktree / Branch:** `D:\Projects\DevVault-v1-release` / `release/v1.0.0` (uncommitted report awaiting owner review)  

---

## 1. Test Account Readiness & Isolation

- **Personal Account (`AK`, Page 14):** Left completely untouched (`"Local resources waiting to sync"` preserved; zero writes, clears, or sign-outs).
- **Testing Profile (`"DevVault V1 Testing"`, Page 16):**
  - **Test Account A:** `Saniket` (disposable test account created by owner for V1-B).
  - **Test Account B:** `Arman Khan` (disposable isolation test account).
  - Zero passwords, OTPs, cookies, Authorization headers, or JWTs were printed or stored.

---

## 2. Smoke-Test Results (`SMK-01` – `SMK-11`)

| Test ID | Status | Account / Mode | Time (UTC) | Steps, Expected & Observed Evidence |
| --- | --- | --- | --- | --- |
| **`SMK-01`** | **PASS** | Unauth + Account A | `2026-12-16T16:24Z–16:38Z` | Unauthenticated `POST /api/metadata/extract` returned **`HTTP 401`** (`UNAUTHORIZED`). Authenticated `Saniket` session persisted across reload; sign-out returned UI to `"Local Vault Active"` Guest state. |
| **`SMK-02`** | **PASS** | Account A | `2026-12-16T16:31Z` | Submitted `https://react.dev` in Quick Capture; `POST /api/metadata/extract` returned **`HTTP 200`** with `"METADATA FOUND (WEB METADATA)"`, title `"React"`, description, and OG image. |
| **`SMK-03`** | **PASS** | Account A | `2026-12-16T16:31Z` | Saved `https://react.dev`; `POST /rest/v1/rpc/create_resource_atomic` returned **`HTTP 200`**; `React` (`REACT.DEV`) persisted after page reload. |
| **`SMK-04`** | **PASS** | Account A | `2026-12-16T16:32Z` | Created `"V1B Smoke Collection"` (`HTTP 201`), assigned `React`, added `V1BSmokeTag` and `v1bsmoketag`; reload confirmed collection (`1 pieces`) and case-insensitive tag deduplication (`V1BSmokeTag`). |
| **`SMK-05`** | **PASS** | Account A | `2026-12-16T16:33Z` | Re-submitted `https://react.dev`; UI showed `"Already in vault: “React” (Animation · To explore)."`; `create_resource_atomic` (`HTTP 200`) kept Library count at `1–1 OF 1`. |
| **`SMK-06`** | **PASS** | Account A | `2026-12-16T16:34Z` | Searched `"react"` (`POST /rest/v1/rpc/search_user_resources` **`HTTP 200`**) → `1–1 OF 1`; tested GitHub tab (`0 OF 0`), Advanced Filters (`1–1 OF 1`), and saved view `"V1B Smoke View"`. |
| **`SMK-07`** | **PASS** | Account A | `2026-12-16T16:35Z` | Switched browser offline, toggled Bookmark on `React` (`Offline Vault` shown, offline requests failed `net::ERR_INTERNET_DISCONNECTED`), restored network; auto-synced (`PATCH /rest/v1/resources` **`HTTP 204`**, `POST /rest/v1/activity_events` **`HTTP 201`**) and persisted after reload. |
| **`SMK-08`** | **PASS** | Account A | `2026-12-16T16:36Z` | Edited personal note on `React` across reload; created `https://example.com` (`Example Domain`, `1–2 OF 2`) and deleted only `Example Domain`, verifying absence after reload (`React` retained for `SMK-09`–`SMK-11`). |
| **`SMK-09`** | **PASS** | Account B | `2026-12-16T18:00Z` | Signed into `Arman Khan`; Home, Library, Advanced Filters, Collections, Activity, and `search_user_resources` for `"react"` (`HTTP 200`) returned `0` Account A rows (`SHOWING 0 OF 0 DISCOVERIES`). |
| **`SMK-10`** | **BLOCKED / DEFERRED** | Account B | `2026-12-16T18:01Z` | Cross-account collection ownership verification (`create_resource_atomic` `p_collection_id` `42501`): no UI path accepts foreign UUIDs, `chrome_devtools/evaluate_script` was denied by tool permissions, and required process-scoped environment variables (`V1B_*`) were unavailable. **No production security failure observed; must be revisited in a later security-verification pass.** |
| **`SMK-11`** | **BLOCKED / DEFERRED** | Account B | `2026-12-16T18:01Z` | Cross-account activity-event deletion verification (`DELETE /rest/v1/activity_events`): no UI path deletes foreign event UUIDs, `chrome_devtools/evaluate_script` was denied by tool permissions, and required process-scoped environment variables (`V1B_*`) were unavailable. **No production security failure observed; must be revisited in a later security-verification pass.** |

---

## 3. Desktop & Mobile Responsive Verification

- **Desktop (`1440×900`):** Clean layout, zero horizontal overflow, zero CSP violations.
- **Mobile (`390×844`):** Clean stacked layout, mobile header & bottom nav (`Home`, `Library`, `+`, `Explore`, `Collections`), zero horizontal overflow, zero CSP violations.
- **Console Note:** Non-blocking `net::ERR_FAILED` observed on external Google Fonts stylesheet (`https://fonts.googleapis.com/css2?...`); benign `beforeinstallpromptevent.preventDefault()` info log.

---

## 4. Disposable Data Cleanup Status

- `Example Domain` (`https://example.com`) created in `SMK-08` was **deleted** in Account A.
- `React` (`https://react.dev`), `"V1B Smoke Collection"`, `"V1B Smoke View"`, and Account A's smoke-test activity events remain in disposable Test Account A (`Saniket`) after `SMK-09`–`SMK-11` evaluation; owner may delete or Clear Vault on disposable Account A if desired.

---

## 5. Overall V1 Readiness Recommendation

- **Recommendation:** **`GO WITH DOCUMENTED CONDITIONS (DEFERRED SMK-10 & SMK-11 BOOKMARK)`**
  - All 9 end-to-end application smoke tests (`SMK-01`–`SMK-09`), `/api/health` (`HTTP 200`), CSP/security headers, and `1440px`/`390px` responsiveness **PASSED** on live production `https://devvault-nine.vercel.app/`.
  - **Deferred Security Verification Bookmark:** `SMK-10` (cross-account collection ownership) and `SMK-11` (cross-account `activity_events` deletion) remain **`BLOCKED / DEFERRED`** (neither represented as `PASS`) because required process-scoped `V1B_*` environment variables were unavailable and `chrome_devtools/evaluate_script` was denied. No production security failure was observed, and both tests must be revisited during a later security-verification pass.
- **Future Code Polish (Non-Blocking Post-V1):** Consider self-hosting fonts via `next/font` to eliminate external `fonts.googleapis.com` `net::ERR_FAILED` console noise on restricted networks.
