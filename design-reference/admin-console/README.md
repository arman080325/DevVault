# DevVault admin console: front-end prototype

A clickable design demo. It uses sample data, never talks to a server and is not part of the Next.js build
(`design-reference` is already excluded in `tsconfig.json`).

**To preview:** open `index.html` in a browser. There is nothing to install.

## Sections

| Section | What it is for |
|---|---|
| Overview | What blocks version 1, what needs attention, key numbers |
| Feedback | Triage beta reports as a list or a board |
| Beta testers | Invite, remind, revoke, restore; funnel and retention |
| Announcements | Write, preview and publish in-app messages |
| Users | Find accounts, see counts and sync state, suspend or delete |
| Library insights | What people save, as totals only |
| Link metadata | Provider success, failure reasons, a link tester |
| Release | Version 1 requirements, sign-offs, feature flags |
| System health | Services, events, offline sync, storage, deployments |
| Admin access | Admins, and proposed Support and Analyst roles |
| Audit log | Every admin action |
| Settings | Access, alerts and limits |

Press **Build notes** in the top bar to see, per section, whether the data exists in the repo today or needs new backend work.
The same list is in `SOURCES` at the end of `data.js`.

Motion plays once when a section comes into view. Only traffic diagrams keep moving, and they have a Pause button.
Everything stays still for people who ask their device for reduced motion.

Shortcuts: `Ctrl/⌘ K` or `/` search, `J` and `K` move through reports, `1` to `5` set a report's status.

## Files

`data.js` sample rows, named after the Supabase columns. `ui.js` icons, tables and charts. `diagrams.js` diagrams and motion. `views.js` one function per section.
`app.js` routing and actions. `styles.css` the DevVault colours from `src/app/globals.css`, plus chart and status colours.

## Decisions to make before building it

- **Privacy:** admins see counts and status, never titles, links or notes from someone's vault.
- **Report numbers:** `beta_feedback` has only UUIDs. The `FB-24` style needs a sequence column.
- **Cohorts:** they live in `beta_testers.notes` today and need their own column.
- **Every action needs a server route** guarded by `requireAdmin()`, and should write to a new audit table.
- **Release requirements** (30 testers, 95% of lookups and so on) are suggested targets. Set your own.
