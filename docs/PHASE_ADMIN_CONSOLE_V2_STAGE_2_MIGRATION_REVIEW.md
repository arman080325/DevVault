# DevVault Admin Console V2 — Stage 2 SQL Migration Review

**Migration File:** `supabase/migrations/20261227000000_create_admin_history_rpc.sql`
**Status:** Verified and applied on **local PostgreSQL (`127.0.0.1:54322`)**; **pending owner approval for production Supabase (`jjzwpydspnhpoxhckeko`)**

---

## 1. Purpose & Function Signature

```sql
public.admin_history(p_days integer) RETURNS jsonb
```

Provides a bounded, UTC-normalized daily aggregate history payload for the Admin Console V2 **Overview Replay** (`src/components/admin/overview-replay.tsx`) without hitting PostgREST's 1,000-row response limit or exposing any private resource content.

## 2. Parameter Validation & SQL Injection Safety

- Rejects `NULL`, `< 1`, or `> 90` with PostgreSQL `ERRCODE = '22023'` (`invalid_parameter_value`).
- Uses strongly typed `integer` parameter (`p_days`) in `generate_series` and date arithmetic — zero dynamic SQL or string concatenation.

## 3. Source Tables & Actual Columns

Verified against the local DevVault schema (`public.*`):

- `public.resources`: `created_at` (`timestamptz`), `user_id` (`uuid`), `platform` (`text`), `category` (`text`), `status` (`text`). Never selects `title`, `original_url`, `normalized_url`, `description`, `personal_notes`, `author_name`, or `source_domain`.
- `public.profiles`: `created_at` (`timestamptz`).
- `public.beta_feedback`: `created_at` (`timestamptz`), `resolved_at` (`timestamptz`).
- `public.announcements`: `title` (`text`), `state` (`text`), `published_at` (`timestamptz`) — filtered strictly to `state = 'live'`.
- `public.incidents`: `title` (`text`), `severity` (`integer`), `started_at` (`timestamptz`).

Supporting index added:

- `idx_resources_created_at_global ON public.resources (created_at DESC)` — enables bounded time-window scans for `WHERE created_at >= v_start_ts` across all users (existing `idx_resources_created_at` is scoped by `(user_id, created_at DESC)`).

## 4. Security Model & RLS Implications

- **`SECURITY INVOKER` + `SET search_path = ''`:** Prevents search-path hijacking; all references are schema-qualified (`public.*`, `pg_catalog.*`).
- **Grants:** `REVOKE ALL` from `PUBLIC`, `anon`, and `authenticated`; `GRANT EXECUTE ... TO service_role` only.
- **Server-side enforcement:** Only called from `getAdminOverview()` (`src/lib/admin/queries.ts`) using `auth.adminSupabase` (`service_role`) after `requireAdmin()` succeeds. Direct browser/PostgREST calls with `anon` or `authenticated` JWTs are denied at the database layer.

## 5. Deterministic JSONB Output Structure

```json
{
  "rangeDays": 30,
  "startDate": "2026-11-28",
  "endDate": "2026-12-27",
  "days": [
    {
      "date": "2026-11-28",
      "links": 4,
      "activeSavers": 2,
      "joined": 1,
      "reports": 0,
      "openReports": 1,
      "slices": [
        { "platform": "GITHUB", "category": "Frontend", "status": "To explore", "count": 3 }
      ]
    }
  ],
  "platforms": [{ "label": "GITHUB", "count": 12 }],
  "categories": [{ "label": "Frontend", "count": 10 }],
  "events": [
    { "date": "2026-12-26", "kind": "incident", "title": "SEV-3: ...", "href": "/admin/operations", "weight": 3 }
  ]
}
```

## 6. Query Complexity & Bounds

- `days` array is strictly bounded to `p_days <= 90` elements.
- `platforms` and `categories` are each bounded by `LIMIT 24`.
- `events` is bounded by `LIMIT 60`.
- Total payload size is a single compact JSONB document regardless of total `public.resources` row count.

## 7. Post-Approval Validation Steps

After Arman approves and applies `20261227000000_create_admin_history_rpc.sql`:
1. Verify grants: `anon` and `authenticated` receive permission denied on `SELECT public.admin_history(30);`.
2. Verify range rejection: `admin_history(0)` and `admin_history(91)` raise `22023`.
3. Verify `service_role` execution returns `rangeDays`, `days` of length `p_days`, intentional `events[].title` (for live announcements/incidents), and zero private resource fields (`resources.title`, `original_url`, `description`, `personal_notes`). *(Note: `openReportsCoverageStart` and `openReportsPartial` are added by the later remediation migration `20261229000000_create_admin_remediation_rpcs.sql` and should be verified after that migration is applied, not after Stage 2 alone.)*
4. Reload `/admin` and confirm Overview Replay transitions from `migration_pending` to live interactive playback.
