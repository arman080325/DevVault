# DevVault Phase 10 — WS5-F: Synthetic Storage Recovery Verification Report

**Date:** 2026-12-10  
**Workstream:** Phase 10 — WS5-F (Synthetic Storage Recovery Verification)  
**Target Project:** `DevVault-Recovery-Drill` (`zsjrkwcdyxtbnbbkeleo`)  
**Organization:** `Arman's Dev Extra` (`faanwfjyoatpabufjfwd`)  
**Region / Plan:** `ap-south-1` (Mumbai) / Free tier (`PostgreSQL 17.12.0.002`, `ACTIVE_HEALTHY`)  
**Target Bucket:** `avatars`  
**Production Exclusion:** Production project `jjzwpydspnhpoxhckeko` was **never accessed or modified**. No paid upgrades were enabled.  
**Baseline Commit:** `d0a98a1ba1e641eddc450b0381053c5e961804e0` (`origin/main`)  
**Documentation Branch:** `docs/phase-10-ws5f-synthetic-storage-recovery`

---

## 1. Executive Summary

WS5-F verified the reconstructed Supabase Storage bucket configuration and RLS policies on **`DevVault-Recovery-Drill` (`zsjrkwcdyxtbnbbkeleo`)**, while classifying live authenticated upload, retrieval, cross-user ownership isolation, and deletion tests as **BLOCKED** due to the absence of genuine owner-established synthetic user sessions.

- **Preflight & Schema Alignment:** **PASSED** — `zsjrkwcdyxtbnbbkeleo` identity, all 11 WS5-C migrations, 2 retained synthetic Auth users/profiles, and the WS5-E synthetic application dataset are intact. Initial `storage.objects` count is `0`.
- **Bucket Configuration (`avatars`):** **PASSED** — `public = true`, `file_size_limit = 5242880` (5 MB), `allowed_mime_types = ["image/jpeg", "image/png", "image/webp"]`.
- **Storage RLS Policies (`storage.objects`):** **PASSED (Read-Only Policy Inspection)** — `rls_enabled = true`, with all four expected policies (`SELECT` for `{public}`, and `INSERT`/`UPDATE`/`DELETE` for `{authenticated}` scoped to `(storage.foldername(name))[1] = (auth.uid())::text`).
- **Live Authenticated Upload / Retrieval / Isolation / Deletion Tests:** **BLOCKED** — The two synthetic Auth users have Dashboard-set passwords not available to the agent. Per strict safety rules, passwords were not guessed/retrieved, `auth.uid()` was not spoofed, `storage.objects` was not directly inserted into, and service-role credentials were not used.

---

## 2. Preflight Verification

1. **Exact Target Identity:** Confirmed via Supabase MCP `get_project`:
   - `id`: `zsjrkwcdyxtbnbbkeleo`
   - `name`: `DevVault-Recovery-Drill`
   - `organization_id`: `faanwfjyoatpabufjfwd`
   - `region`: `ap-south-1`
   - `status`: `ACTIVE_HEALTHY`
   - `database.version`: `17.12.0.002`
2. **Migration State:** Confirmed via `list_migrations` that all 11 WS5-C migrations remain applied (including `20261122000000_create_avatars_storage_and_profile_field`).
3. **Retained Synthetic Auth Users & Profiles:**
   - User A: `486b5f63-c242-497b-b980-ae2c6338d5c1` (`email_confirmed = true`, `role_title = "Personal vault"`)
   - User B: `ad19e9bd-b084-4993-b5b3-f302ceccd782` (`email_confirmed = true`, `role_title = "Personal vault"`)
4. **WS5-E Synthetic Dataset Intact:** `profiles: 2`, `collections: 2`, `resources: 4`, `tags: 4`, `resource_tags: 4`, `collection_resources: 2`, `saved_searches: 2`, `activity_events: 2`.
5. **Initial Storage Object Count:** `storage_objects_total: 0`, `avatars_objects_count: 0`.

---

## 3. Bucket Configuration & Storage Object Policies

### 3.1 `avatars` Bucket Configuration (`storage.buckets`)

| Field | Observed Value | Expected | Status |
| --- | --- | --- | --- |
| `id` / `name` | `avatars` | `avatars` | Match |
| `public` | `true` | `true` | Match |
| `file_size_limit` | `5242880` (5 MB) | 5 MB | Match |
| `allowed_mime_types` | `["image/jpeg", "image/png", "image/webp"]` | JPEG, PNG, WebP | Match |

### 3.2 `storage.objects` RLS & Policies (`pg_policies`)

`storage.objects` has `relrowsecurity = true` (`rls_forced = false`). Four permissive policies are active:

| Policy Name | Command | Roles | `USING` Expression | `WITH CHECK` Expression |
| --- | --- | --- | --- | --- |
| `Public avatars can be viewed by anyone` | `SELECT` | `{public}` | `(bucket_id = 'avatars'::text)` | `null` |
| `Users can upload their own avatars` | `INSERT` | `{authenticated}` | `null` | `((bucket_id = 'avatars'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text))` |
| `Users can update their own avatars` | `UPDATE` | `{authenticated}` | `((bucket_id = 'avatars'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text))` | `((bucket_id = 'avatars'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text))` |
| `Users can delete their own avatars` | `DELETE` | `{authenticated}` | `((bucket_id = 'avatars'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text))` | `null` |

### 3.3 Public Retrieval vs. Authenticated Ownership Enforcement

- **Public Retrieval:** Configured via `avatars.public = true` and the `SELECT` policy for `{public}` (`bucket_id = 'avatars'::text`), allowing unauthenticated HTTP GETs to public avatar URLs once objects exist.
- **Authenticated Ownership Enforcement:** Configured via `INSERT`, `UPDATE`, and `DELETE` policies for `{authenticated}`, requiring the first path segment `(storage.foldername(name))[1]` to equal `(auth.uid())::text`. Inspecting policy definitions confirms intended isolation in schema, but **does not** substitute for live HTTP testing with independent authenticated user sessions.

---

## 4. Synthetic Upload, Retrieval, Ownership & Deletion Tests (BLOCKED)

| Test Case | Status | Reason / Blocker |
| --- | --- | --- |
| User A uploads `<user-a-id>/ws5f-user-a-avatar.png` | **BLOCKED** | No genuine User A authenticated session available (Dashboard-set password not held by agent; no spoofing or service-role bypass permitted). |
| User B uploads `<user-b-id>/ws5f-user-b-avatar.png` | **BLOCKED** | No genuine User B authenticated session available. |
| Object metadata, path & public HTTP retrieval check | **BLOCKED** | Dependent on synthetic object uploads above (`avatars_objects_count = 0`). |
| Cross-user overwrite/delete isolation (User A vs User B) | **BLOCKED** | Requires two independent genuine authenticated sessions. |
| Owner-initiated delete & post-delete absence check | **BLOCKED** | Dependent on synthetic object uploads above. |

**Prerequisite to unblock:** Owner establishes two genuine independent sessions for synthetic User A (`486b5f63-c242-497b-b980-ae2c6338d5c1`) and User B (`ad19e9bd-b084-4993-b5b3-f302ceccd782`) using owner-controlled credentials (without sharing passwords or JWTs in chat).

---

## 5. Storage Recovery, Export & Restore Analysis

1. **Database Exports Do Not Include Storage Binaries:** Logical PostgreSQL dumps (`supabase db dump` or SQL exports of `public.*` / `storage.objects`) do **not** contain image binaries. They only capture relational rows and metadata.
2. **Exportable Metadata:**
   - `storage.buckets` configuration (`id`, `public`, `file_size_limit`, `allowed_mime_types`) — reconstructed via migration `20261122000000_create_avatars_storage_and_profile_field.sql`.
   - `storage.objects` metadata (`bucket_id`, `name` path, `owner`, `metadata` JSON including `mimetype` and `size`).
   - `public.profiles.avatar_path` / `avatar_url` references.
3. **Separate Binary Preservation & Reconstruction:**
   - Binary files must be exported separately via the Supabase Storage API (`download` per object path) while preserving exact `<user-id>/<filename>` paths and `Content-Type` MIME types (`image/jpeg`, `image/png`, `image/webp`).
   - During recovery, restore `auth.users` and `public.profiles` IDs first, apply Storage bucket/policy migrations, and then re-upload binaries to `<user-id>/<filename>` with matching `contentType` so `storage.objects` metadata and public/authenticated URLs resolve cleanly.
4. **Supabase Free-Tier Limitations:**
   - Free tier does not provide automated Storage object snapshots or Point-in-Time Recovery (PITR) for Storage binaries; object backups must be managed externally, and Free-tier Storage quota/egress limits apply.

---

## 6. Cleanup, Retention & Isolation Confirmation

- **Cleanup:** No synthetic Storage objects were created during this run; `storage.objects` (`avatars`) remains at `0` rows.
- **Retention:** Both synthetic Auth users (`486b5f63-c242-497b-b980-ae2c6338d5c1`, `ad19e9bd-b084-4993-b5b3-f302ceccd782`), the WS5-E synthetic application dataset, the `avatars` bucket and its four policies, and `DevVault-Recovery-Drill` (`zsjrkwcdyxtbnbbkeleo`) are preserved.
- **Production Isolation:** Production project `jjzwpydspnhpoxhckeko` was never accessed or modified, and no paid upgrades were enabled.
