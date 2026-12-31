import "server-only";

/** Names only. The values never leave the server, not even their length. */
const ENV_KEYS: Array<{ name: string; use: string; optional?: true }> = [
  { name: "NEXT_PUBLIC_SUPABASE_URL", use: "Reaching the database" },
  { name: "NEXT_PUBLIC_SUPABASE_ANON_KEY", use: "Signing people in" },
  { name: "SUPABASE_SERVICE_ROLE_KEY", use: "This console and beta feedback" },
  { name: "NEXT_PUBLIC_SITE_URL", use: "Links in emails" },
  { name: "NEXT_PUBLIC_APP_ENV", use: "Labelling error reports by environment", optional: true },
  { name: "RESEND_API_KEY", use: "Sending email" },
  { name: "RESEND_FROM_EMAIL", use: "The sender of each email" },
  { name: "RESEND_WEBHOOK_SECRET", use: "Counting delivered and returned email" },
  { name: "EMAIL_HASH_SECRET", use: "Hiding addresses in delivery counts", optional: true },
  { name: "ADMIN_NOTIFICATION_EMAILS", use: "Who hears about new feedback, if not every admin", optional: true },
  { name: "SENTRY_DSN", use: "Reporting server errors", optional: true },
  { name: "NEXT_PUBLIC_SENTRY_DSN", use: "Reporting browser errors", optional: true },
  { name: "CRON_SECRET", use: "The daily health check, and deleting counts after 90 days" },
  { name: "GITHUB_TOKEN", use: "A higher limit for GitHub lookups", optional: true },
  { name: "YOUTUBE_API_KEY", use: "Fuller YouTube lookups", optional: true },
];

export function envKeyStatuses() {
  return ENV_KEYS.map(({ name, use, optional }) => ({
    name,
    use,
    optional: optional === true,
    status: (process.env[name] || "").trim() ? ("set" as const) : ("missing" as const),
  }));
}
