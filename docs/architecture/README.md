# DevVault architecture diagrams

Open `index.html` in a browser to see all seven diagrams on one page. Each diagram plays by itself when you reach it, one operation after another. Choose an operation to jump to it, and click a diagram to pause or continue. The sun and moon button changes the colours, and `index.html?mode=light` always opens in light. Links, names and values in the small app screen and the data panel are examples. The field names are the real ones.

The numbered files are still versions of the same diagrams, for printing and slides. Each has a light and a dark file.

| File | Question it answers |
| --- | --- |
| `01-system-architecture.html` | What are the parts and how do they connect? |
| `02-save-a-link.html` | What happens when someone saves a link? |
| `03-offline-sync.html` | How does an offline change reach the cloud? |
| `04-vault-data-model.html` | What is stored in a vault? |
| `05-beta-and-admin-data.html` | What do the beta programme and admin console store? |
| `06-access-boundaries.html` | Who can reach what, and what checks them? |
| `07-beta-to-product.html` | What changes between today and the product? |

Drawn from `main` at `16b45cf`. The admin console comes from `feat/admin-console-integration` at `852d1ca`, which is not merged. Anything dashed is optional, not merged, not reachable from a screen, or a reply in the sequence diagram.

## Not drawn

- `/api/health` and `/api/beta/status`: small status checks. Health only reports whether settings are present.
- `/dev-verify-rls`: a development page.
- `prisma/schema.prisma`: not used at run time. The SQL migrations are the real schema.
- `src/components`, `src/hooks`, `src/config`, `src/data`, `src/types`: parts of the app shell.
- `scripts`, `docs`: checks and documents, not part of the running system. `scripts` runs in CI.
- Browser extension and stored telemetry: mentioned in the roadmap or reports, with no design yet.

## Not confirmed from the code

- That Vercel deploys `main`. The deployment runbook says so and asks the owner to confirm it.
- That the backup bucket and keys exist. This comes from the WS5-I report, not from a live check.
- Whether Sentry is switched on in production. The code only sends when a DSN is set.

## Evidence

Line numbers are for the commits above.

### System architecture

| What the diagram says | Where it comes from |
| --- | --- |
| App registers the service worker | `src/app/layout.tsx:83` |
| Service worker loads pages from the network first | `public/sw.js:163` |
| App calls the services | `src/app/page.tsx:882` |
| Services write the local cache | `src/services/resource-service.ts:258` |
| Services add to the offline queue | `src/services/resource-service.ts:1036` |
| Sync engine leases queue items | `src/services/offline-sync-service.ts:408` |
| Quick Capture sends a pasted link | `src/components/modals/quick-capture-modal.tsx:265` |
| Beta feedback is posted to the server | `src/lib/beta/feedback-client.ts:304` |
| Avatars go straight to storage | `src/services/avatar-service.ts:211` |
| Main data path: search function | `src/services/resource-service.ts:502` |
| Main data path: atomic create | `src/services/resource-service.ts:887` |
| Sign-in | `src/services/auth-service.ts:117` |
| Sync engine replays to Postgres | `src/services/offline-sync-service.ts:430` |
| New account creates a profile | `supabase/migrations/20261118000000_devvault_schema_and_rls.sql:47` |
| Metadata API calls the engine | `src/app/api/metadata/extract/route.ts:184` |
| Providers go through safe fetch | `src/lib/metadata/providers/website.provider.ts:31` |
| Engine sends telemetry | `src/lib/metadata/extractor.ts:288` |
| Telemetry reaches Sentry only with a DSN | `src/instrumentation-client.ts:20` |
| Feedback API writes Postgres | `src/lib/beta/feedback-service.ts:303` |
| Feedback API writes private files | `src/lib/beta/feedback-service.ts:556` |
| Vercel deploys main (owner to confirm) | `docs/DEPLOYMENT_AND_ROLLBACK_RUNBOOK.md:38` |
| Admin console checks the role | `src/app/admin/layout.tsx:20` (admin branch) |
| Admin console reads through the service role | `src/lib/admin/queries.ts:120` (admin branch) |

### Saving a link

| What the diagram says | Where it comes from |
| --- | --- |
| Steps 2 and 3: session check | `src/lib/metadata/auth-config.ts:123` |
| Limit of 30 a minute | `src/lib/metadata/rate-limiter.ts:27` |
| One-hour cache | `src/lib/metadata/metadata-cache.ts:16` |
| Step 7: duplicate check | `src/app/page.tsx:873` |
| Step 8: one transaction | `supabase/migrations/20261201010000_enforce_tag_ci_uniqueness_and_activity_delete.sql:83` |
| Steps 10 and 11: queued when not confirmed | `src/services/resource-service.ts:1019` |

### Offline sync

| What the diagram says | Where it comes from |
| --- | --- |
| Lease taken | `src/lib/offline/offline-queue-db.ts:774` |
| Lease lasts 45 seconds | `src/services/offline-sync-service.ts:408` |
| Released when sign-in expires | `src/services/offline-sync-service.ts:487` |
| Released when the lease runs out | `src/lib/offline/offline-queue-db.ts:1041` |
| Confirmed and deleted | `src/services/offline-sync-service.ts:446` |
| Temporary error or final failure | `src/services/offline-sync-service.ts:498` |
| Five attempts at most | `src/services/offline-sync-service.ts:82` |
| Parent failed | `src/services/offline-sync-service.ts:381` |
| Manual retry exists, no screen calls it | `src/services/offline-sync-service.ts:246` |
| Sync runs when the app comes online | `src/app/page.tsx:514` |

### Vault data model

| What the diagram says | Where it comes from |
| --- | --- |
| profiles | `supabase/migrations/20261118000000_devvault_schema_and_rls.sql:17` |
| resources | `supabase/migrations/20261118000000_devvault_schema_and_rls.sql:57` |
| One link per user | `supabase/migrations/20261118000000_devvault_schema_and_rls.sql:78` |
| collections | `supabase/migrations/20261118000000_devvault_schema_and_rls.sql:95` |
| collection_resources | `supabase/migrations/20261118000000_devvault_schema_and_rls.sql:114` |
| tags | `supabase/migrations/20261118000000_devvault_schema_and_rls.sql:126` |
| resource_tags | `supabase/migrations/20261118000000_devvault_schema_and_rls.sql:137` |
| activity_events | `supabase/migrations/20261118000000_devvault_schema_and_rls.sql:146` |
| Activity survives a deleted resource | `supabase/migrations/20261118000000_devvault_schema_and_rls.sql:149` |
| saved_searches | `supabase/migrations/009_saved_searches.sql:9` |

### Beta and admin data

| What the diagram says | Where it comes from |
| --- | --- |
| user_roles | `supabase/migrations/20261217000000_create_user_roles.sql:22` |
| beta_testers | `supabase/migrations/20261217010000_create_beta_testers.sql:27` |
| beta_feedback | `supabase/migrations/20261217020000_create_beta_feedback_schema.sql:32` |
| beta_feedback_attachments | `supabase/migrations/20261217020000_create_beta_feedback_schema.sql:92` |
| beta_feedback_replies | `supabase/migrations/20261223000000_create_admin_console_foundation.sql:69` (admin branch) |
| admin_audit_log | `supabase/migrations/20261223000000_create_admin_console_foundation.sql:25` (admin branch) |
| Audit log is add only | `supabase/migrations/20261223000000_create_admin_console_foundation.sql:50` (admin branch) |

### Access boundaries

| What the diagram says | Where it comes from |
| --- | --- |
| Row level security on vault rows | `supabase/migrations/20261118000000_devvault_schema_and_rls.sql:184` |
| Private addresses blocked when connecting | `src/lib/metadata/safe-fetch.ts:311` |
| Testers and admins only | `src/lib/beta/feedback-service.ts:163` |
| Service-role client is server only | `src/lib/supabase/admin.ts:46` |
| requireAdmin reads user_roles | `src/lib/auth/admin-guard.ts:144` (admin branch) |
| Slot for a shared rate-limit store | `src/lib/metadata/rate-limiter.ts:140` |

### Today to product

| What the diagram says | Where it comes from |
| --- | --- |
| Email provider missing | `docs/PHASE_04_7_ADMIN_CONSOLE_RELEASE_CANDIDATE_REPORT.md:78` (admin branch) |
| Admin migrations not applied | `docs/PHASE_04_7_ADMIN_CONSOLE_RELEASE_CANDIDATE_REPORT.md:77` (admin branch) |
| Backup design | `docs/PHASE_10_WS5H_ENCRYPTED_BACKUP_ARCHITECTURE_REPORT.md:20` (WS5-H branch) |
| Backup bucket ready | `docs/PHASE_10_WS5I_OFFSITE_PROVISIONING_REPORT.md:16` (WS5-I branch) |

## Credits

Made with the method and checks of [diagram-design](https://github.com/cathrynlavery/diagram-design) (MIT), using DevVault's own colours and fonts. The numbered files pass its checks. Product logos come from [Simple Icons](https://simpleicons.org) (CC0) and belong to their owners. Other icons come from [Lucide](https://lucide.dev) (ISC). The colour switch is a plain JavaScript port of Magic UI's [Animated Theme Toggler](https://magicui.design/docs/components/animated-theme-toggler) (MIT). The player in `index.html` is our own, because the plugin's player allows one sequence per page.
