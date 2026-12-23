# DevVault admin console: front-end prototype

A clickable design demo. It uses sample data, never talks to a server and is not part of the Next.js build
(`design-reference` is already excluded in `tsconfig.json`).

**To preview:** open `index.html` in a browser. There is nothing to install.

**To build it:** read [HANDOFF.md](./HANDOFF.md).

## Sections

| Section | What it is for |
|---|---|
| Overview | What blocks version 1, what needs attention, key numbers |
| Feedback | Triage beta reports as a list, board or map; assign, reply, mark duplicates |
| Beta testers | Invite, remind, revoke, restore; funnel and retention |
| Announcements | Write, preview and publish in-app messages |
| Users | Find accounts, see counts and sync state, suspend or delete |
| Library insights | What people save, as totals only |
| Link metadata | Provider success, failure reasons, a link tester |
| Release | Version 1 requirements, 11 smoke tests, feature flags |
| Incidents | Open incidents, playbooks, response times |
| System health | Services, events, offline sync, storage, deployments and rollback |
| Backups and keys | Backups, restore drill, which keys are set |
| Admin access | Admins, and proposed Support and Analyst roles |
| Audit log | Every admin action |
| Settings | Access, alerts and limits |
| Page states, Design system | For building only: every state, all colors, type and motion |

Press **Build notes** in the top bar to see, per section, whether the data exists in the repo today or needs new backend work.
The same list is in `SOURCES` at the end of `data.js`.

Motion plays once when a section comes into view. Only traffic diagrams and small "live" markers keep moving. **Pause motion** stops them.
Everything stays still for people who ask their device for reduced motion.

Shortcuts: `Ctrl/⌘ K` or `/` search, `J` and `K` move through reports, `1` to `5` set a report's status, `?` lists them all.

## Files

`data.js` sample rows, named after the Supabase columns. `ui.js` icons, tables and charts. `diagrams.js` diagrams and motion. `views.js` and `ops.js` one function per section.
`app.js` routing and actions. `styles.css` the DevVault colours from `src/app/globals.css`, plus chart and status colours.
