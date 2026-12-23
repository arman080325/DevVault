# Admin console handoff

Build the console from this file and the prototype next to it (`index.html`). The prototype shows how everything looks,
moves and reads. This file says where it goes in DevVault, what data it needs and in what order to build it.

- **Look and wording:** copy the prototype.
- **Colors, type, spacing, motion:** the *Design system* page in the prototype. Values live in `styles.css`.
- **Loading, empty, error and no-access screens:** the *Page states* page.
- **Do not copy the JavaScript.** It redraws pages from strings and fakes every action. Build React components instead.

SQL and routes marked **new** are proposals. They have not been run. Everything marked **exists** was checked in this repo.

## 1. What is finished and what is not

| | State |
|---|---|
| Screens, light and dark themes, phone layout, states, motion, wording | Finished in the prototype |
| Admin check on the server | Exists: `requireAdmin()` in `src/lib/auth/admin-guard.ts` |
| Tables for roles, testers, reports, screenshots | Exist: `user_roles`, `beta_testers`, `beta_feedback`, `beta_feedback_attachments` |
| `/admin` pages and `/api/admin/*` routes | Not built |
| Audit log, flags, announcements, incidents, sign-offs, settings, stored telemetry | Not built, need new tables |

## 2. Decide these first

1. **Release targets.** 30 testers, 70% with 10 links, 95% of lookups, fewer than 5 lost saves, 1 March. All are placeholders.
2. **Privacy.** The design shows counts only, never titles, links or notes from a vault. Keep this rule on the server, not only on screen.
3. **Backups.** The runbook marks your Supabase backup plan as unconfirmed. Check it before building that panel.
4. **Email.** Invites, reminders and critical alerts need an email service. The repo has none. Adding a `beta_testers` row sends nothing.
5. **Support and Analyst roles.** `user_roles` allows only `admin` today. Leave them out until you need them.

## 3. Where it goes

```
src/app/admin/layout.tsx            server component: requireAdmin(null), then the shell
src/app/admin/page.tsx              Overview
src/app/admin/<section>/page.tsx    one per section
src/app/api/admin/<resource>/route.ts
src/components/admin/               shell, tables, charts, gauges, flow diagram
src/lib/admin/                      queries, validation with zod, audit()
```

- `requireAdmin(null)` works in a server component because the session is in cookies. Map its codes to screens: `401` Signed out, `403` Not an admin, `503` Check failed.
- **Call `requireAdmin()` again inside every route and server action.** The layout does not protect them.
- Read with the `adminSupabase` client it returns. The service role key must stay on the server.
- Send `Cache-Control: no-store` on every admin page and route, and check that `public/sw.js` never stores `/admin`.
- Add `robots: { index: false }` to the admin layout.
- Regenerate `src/lib/supabase/types.ts` after each migration.

### Traps in the current styles

- **Tailwind `text-muted`, `bg-muted` and `bg-accent` give an invalid color.** `tailwind.config.ts` wraps them as `hsl(var(--muted))`, but `globals.css` stores hex. Use `text-[var(--muted)]` and `bg-[var(--accent)]`.
- `--destructive` is used in the Tailwind config but not defined in `globals.css`.
- The app switches theme with a `dark` class and the `devvault-theme` key. The prototype uses `data-theme` and `light-dark()`. Move the values into `:root` and `.dark`.
- New tokens to add: `--rule-strong --accent-ink --on-accent --s1 --s2 --s3 --good --warn --bad --good-bg --warn-bg --bad-bg`. `--sunken` is the app's `--surface-secondary`.
- The prototype's `--muted` (`#685f55`) and `--accent-soft` (`#f1dfd9`) are slightly different from the app's, to keep small text readable. Scope them to the admin shell.

## 4. Sections

Every action below also writes one audit row.

| Section | Reads | Actions | Data today |
|---|---|---|---|
| Overview | Release progress, needs-you list, 4 numbers, links per day, reports in and out | Go to the item, invite | Mostly exists |
| Feedback | `beta_feedback`, attachments through signed URLs | Status, severity, category, notes | Exists |
| | | Assign, reply, mark duplicate | New columns and table |
| Beta testers | `beta_testers` joined to `resources` and `beta_feedback` | Invite, revoke, restore | Exists. Cohort needs a column |
| | | Remind | Needs email |
| Announcements | `announcements` | Draft, publish, end | New, plus a banner in the app |
| Users | `profiles`, `user_roles`, counts per user | Suspend, sign out, delete, add to beta | Exists, see the notes below |
| Library insights | `resources` totals by platform, category, status | None | Exists |
| Link metadata | Stored telemetry | Try a link | New storage. The lookup route exists |
| Release | Requirements, smoke tests, flags | Sign off, set result, change flag, release | New |
| Incidents | `incidents`, `incident_updates` | Open, tick step, update, next phase | New |
| System health | `/api/health`, telemetry, Vercel, Storage | Roll back | Only `/api/health` exists, and it checks configuration, not each service |
| Backups and keys | Supabase and Vercel status | Tick drill step, record key change | New |
| Admin access | `user_roles` | Add, remove | Exists |
| Audit log | `admin_audit_log` | Export | New |
| Settings | `app_settings` | Change limits | New. Limits are fixed in code today |

### Notes that will save you time

- **Report status:** set `triaged_by` and `triaged_at` when a report first leaves New. Set `resolved_at` on Resolved or Won't fix and clear it on reopen. No database trigger does this.
- **Editing conflicts:** send the `updated_at` you loaded. If the row has changed, answer `409` and show *Someone else changed it*.
- **Report numbers:** the table has only UUIDs. `FB-24` needs a sequence column.
- **Screenshots:** the bucket is private. Create short signed URLs on the server.
- **Restore a tester:** go back to `active` if `user_id` is set, else `invited`, and clear `revoked_at`.
- **Suspend:** use the Supabase Auth admin API (`updateUserById` with `ban_duration`). An access token that is already out works until it expires.
- **Sign out everywhere:** the Supabase admin sign-out call takes the person's token, not their ID. You need a guarded database function that removes their sessions.
- **Delete an account:** deleting the auth user removes their rows. Files in `avatars` and `feedback-attachments` stay, so delete those first.
- **Last admin:** refuse to remove the last admin, and refuse to let people remove themselves.
- **Sync state and lost saves:** these live in each person's browser. The server sees them only if telemetry is stored.
- **Seen by:** an announcement count needs one row per person who saw it.
- **Roll back:** needs a Vercel token with deploy rights. A link to the Vercel page is a safe first version. It never undoes a migration.
- **Keys:** return only `set`, `missing`, `off` or `default`. Never a value, a length or the last characters.
- **Export:** text that starts with `=`, `+`, `-` or `@` gets a leading `'`, so a spreadsheet does not run it. See `csv()` in `ops.js`.
- **Rate limits:** `metadataRateLimiter` counts per server instance, so a changed limit is not exact across instances.

## 5. Proposed tables

Turn on row level security, revoke all from `anon` and `authenticated`, and grant to `service_role`, as in `20261217010000_create_beta_testers.sql`.

```sql
create table public.admin_audit_log (
  id bigint generated always as identity primary key,
  actor_id uuid references auth.users(id) on delete set null,
  actor_name text not null,
  area text not null,
  action text not null,
  target_id text,
  before jsonb, after jsonb,
  created_at timestamptz not null default now()
);
revoke update, delete, truncate on public.admin_audit_log from service_role;

alter table public.beta_testers add column cohort text;
alter table public.beta_feedback
  add column number bigint generated always as identity unique,
  add column assignee_id uuid references auth.users(id) on delete set null,
  add column duplicate_of uuid references public.beta_feedback(id) on delete set null;

create table public.beta_feedback_replies (
  id uuid primary key default gen_random_uuid(),
  feedback_id uuid not null references public.beta_feedback(id) on delete cascade,
  author_id uuid references auth.users(id) on delete set null,
  body text not null check (length(trim(body)) between 1 and 1000),
  created_at timestamptz not null default now()
);

create table public.feature_flags (
  id text primary key,
  enabled boolean not null default false,
  percent int not null default 0 check (percent between 0 and 100),
  audience text not null default 'admins' check (audience in ('admins', 'beta', 'everyone')),
  updated_at timestamptz not null default now()
);

create table public.announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(title) <= 60),
  body text not null check (length(body) <= 200),
  kind text not null check (kind in ('update', 'issue')),
  audience text not null check (audience in ('beta', 'everyone')),
  state text not null default 'draft' check (state in ('draft', 'live', 'ended')),
  published_at timestamptz, ended_at timestamptz
);

create table public.incidents (
  id bigint generated always as identity primary key,
  title text not null, impact text not null,
  severity int not null check (severity between 1 and 3),
  playbook text not null,
  phase text not null default 'detected' check (phase in ('detected', 'contained', 'fixed', 'reviewed')),
  steps_done int[] not null default '{}',
  lead_id uuid references auth.users(id) on delete set null,
  started_at timestamptz not null default now(),
  first_response_at timestamptz, closed_at timestamptz
);
create table public.incident_updates (
  id bigint generated always as identity primary key,
  incident_id bigint not null references public.incidents(id) on delete cascade,
  author_id uuid references auth.users(id) on delete set null,
  body text not null, created_at timestamptz not null default now()
);

create table public.release_checks (
  id text primary key,            -- 'smoke', 'restore', 'SMK-01' ...
  state text not null default 'todo' check (state in ('todo', 'pass', 'fail')),
  checked_by uuid references auth.users(id) on delete set null,
  checked_at timestamptz
);
create table public.app_settings (key text primary key, value jsonb not null, updated_at timestamptz not null default now());

create table public.telemetry_events (
  id bigint generated always as identity primary key,
  event text not null, level text not null, route text, error_code text,
  provider text, duration_ms int, created_at timestamptz not null default now()
);
create index on public.telemetry_events (event, created_at desc);
```

Store telemetry through a sink in `src/lib/observability/telemetry.ts`, after its redaction step. Delete old rows on a schedule.

## 6. Rules the server must enforce

The prototype shows these. A button that is switched off is not protection.

- Version 1 can be released only when all 8 requirements are met.
- The smoke test sign-off needs all 11 tests passed. Any other result removes the sign-off.
- The restore drill sign-off needs all 5 steps. Reopening a step removes the sign-off.
- Deleting an account and rolling back need the exact email or version typed in.
- An incident moves one phase at a time: detected, contained, fixed, reviewed.
- Validate every body with zod and refuse unknown fields, as the feedback route does.

## 7. Building the visuals

| Piece | How |
|---|---|
| Dialogs, drawer, menus, tooltips | The Radix components already in `package.json` |
| Section entry, moving cards, sliding menu highlight | `motion/react`: `whileInView` with `once`, `layout`, `layoutId` |
| Reduced motion | `useReducedMotion()`, already used in the app |
| Theme spread | `src/lib/theme-transition.ts`, already in the app |
| Charts, flow diagrams, gauges, ring | Plain SVG as in `ui.js` and `diagrams.js`. No chart library needed |
| Loading | `src/components/ui/skeleton.tsx` |

Motion rules:

- Each section enters once. Filtering, sorting and saving never replay it.
- Only the traffic dots, the current incident phase, the "today" marker and loading bars repeat.
- The user can always click before an animation ends.
- All times are on the Design system page. Adding more would slow down daily work.

Accessibility rules:

- Every status has an icon and a word, never color alone.
- Every chart has a tooltip and the same data as a table or list nearby.
- Text contrast is at least 4.5 to 1 in both themes. Touch targets are at least 44px on phones.
- Board cards can also be moved with the Status menu, so dragging is never required.

## 8. Build order

1. **Foundation:** `/admin` layout with the guard, shell, both themes, page states, audit table, `audit()`.
2. **Beta tools:** Feedback and Beta testers. Their tables exist and you need them now.
3. **People:** Users and Admin access.
4. **Numbers:** Overview and Library insights, with counts done in SQL, not in the browser.
5. **Release:** requirements, smoke tests, flags, settings.
6. **Operations:** stored telemetry, then Link metadata, System health, Incidents, Backups and keys.
7. **Announcements:** the admin page and the banner in the app.

A section is done when:

- [ ] It matches the prototype in light and dark, at 1440, 720 and 390 pixels.
- [ ] Loading, empty, error, offline and no-access states work.
- [ ] A signed-out person gets `401` and a normal user gets `403` from its routes.
- [ ] Every change writes an audit row, and undo works where the prototype offers it.
- [ ] It works by keyboard alone and with reduced motion on.
- [ ] No vault title, link or note appears in a response.
- [ ] `npm run type-check`, `npm run lint` and `npm run build` pass.

## 9. Only in the prototype

Leave these out of the real console: the *For building* menu group, **Build notes**, the "Sample data" label, simulated
events, and all names, numbers and dates in `data.js`.
