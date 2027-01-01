import "server-only";

export interface ProjectMapNode {
  id: string;
  col: 0 | 1 | 2 | 3;
  label: string;
  icon: "plus" | "library" | "lock" | "gear" | "inbox" | "shield" | "home" | "code" | "route" | "db" | "auth" | "storage" | "mail" | "web";
}

export interface ProjectMapStep {
  from: string;
  to: string;
  summary: string;
}

export interface ProjectMapTask {
  id: string;
  title: string;
  entryNodeId: string;
  steps: ProjectMapStep[];
}

export interface ProjectRepoFacts {
  commit: string;
  lines: number;
  files: number;
  components: number;
  apiRoutes: number;
  migrations: number;
  docs: number;
  ciScripts: number;
}

export const REPO_FACTS: ProjectRepoFacts = {
  commit: "7079ea8",
  lines: 57368,
  files: 227,
  components: 82,
  apiRoutes: 27,
  migrations: 31,
  docs: 93,
  ciScripts: 40,
};

export const PROJECT_MAP_COLS = [
  "What people see",
  "Code in the browser",
  "Server routes",
  "Where it ends up",
] as const;

export const PROJECT_MAP_NODES: ProjectMapNode[] = [
  // Col 0: UI surfaces
  { id: "capture", col: 0, label: "Quick capture", icon: "plus" },
  { id: "library", col: 0, label: "Library", icon: "library" },
  { id: "signin", col: 0, label: "Sign-in modal", icon: "lock" },
  { id: "settings", col: 0, label: "Settings", icon: "gear" },
  { id: "report", col: 0, label: "Feedback modal", icon: "inbox" },
  { id: "console", col: 0, label: "Admin console", icon: "shield" },
  { id: "any", col: 0, label: "Any screen", icon: "home" },

  // Col 1: Browser services
  { id: "resource", col: 1, label: "resource-service", icon: "code" },
  { id: "auth", col: 1, label: "auth-service", icon: "code" },
  { id: "queue", col: 1, label: "offline-queue-db", icon: "code" },
  { id: "sync", col: 1, label: "offline-sync-service", icon: "code" },
  { id: "saved", col: 1, label: "saved-search-service", icon: "code" },
  { id: "avatar", col: 1, label: "avatar-service", icon: "code" },
  { id: "fbclient", col: 1, label: "feedback-client", icon: "code" },

  // Col 2: Next.js API routes
  { id: "extract", col: 2, label: "/api/metadata/extract", icon: "route" },
  { id: "beta", col: 2, label: "/api/beta/status", icon: "route" },
  { id: "fbapi", col: 2, label: "/api/feedback", icon: "route" },
  { id: "shots", col: 2, label: "/api/feedback/[id]/attachments", icon: "route" },
  { id: "testersapi", col: 2, label: "/api/admin/testers", icon: "route" },
  { id: "reply", col: 2, label: "/api/admin/feedback/[id]/replies", icon: "route" },
  { id: "opsapi", col: 2, label: "/api/admin/operations", icon: "route" },
  { id: "cfgapi", col: 2, label: "/api/ops/config", icon: "route" },

  // Col 3: External & Supabase persistence
  { id: "sites", col: 3, label: "GitHub, YouTube, the web", icon: "web" },
  { id: "supaauth", col: 3, label: "Supabase Auth", icon: "auth" },
  { id: "t_res", col: 3, label: "resources", icon: "db" },
  { id: "t_tags", col: 3, label: "tags, collections", icon: "db" },
  { id: "t_act", col: 3, label: "activity_events", icon: "db" },
  { id: "t_saved", col: 3, label: "saved_searches", icon: "db" },
  { id: "t_prof", col: 3, label: "profiles", icon: "db" },
  { id: "t_fb", col: 3, label: "beta_feedback", icon: "db" },
  { id: "t_test", col: 3, label: "beta_testers", icon: "db" },
  { id: "t_ops", col: 3, label: "feature_flags", icon: "db" },
  { id: "t_audit", col: 3, label: "admin_audit_log", icon: "db" },
  { id: "bucket", col: 3, label: "Supabase Storage", icon: "storage" },
  { id: "resend", col: 3, label: "Resend email", icon: "mail" },
];

export const PROJECT_MAP_TASKS: ProjectMapTask[] = [
  {
    id: "save-link",
    title: "Save a link",
    entryNodeId: "capture",
    steps: [
      { from: "capture", to: "extract", summary: "The pasted address goes to /api/metadata/extract." },
      { from: "extract", to: "sites", summary: "The route checks SSRF rules, then reads title and preview." },
      { from: "capture", to: "resource", summary: "resource-service validates and prepares the payload." },
      { from: "resource", to: "t_res", summary: "create_resource_atomic writes the resource row." },
      { from: "resource", to: "t_tags", summary: "Collection and tags commit in the same transaction." },
      { from: "resource", to: "t_act", summary: "An activity_events record logs the capture." },
    ],
  },
  {
    id: "sign-in",
    title: "Sign in",
    entryNodeId: "signin",
    steps: [
      { from: "signin", to: "auth", summary: "User chooses email/password, Google, or GitHub." },
      { from: "auth", to: "supaauth", summary: "Supabase Auth verifies credentials or PKCE callback." },
      { from: "auth", to: "t_prof", summary: "Profile metadata and welcome state load from profiles." },
    ],
  },
  {
    id: "offline-save",
    title: "Save while offline",
    entryNodeId: "capture",
    steps: [
      { from: "capture", to: "queue", summary: "Without network, the capture is queued in IndexedDB." },
      { from: "queue", to: "sync", summary: "When connectivity returns, offline-sync-service acquires a lease." },
      { from: "sync", to: "t_res", summary: "create_resource_atomic runs idempotently with client UUID." },
      { from: "sync", to: "t_tags", summary: "Pending collection and tag links catch up." },
      { from: "sync", to: "t_act", summary: "Activity reflects the synchronized save." },
    ],
  },
  {
    id: "search-vault",
    title: "Search the vault",
    entryNodeId: "library",
    steps: [
      { from: "library", to: "resource", summary: "Debounced query enters resource-service." },
      { from: "resource", to: "t_res", summary: "search_user_resources queries only the caller's rows." },
    ],
  },
  {
    id: "saved-view",
    title: "Keep a view",
    entryNodeId: "library",
    steps: [
      { from: "library", to: "saved", summary: "User names the active filter combination." },
      { from: "saved", to: "t_saved", summary: "saved-search-service persists it to saved_searches." },
    ],
  },
  {
    id: "send-feedback",
    title: "Send a report",
    entryNodeId: "report",
    steps: [
      { from: "report", to: "fbclient", summary: "feedback-client collects route, browser, and sync state." },
      { from: "fbclient", to: "beta", summary: "/api/beta/status verifies active beta eligibility." },
      { from: "fbclient", to: "fbapi", summary: "POST /api/feedback validates and rate-limits the report." },
      { from: "fbapi", to: "t_fb", summary: "Report row is persisted to beta_feedback." },
      { from: "fbclient", to: "shots", summary: "Screenshots upload sequentially up to 4 MiB each." },
      { from: "shots", to: "bucket", summary: "Files are stored privately in feedback-attachments." },
      { from: "fbapi", to: "resend", summary: "Confirmation and admin alert emails dispatch via Resend." },
    ],
  },
  {
    id: "invite-tester",
    title: "Invite a tester",
    entryNodeId: "console",
    steps: [
      { from: "console", to: "testersapi", summary: "Admin submits tester email and cohort." },
      { from: "testersapi", to: "t_test", summary: "Invitation row is created in beta_testers." },
      { from: "testersapi", to: "t_audit", summary: "Audit entry is appended to admin_audit_log." },
      { from: "testersapi", to: "resend", summary: "Beta invite email dispatches via Resend." },
    ],
  },
  {
    id: "reply-report",
    title: "Answer a report",
    entryNodeId: "console",
    steps: [
      { from: "console", to: "reply", summary: "Admin sends a reply with a UUID idempotency key." },
      { from: "reply", to: "t_fb", summary: "Reply is stored in beta_feedback_replies." },
      { from: "reply", to: "resend", summary: "Notification email is delivered to the tester." },
    ],
  },
  {
    id: "feature-flag",
    title: "Switch a feature on",
    entryNodeId: "console",
    steps: [
      { from: "console", to: "opsapi", summary: "Admin updates flag rollout percentage or audience." },
      { from: "opsapi", to: "t_ops", summary: "Persisted in feature_flags with audit trail." },
      { from: "any", to: "cfgapi", summary: "Clients read active flags via /api/ops/config." },
      { from: "cfgapi", to: "t_ops", summary: "Deterministic bucketing evaluates against feature_flags." },
    ],
  },
  {
    id: "change-avatar",
    title: "Change a picture",
    entryNodeId: "settings",
    steps: [
      { from: "settings", to: "avatar", summary: "User crops image in avatar-service." },
      { from: "avatar", to: "bucket", summary: "Cropped avatar uploads to avatars bucket." },
      { from: "avatar", to: "t_prof", summary: "profiles.avatar_url updates to the new object." },
    ],
  },
];

export const CI_CHECKS_LIST = [
  "phase-09-ws1",
  "phase-09-ws2",
  "phase-09-ws3",
  "phase-08-ws5",
  "phase-08-ws4",
  "phase-08-ws3",
  "phase-08-ws2",
  "phase-08-ws1",
  "atomic-rpc",
  "offline-sync",
  "storage-isolation",
  "auth-lifecycle",
  "schema-and-rls",
  "uuid-migration-reliability",
  "phase-06-c",
  "phase-07-ws1",
  "phase-07-ws2",
  "phase-07-ws3",
  "phase-07-ws4",
  "phase-07-ws5",
  "admin-phase4",
  "admin-stage2",
  "admin-stage3",
  "admin-stage4",
  "admin-remediation",
  "admin-complete",
  "backup-workflow",
  "resend-emails",
  "auth-review-regressions",
  "mobile-fixes",
  "metadata-parser",
  "plain-wording",
  "account-deletion",
  "navigation",
  "glass-switch",
  "glass-fields",
  "home-signature",
  "fonts",
  "beta-phase3-feedback",
  "beta-phase3-ui",
];
