/* Sample data for the admin console prototype. Every person and number here is made up.
   Field names follow supabase/migrations so the views can be wired to real rows later.
   Totals are always derived from these rows, never typed in, so the views agree. */

const NOW = new Date(2027, 1, 2, 10, 24);
const DAY = 864e5;
const BETA_START = new Date(2027, 0, 4);

let seed = 20270202;
const rnd = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const weighted = (pairs) => {
  let r = rnd() * pairs.reduce((a, p) => a + p[1], 0);
  for (const [v, w] of pairs) if ((r -= w) <= 0) return v;
  return pairs[0][0];
};
const daysAgo = (n, h = 9, m = 0) => {
  const d = new Date(NOW);
  d.setDate(d.getDate() - n);
  d.setHours(h, m, 0, 0);
  return d > NOW ? new Date(+NOW - 6e5) : d;
};

const PLATFORMS = [["GitHub", 30], ["Website", 27], ["YouTube", 21], ["Docs", 9], ["Instagram", 7], ["Tool", 4], ["Design", 2]];
const CATEGORIES = [["Frontend", 29], ["Backend", 18], ["Tools", 14], ["UI/UX & Design", 11], ["Databases", 9], ["DevOps & Cloud", 8], ["Cybersecurity", 6], ["Animation", 3], ["Other", 2]];
const STATUSES = [["To explore", 58], ["Exploring", 19], ["Completed", 23]];

const FIRST = "Meera,Jonas,Aiko,Tomas,Leila,Kwame,Ines,Rohan,Sofia,Daniel,Anya,Mateo,Nadia,Oscar,Farah,Luca,Hana,Emeka,Clara,Vikram,Elif,Noah,Zuri,Pavel,Marta,Arjun,Lina,Samir,Greta,Diego,Yuna".split(",");
const LAST = "Kapoor,Lindqvist,Tanaka,Novak,Haddad,Mensah,Duarte,Iyer,Marino,Osei,Petrova,Rojas,Rahman,Berg,Siddiqui,Conti,Mori,Okafor,Weiss,Menon,Aydin,Fischer,Banda,Sokolov,Kowalska,Sethi,Haas".split(",");

const users = [], resources = [];
for (let i = 0; i < 186; i++) {
  const name = FIRST[i % 31] + " " + LAST[(i * 5 + Math.floor(i / 31)) % 27];
  const tester = i >= 2 && i < 40;
  const joinedAgo = i < 2 ? 76 : tester ? 28 - Math.floor((i - 2) / 13) * 9 - Math.floor(rnd() * 4) : 1 + Math.floor(rnd() * 72);
  const engaged = i < 2 || (tester ? rnd() < 0.86 : rnd() < 0.42);
  const lastAgo = i < 2 ? 0 : engaged ? Math.floor(rnd() * rnd() * 5) : Math.min(joinedAgo, 4 + Math.floor(rnd() * 40));
  const n = engaged ? 12 + Math.floor(rnd() * rnd() * 90) : !tester && i % 6 === 0 ? 14 + (i % 47) : Math.floor(rnd() * 9);
  const u = {
    id: "u" + i,
    name: i === 0 ? "Alex Lin" : i === 1 ? "Priya Nair" : name,
    joined: daysAgo(joinedAgo, 8 + (i % 11), (i * 7) % 60),
    last: daysAgo(lastAgo, 7 + (i % 3), (i * 13) % 60),
    provider: weighted([["Google", 5], ["GitHub", 4], ["Email", 3]]),
    sync: weighted([["Synced", 90], ["Local only", 6], ["Sync error", 4]]),
    pwa: rnd() < 0.24, offline: rnd() < 0.19, views: rnd() < 0.22 ? 1 + Math.floor(rnd() * 5) : 0,
    collections: engaged ? Math.floor(rnd() * 8) : Math.floor(rnd() * 2),
    tags: engaged ? Math.floor(rnd() * 24) : Math.floor(rnd() * 4),
    role: i < 2 ? "Admin" : "Member", state: "Active", count: 0
  };
  u.email = u.name.toLowerCase().replace(" ", ".") + (i > 1 && users.some((x) => x.name === u.name) ? i : "") + "@example.com";
  const span = joinedAgo - lastAgo;
  for (let k = 0; k < n; k++) {
    const ago = k === 0 ? lastAgo : lastAgo + Math.floor(rnd() * (span + 1));
    resources.push({ u: i, ago, platform: weighted(PLATFORMS), category: weighted(CATEGORIES), status: weighted(STATUSES) });
    u.count++;
  }
  users.push(u);
}

const testers = [];
users.slice(2, 40).forEach((u, i) => {
  const wave = Math.min(3, Math.floor(i / 13) + 1);
  testers.push({
    id: "t" + i, user: u.id, name: u.name, email: u.email, cohort: "Cohort " + wave,
    status: [9, 21, 30, 36].includes(i) ? "revoked" : "active",
    invited: new Date(+u.joined - DAY * (1 + (i % 3))), activated: u.joined,
    notes: i === 9 ? "Asked to leave the beta" : i === 4 ? "Heavy Instagram saver, good for provider tests" : ""
  });
});
["wen.zhao", "isla.murray", "teo.almeida", "ruth.adeyemi", "kenji.abe", "maya.stein", "omar.farouk", "lucy.tran", "ivan.horvat", "sara.nyberg"].forEach((e, i) =>
  testers.push({ id: "p" + i, user: null, name: "", email: e + "@example.com", cohort: "Cohort 3", status: "invited", invited: daysAgo([12, 12, 11, 9, 8, 6, 4, 3, 1, 1][i], 11), activated: null, notes: "" }));

/* [title, category, severity, status, tester index, days ago, route, sync, screenshots, description, admin note] */
const FB = [
  ["Links saved offline disappear after signing back in", "bug", "critical", "new", 5, 0, "/library", "error", 2, "I saved six links on the train with no signal. When I got home the app asked me to sign in again, and after signing in the offline queue was empty and none of the six were in my library. This happened twice on the same phone.", ""],
  ["Instagram reels save with no title or thumbnail", "bug", "high", "new", 4, 0, "/library", "synced", 1, "Every reel I saved today shows the raw URL as the title and the grey placeholder art. Posts and carousels saved last week still look right.", ""],
  ["Search takes three seconds once the library passes 300 links", "performance", "high", "new", 11, 1, "/library", "synced", 0, "Typing in the library search freezes the list for about three seconds. It was instant when I had around a hundred links.", ""],
  ["Let me select several links and move them together", "feature", "medium", "new", 14, 1, "/collections", "synced", 0, "I imported a lot of bookmarks and now want to file them. Doing it one drawer at a time takes too long. Checkboxes and a move button would fix it.", ""],
  ["Filter sheet covers the apply button on small phones", "ux", "medium", "new", 7, 1, "/library", "synced", 1, "On a 360 pixel wide phone the last row of filters sits on top of Apply. I have to scroll the sheet exactly right to reach it.", ""],
  ["Dark theme flashes white when opening the app", "ux", "low", "new", 18, 2, "/", "synced", 0, "Opening the installed app at night shows a white screen for a moment before the dark theme loads.", ""],
  ["Keyboard shortcut to mark a link completed", "feature", "low", "new", 22, 2, "/explore", "synced", 0, "C opens capture, which is great. I would like a single key to mark the open link as completed while going through my queue.", ""],
  ["Backup restore stops on duplicate tags", "bug", "high", "triaged", 2, 3, "/settings", "synced", 1, "Restoring my JSON backup fails halfway when two tags differ only by case, such as React and react. Nothing tells me which tag caused it.", "Reproduced. The case-insensitive tag index rejects the second insert. Merge tags before the restore call."],
  ["Install banner returns after I dismiss it", "ux", "medium", "triaged", 16, 4, "/", "synced", 0, "I dismissed the install banner on Android three times today. It comes back on every visit.", ""],
  ["Saved views lose their sort order", "bug", "medium", "triaged", 12, 4, "/library", "synced", 0, "I saved a view sorted by oldest first. Opening it later goes back to newest first, though the filters are right.", "Filters persist, sort does not. Check the saved search payload."],
  ["GitHub stars are out of date on older saves", "feature", "low", "triaged", 25, 6, "/library", "synced", 0, "Star counts stay at the number from the day I saved the repo. A refresh button in the detail drawer would help.", ""],
  ["Collection covers all look the same in the grid", "ux", "low", "triaged", 28, 7, "/collections", "synced", 1, "With ten collections and only five cover tones, it is hard to tell them apart. An icon or initial on the cover would help.", ""],
  ["Sync indicator stays on Syncing after going offline", "bug", "high", "in_progress", 8, 5, "/", "syncing", 1, "If I turn on airplane mode during a sync the badge says Syncing Vault forever. Reloading the page fixes it.", "Lease is not released when the tab goes offline."],
  ["Avatar crop saves the wrong area on Safari", "bug", "medium", "in_progress", 3, 6, "/settings", "synced", 2, "The preview is centred on my face but the saved picture is shifted to the left by a third.", ""],
  ["Read progress jumps back to zero", "bug", "medium", "in_progress", 19, 8, "/explore", "synced", 0, "I set a course to 60 percent, closed the drawer, and the card shows zero until I refresh.", ""],
  ["First load is slow on mobile data", "performance", "medium", "in_progress", 32, 9, "/", "synced", 0, "The home page takes about six seconds to show anything on 4G. On wifi it is fine.", "Split the animated background out of the first bundle."],
  ["Sign-in window closes when I switch apps for the code", "bug", "high", "resolved", 6, 13, "/", "local", 0, "Going to my mail app for the confirmation code and coming back closes the sign-in window, so I have to start again.", "Fixed by keeping the dialog state in session storage."],
  ["Duplicate link warning shows the wrong resource", "bug", "medium", "resolved", 10, 15, "/library", "synced", 0, "Saving a link I already have opens a different link in the drawer instead of the one I saved before.", ""],
  ["Settings page cannot be scrolled on iPad", "bug", "medium", "resolved", 1, 17, "/settings", "synced", 1, "In landscape the settings page stops at Capture and will not scroll to Data and storage.", ""],
  ["Show which provider a link came from", "feature", "low", "resolved", 6, 18, "/library", "synced", 0, "A small platform label on each card would let me scan for videos when I have time to watch one.", ""],
  ["Text contrast is low in the light theme", "ux", "medium", "resolved", 2, 20, "/", "synced", 0, "The dates and domains on cards are hard to read outdoors.", "Raised muted text one step."],
  ["YouTube shorts open as full videos", "bug", "low", "resolved", 0, 22, "/library", "synced", 0, "Shorts links are saved with the wrong shape of thumbnail and the wrong length.", ""],
  ["Add a public profile page", "feature", "low", "wont_fix", 17, 12, "/settings", "synced", 0, "I would like to share my whole vault as a public page.", "Vaults are private by design. Revisit shared collections after v1."],
  ["Sort links by number of GitHub stars", "feature", "low", "wont_fix", 3, 16, "/library", "synced", 0, "Sorting my saved repos by stars would help me pick what to read.", "Not planned for v1."]
];
const UA = ["Chrome 131 on Windows 11", "Safari 18 on iOS 18", "Chrome 131 on Android 15", "Firefox 133 on Linux", "Safari 18 on macOS 15"];
const VP = ["1536x864", "390x844", "360x780", "1920x1080", "1440x900"];
const feedback = FB.map((f, i) => {
  const mobile = /phone|Android|mobile|airplane|train|installed/i.test(f[9] + f[0]) ? 2 : /Safari|iPad/.test(f[9] + f[0]) ? 4 : [0, 3, 4][i % 3];
  const created = daysAgo(f[5], 8 - (i % 2), (i * 17) % 60), t = testers[f[4]];
  return {
    id: "FB-" + (FB.length - i), title: f[0], category: f[1], severity: f[2], status: f[3], tester: t.id, user: t.user, created,
    route_context: f[6], sync_status: f[7], shots: f[8], description: f[9], admin_notes: f[10],
    app_version: f[5] < 8 ? "0.9.4" : "0.9.2", browser_info: UA[mobile], viewport: VP[mobile], is_online: f[7] !== "error",
    resolved: f[3] === "resolved" || f[3] === "wont_fix" ? new Date(+created + DAY * (2 + (i % 4))) : null
  };
});

/* Last 7 days of the metadata engine. */
const providers = [
  { name: "GitHub", req: 312, ok: 308, p95: 640, cache: 41, token: "GITHUB_TOKEN", set: true },
  { name: "YouTube", req: 241, ok: 238, p95: 710, cache: 36, token: "YOUTUBE_API_KEY", set: true },
  { name: "Website", req: 418, ok: 405, p95: 2180, cache: 22, token: "", set: true },
  { name: "Instagram", req: 96, ok: 69, p95: 4930, cache: 9, token: "INSTAGRAM_APP_TOKEN", set: false }
];
const errorCodes = [
  ["PROVIDER_ERROR", 21, "The provider answered but gave nothing usable"],
  ["HTTP_ERROR", 10, "The page returned an error status"],
  ["TIMEOUT", 8, "The page took longer than the 8 second deadline"],
  ["CONTENT_TYPE_REJECTED", 4, "The link points to a file, not a page"],
  ["SIZE_LIMIT_EXCEEDED", 2, "The page is larger than 1 MB"],
  ["SSRF_DETECTED", 2, "The link points to a private network address"]
];
const services = [
  { name: "Web app", note: "Vercel, version 0.9.4", state: "ok", ms: 182, bad: { 17: 1 } },
  { name: "Database", note: "Supabase Postgres", state: "ok", ms: 24, bad: {} },
  { name: "Sign-in", note: "Supabase Auth", state: "ok", ms: 96, bad: { 9: 1 } },
  { name: "File storage", note: "Avatars and feedback screenshots", state: "ok", ms: 71, bad: {} },
  { name: "Link metadata", note: "Instagram provider is failing", state: "warn", ms: 1240, bad: { 0: 1, 1: 1, 2: 1, 17: 2 } },
  { name: "Error reporting", note: "Sentry", state: "ok", ms: 110, bad: {} }
];
const telemetry = [
  [2, "warning", "metadata.provider.unavailable", "Instagram returned no metadata", "/api/metadata/extract"],
  [6, "info", "feedback.submission.succeeded", "New report received", "/api/feedback"],
  [11, "error", "offline.sync.dead_letter", "A queued save was given up after 5 tries", "client"],
  [19, "warning", "metadata.provider.unavailable", "Instagram returned no metadata", "/api/metadata/extract"],
  [27, "info", "offline.storage.idb_recovered", "Offline storage recovered", "client"],
  [34, "warning", "metadata.deadline.exceeded", "Page took longer than 8 seconds", "/api/metadata/extract"],
  [41, "warning", "metadata.request.rejected", "Private network address refused", "/api/metadata/extract"],
  [58, "error", "client.error_boundary.triggered", "Library view failed to draw", "/library"],
  [73, "warning", "metadata.rate_limit.exceeded", "One user passed 30 requests a minute", "/api/metadata/extract"],
  [96, "info", "feedback.attachment.uploaded", "Screenshot stored", "/api/feedback/[id]/attachments"],
  [121, "warning", "feedback.attachment.rejected", "File was not a real image", "/api/feedback/[id]/attachments"],
  [147, "warning", "offline.sync.auth_paused", "Sync paused until the user signs in", "client"]
];
const deploys = [["0.9.4", 1, "Beta feedback form, attachment limits", "Live"], ["0.9.3", 5, "Beta access checks", "Replaced"], ["0.9.2", 14, "Offline queue fixes", "Replaced"], ["0.9.1", 21, "Profile trigger hardening", "Rolled back"]];
const deadLetters = 3;

const flags = [
  { id: "beta_feedback", name: "Beta feedback form", note: "Shows the feedback button to active testers", on: true, pct: 100, who: "Beta testers" },
  { id: "saved_views", name: "Saved views", note: "Save a filter and sort as a named view", on: true, pct: 100, who: "Everyone" },
  { id: "bulk_edit", name: "Bulk edit in library", note: "Select several links and move or tag them", on: true, pct: 25, who: "Beta testers" },
  { id: "command_palette", name: "Command palette actions", note: "Run actions from search, not only find links", on: false, pct: 0, who: "Beta testers" },
  { id: "extension_api", name: "Browser extension capture", note: "Accept saves from the extension", on: false, pct: 0, who: "Admins" }
];
const signoffs = [
  { id: "smoke", name: "Production smoke test", short: "Smoke test", done: true, by: "Priya Nair", at: daysAgo(4), doc: "PRODUCTION_SMOKE_TEST_EVIDENCE_REGISTER.md" },
  { id: "restore", name: "Backup restore drill", short: "Restore drill", done: false, doc: "SUPABASE_BACKUP_AND_RECOVERY_RUNBOOK.md" }
];
const announcements = [
  { title: "Offline saving got more reliable", body: "Version 0.9.4 retries failed saves for longer. If you still lose a link, send a report.", audience: "Beta testers", kind: "Update", state: "Live", at: daysAgo(1), seen: 27 },
  { title: "Instagram previews are limited", body: "Links are still saved. Titles and thumbnails will fill in once the provider recovers.", audience: "Everyone", kind: "Issue", state: "Draft", at: daysAgo(0), seen: 0 },
  { title: "Welcome, cohort 3", body: "Thanks for joining. Start by saving five links you have been meaning to read.", audience: "Beta testers", kind: "Update", state: "Ended", at: daysAgo(10), seen: 31 }
];
const audit = [
  [40, "Alex Lin", "Feedback", "Moved FB-12 to In progress"], [190, "Priya Nair", "Beta", "Invited 2 testers to Cohort 3"],
  [1500, "Alex Lin", "Release", "Published version 0.9.4"], [1620, "Alex Lin", "Announcement", "Published “Offline saving got more reliable”"],
  [2900, "Priya Nair", "Flags", "Set Bulk edit in library to 25%"], [4400, "Priya Nair", "Beta", "Revoked access for a Cohort 3 tester"],
  [5800, "Priya Nair", "Release", "Signed off Production smoke test"], [8700, "Alex Lin", "Access", "Gave Priya Nair the Admin role"]
].map(([m, who, area, what]) => ({ at: new Date(+NOW - m * 6e4), who, area, what }));

const config = {
  signups: true, betaOnly: false, maintenance: false, critEmail: true, digest: true, inviteDays: 14,
  shots: 3, shotMb: 4, fbLimit: 10, metaLimit: 30, deadline: 8, retention: 365
};

/* Where each panel's data would come from. true = the table or endpoint exists in the repo today. */
const SOURCES = {
  gate: [false, "Counts from beta_feedback and beta_testers. Sign-offs, lookups and lost saves need new tables"],
  attention: [false, "New endpoint that combines feedback, invites and telemetry"],
  kpis: [true, "Counts from profiles, resources and beta_feedback"],
  captures: [true, "resources.created_at, grouped by day"],
  flow: [true, "beta_feedback.created_at and resolved_at"],
  audit: [false, "New admin_audit_log table"],
  feedback: [true, "beta_feedback and beta_feedback_attachments"],
  testers: [true, "beta_testers. Cohort lives in notes today and needs its own column"],
  funnel: [true, "beta_testers joined to resources and beta_feedback"],
  retention: [true, "beta_testers joined to resources.created_at"],
  users: [true, "profiles, user_roles and counts per user. Suspend uses the Supabase Auth admin API. Sync state is not stored on the server yet"],
  library: [true, "resources.platform, category and status, as totals only"],
  adoption: [false, "Collections, tags and saved searches exist. Install and offline use need new events"],
  metadata: [false, "Telemetry events exist but are not stored yet. Needs a telemetry table or the Sentry API"],
  services: [false, "/api/health exists. History needs an uptime monitor"],
  telemetry: [false, "Events in telemetry.ts exist. Needs storage or the Sentry API"],
  storage: [true, "Buckets avatars and feedback-attachments"],
  deploys: [false, "Vercel API"],
  flags: [false, "New feature_flags table"],
  announce: [false, "New announcements table"],
  roles: [true, "user_roles, which allows only the admin role today"],
  matrix: [false, "Support and Analyst need a change to the user_roles role check"],
  config: [false, "Fixed in code today. Needs an app_settings table"]
};

/* Incidents. Severities, response targets and playbooks follow docs/INCIDENT_AND_SECURITY_RESPONSE_RUNBOOK.md. */
const minsAgo = (m) => new Date(+NOW - m * 6e4);
const PHASES = ["Detected", "Contained", "Fixed", "Reviewed"];
const INC_SEV = { 1: ["Critical", 15, "15 minutes"], 2: ["High", 60, "1 hour"], 3: ["Medium", 1440, "Next business day"] };
const PLAYBOOKS = {
  outage: ["Site down or many server errors", ["Check Vercel status and the latest deployment", "Roll back if a recent release caused it", "Read the function logs and match request IDs", "Confirm /api/health answers 200", "Test sign-in and saving a link"]],
  auth: ["Database or sign-in failure", ["Check the Supabase project and its status page", "Check the Supabase URL and public key in Vercel", "Check the sign-in redirect addresses", "Redeploy if a variable changed", "Confirm offline saves sync again"]],
  metadata: ["Link metadata failing or abused", ["Confirm the test sign-in variable is off in Production", "Check which provider or error code is spiking", "Check the provider access token", "Add a firewall rate limit if it is abuse", "Confirm success is back above 95%"]],
  isolation: ["Someone saw another person's data", ["Turn off the affected endpoint now", "Keep cleaned database logs, with no personal data", "Check the row level security policies", "Release the fix with a migration", "Pass smoke tests SMK-09, SMK-10 and SMK-11"]],
  secret: ["A key or token leaked", ["Revoke the key at its provider now", "Do not paste the key anywhere, chat included", "Save the new key in Vercel and redeploy", "Read the access logs", "Confirm the old key is refused"]],
  offline: ["Offline saves lost or storage full", ["Ask the person to keep the tab open", "Ask them to free browser storage", "Have them export the vault from Settings", "Ask them to press Retry recovery", "Check the service worker and queue events"]],
  sentry: ["Too many or no error reports", ["Lower the trace sample rate", "Turn reporting off if the quota is at risk", "Check expected errors are not reported as crashes", "Confirm new errors arrive again"]]
};
const incidents = [
  { id: "INC-4", title: "Instagram links save without a preview", sev: 3, kind: "metadata", phase: 1, started: minsAgo(3010), responded: 95, lead: "Alex Lin", done: [0, 1], impact: "27 of 96 Instagram lookups failed this week. Links are still saved.", log: [[2915, "Alex Lin", "Confirmed only Instagram is affected. The access token is missing in Production."], [2880, "Alex Lin", "Contained. Links save with the plain address as the title."], [190, "Priya Nair", "Asked Meta for a new app token."]] },
  { id: "INC-3", title: "Link metadata was down for 11 minutes", sev: 2, kind: "metadata", phase: 3, started: daysAgo(17, 14, 20), responded: 9, mins: 11, lead: "Alex Lin", done: [0, 1, 2, 3, 4], impact: "All lookups failed. 31 links were saved without a preview.", log: [] },
  { id: "INC-2", title: "New accounts had no profile after 0.9.1", sev: 1, kind: "auth", phase: 3, started: daysAgo(21, 11, 5), responded: 12, mins: 38, lead: "Alex Lin", done: [0, 1, 2, 3, 4], impact: "Four people could not open their vault until 0.9.1 was rolled back.", log: [] },
  { id: "INC-1", title: "Error reports flooded by blocked requests", sev: 3, kind: "sentry", phase: 3, started: daysAgo(26, 16, 40), responded: 210, mins: 260, lead: "Priya Nair", done: [0, 1, 2, 3], impact: "No effect on users.", log: [] }
];

/* docs/PRODUCTION_SMOKE_TEST_EVIDENCE_REGISTER.md. Results here are samples, not your real evidence. */
const smokes = [
  ["SMK-01", "Metadata refuses people who are not signed in"], ["SMK-02", "Metadata works when signed in"], ["SMK-03", "A link, its collection and tags save together"],
  ["SMK-04", "Tags match whatever the letter case"], ["SMK-05", "The same link is not saved twice"], ["SMK-06", "Search and filters return the right links"],
  ["SMK-07", "Offline saves sync when back online"], ["SMK-08", "Clear vault removes activity too"], ["SMK-09", "Search never shows another person's links"],
  ["SMK-10", "Nobody can save into another person's collection"], ["SMK-11", "Nobody can delete another person's activity"]
].map(([id, name]) => ({ id, name, state: "pass" }));

/* docs/SUPABASE_BACKUP_AND_RECOVERY_RUNBOOK.md. The real schedule depends on the Supabase plan. */
const backups = Array.from({ length: 14 }, (_, i) => ({ at: daysAgo(i, 3, 0), ok: i !== 9, mb: 48 - i }));
const drill = [["Create a separate recovery project", true], ["Restore the latest backup into it", true], ["Check row counts and policies", false], ["Write down how traffic would move over", false], ["Record the time taken and tidy up", false]].map(([name, done]) => ({ name, done }));

/* docs/PRODUCTION_ENVIRONMENT_REFERENCE.md. Only whether a value is set, never the value. */
const envKeys = [
  ["NEXT_PUBLIC_SUPABASE_URL", "Database address", "Browser", "set", "set", 76], ["NEXT_PUBLIC_SUPABASE_ANON_KEY", "Public database key", "Browser", "set", "set", 76],
  ["SUPABASE_SERVICE_ROLE_KEY", "Admin and feedback routes", "Server", "set", "set", 28, "Supabase"], ["GITHUB_TOKEN", "GitHub previews", "Server", "set", "set", 112, "GitHub"],
  ["YOUTUBE_API_KEY", "YouTube previews", "Server", "set", "missing", 64, "Google Cloud"], ["META_APP_TOKEN", "Instagram previews", "Server", "missing", "missing", null, "Meta"],
  ["SENTRY_DSN", "Server error reports", "Server", "set", "set", 40], ["NEXT_PUBLIC_SENTRY_DSN", "Browser error reports", "Browser", "set", "set", 40],
  ["SENTRY_AUTH_TOKEN", "Readable error reports", "Build", "set", "missing", 40, "Sentry"], ["METADATA_EXTRACTION_DEADLINE_MS", "Lookup time limit", "Server", "default", "default", null],
  ["ALLOW_DEV_METADATA_TEST_AUTH", "Test sign-in. Must stay off", "Server", "off", "off", null]
].map(([id, use, where, prod, preview, age, provider]) => ({ id, use, where, prod, preview, age, provider }));

Object.assign(SOURCES, {
  incidents: [false, "New incidents table. Playbooks come from the incident runbook"],
  smokes: [false, "New smoke_test_runs table. Test names come from the evidence register"],
  backups: [false, "Supabase Management API. Confirm your plan includes daily backups first"],
  keys: [false, "A server route that checks if each variable is set. It must never return a value"],
  fbextra: [false, "Assignee, replies and duplicates need new columns or tables. Status, severity and notes exist"]
});
