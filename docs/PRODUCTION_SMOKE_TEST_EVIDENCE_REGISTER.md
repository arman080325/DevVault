# DevVault — Production Smoke-Test Evidence Register (`OPS-09`)

**Repository:** `arman080325/DevVault`  
**Production URL:** `https://devvault-nine.vercel.app/`  
**Supabase Project:** `jjzwpydspnhpoxhckeko` (`ap-south-1`)  

---

## 1. Evidence Classification Key

- **PASS (Verified Evidence):** Concrete post-execution output/screenshots archived in the repository.
- **BLOCKED (Historical Report):** Historical report exists in the local Phase 08 worktree (`D:\Projects\DevVault\docs\`, uncommitted and absent from `origin/main`) recording `BLOCKED`.
- **Owner-Confirmed / Evidence Pending:** Owner later stated live smoke checks succeeded, but concrete PASS artifacts (sanitized network payloads / SQL outputs) are not yet archived in the repository.
- **Not Tested / No Archived Evidence:** Test plan defined (`PHASE_08_3_1_PRODUCTION_SMOKE_TEST_PLAN.md` in local Phase 08 worktree), but no committed execution evidence is present in `origin/main`.

---

## 2. Production Smoke-Test Reconciliation Matrix

| Test ID | Purpose | Original Report Result | Later Owner Statement | Evidence Currently in `origin/main` | Remaining Verification Requirement |
| --- | --- | --- | --- | --- | --- |
| **DB Migrations (`20261201000000`, `20261201010000`)** | Harden `create_resource_atomic` & `search_user_resources`, CI tag uniqueness, `activity_events` DELETE RLS | **PASS** (Owner screenshots confirmed in Phase 08.3.1 plan) | Confirmed applied to `jjzwpydspnhpoxhckeko` | Migration SQL committed; screenshots not archived in Git | Archive sanitized SQL verification output if needed for audit |
| **`SMK-01`** | Unauthenticated & test-token rejection on `POST /api/metadata/extract` | No report committed | Not separately archived | **None** (plan only in Phase 08 worktree) | Execute `POST /api/metadata/extract` unauthenticated & with test token; archive `401`/`503` response |
| **`SMK-02`** | Authenticated metadata extraction (`200`, `X-RateLimit-Scope: process-local`) | No report committed | Not separately archived | **None** | Capture sanitized `200` Network response & `X-RateLimit-*` headers |
| **`SMK-03`** | Atomic resource + collection + tag creation (`create_resource_atomic`) | No report committed | Not separately archived | **None** | Archive sanitized `rpc/create_resource_atomic` `200` response + `CAPTURED` activity row |
| **`SMK-04`** | Case-insensitive tag resolution (`SmokeTag` vs `smoketag`) | No report committed | Not separately archived | **None** | Archive RPC response returning canonical tag name |
| **`SMK-05`** | Duplicate-URL idempotency (`is_duplicate: true`, flat `resource`) | **BLOCKED** (`PHASE_08_SMK_05_IDEMPOTENCY_RESULT.md`, uncommitted in Phase 08 worktree; UI duplicate detection seen, RPC path lacked live session) | Owner later stated smoke tests completed | **None** in `origin/main` (historical report says `BLOCKED`) | Supply sanitized `rpc/create_resource_atomic` `200` payload showing `is_duplicate: true` and unchanged row count |
| **`SMK-06`** | Server search (`search_user_resources`) with query/tag/collection filters | No report committed | Not separately archived | **None** | Archive sanitized `200` search response |
| **`SMK-07`** | Offline queue + online reconciliation (`collection_create` -> `create_resource_atomic`) | No report committed | Not separately archived | **None** | Archive offline->online sync trace & reload check |
| **`SMK-08`** | Authenticated Clear Vault (`activity_events` DELETE RLS) on Test Account A | No report committed | Not separately archived | **None** | Archive `200`/`204` DELETE response on disposable Test Account A |
| **`SMK-09`** | Cross-account search & read isolation (`search_user_resources` returns `0` Account A rows for Account B) | **BLOCKED** (`PHASE_08_SMK_09_CROSS_ACCOUNT_SEARCH_ISOLATION_REPORT.md`, uncommitted in Phase 08 worktree) | Owner later stated smoke tests completed | **None** in `origin/main` (historical report says `BLOCKED`) | Supply sanitized Account B `search_user_resources` `[]` evidence |
| **`SMK-10`** | Cross-account `p_id` / `p_collection_id` rejection (`42501`) in `create_resource_atomic` | **BLOCKED** (`PHASE_08_SMK_10_CROSS_ACCOUNT_ISOLATION_REPORT.md`, uncommitted in Phase 08 worktree) | Owner later stated smoke tests completed | **None** in `origin/main` (historical report says `BLOCKED`) | Supply sanitized `42501` error payload & unchanged Account A row check |
| **`SMK-11`** | Cross-account `activity_events` DELETE isolation | **BLOCKED** (`PHASE_08_SMK_11_ACTIVITY_DELETION_ISOLATION_REPORT.md`, uncommitted in Phase 08 worktree) | Owner later stated smoke tests completed | **None** in `origin/main` (historical report says `BLOCKED`) | Supply Account A pre/post event count evidence |

---

## 3. Reconciliation Note

Historical `BLOCKED` reports in `D:\Projects\DevVault\docs\` were **not** overwritten or converted to `PASS`. Until sanitized post-execution evidence is supplied by the owner, `OPS-09` remains **Partially Reconciled / Owner Evidence Required**.
