import "server-only";
import { NextRequest } from "next/server";
import { type AdminGuardDependencies } from "@/lib/auth/admin-guard";
import { adminRoute } from "@/lib/admin/http";
import { readTelemetry, type TelemetryStatus } from "@/lib/admin/telemetry";
import { getEmailConfig } from "@/lib/email/config";
import {
  buildAdminFeedbackReplyEmail,
  buildAdminNewFeedbackEmail,
  buildBetaInvitationEmail,
  buildFeedbackConfirmationEmail,
  buildFeedbackStatusUpdateEmail,
  type RenderedEmail,
} from "@/lib/email/templates";

const WINDOW_DAYS = 30;

const EXAMPLE_REPORT = {
  feedbackId: "00000000-0000-4000-8000-000000000000",
  reportNumber: 12,
  title: "Example report title",
};

/** `workflow` is the tag each email is sent with. Previews use the real templates and example text. */
const KINDS: Array<{
  workflow: string;
  name: string;
  when: string;
  to: string;
  preview: ((siteUrl: string) => RenderedEmail) | null;
}> = [
  {
    workflow: "beta_invitation",
    name: "Beta invitation",
    when: "An admin invites a tester",
    to: "The invited person",
    preview: (siteUrl) =>
      buildBetaInvitationEmail({ recipientEmail: "tester@example.com", recipientName: "Sam", cohort: "Example cohort", siteUrl }),
  },
  {
    workflow: "feedback_confirmation",
    name: "Feedback received",
    when: "A tester sends a report",
    to: "The person who sent it",
    preview: (siteUrl) =>
      buildFeedbackConfirmationEmail({ ...EXAMPLE_REPORT, category: "bug", severity: "medium", submittedAt: "2026-01-01T12:00:00.000Z", siteUrl }),
  },
  {
    workflow: "feedback_admin_alert",
    name: "New feedback alert",
    when: "A tester sends a report",
    to: "The admins",
    preview: (siteUrl) =>
      buildAdminNewFeedbackEmail({ ...EXAMPLE_REPORT, category: "bug", severity: "medium", submittedAt: "2026-01-01T12:00:00.000Z", siteUrl }),
  },
  {
    workflow: "feedback_status_update",
    name: "Status changed",
    when: "An admin moves a report to a new status",
    to: "The person who sent it",
    preview: (siteUrl) =>
      buildFeedbackStatusUpdateEmail({ ...EXAMPLE_REPORT, previousStatus: "new", newStatus: "in_progress", siteUrl }),
  },
  {
    workflow: "feedback_admin_reply",
    name: "Reply to a report",
    when: "An admin replies to a report",
    to: "The person who sent it",
    preview: (siteUrl) =>
      buildAdminFeedbackReplyEmail({ ...EXAMPLE_REPORT, replyBody: "Example reply from the DevVault team.", siteUrl }),
  },
  {
    workflow: "resend_webhook",
    name: "Account emails",
    when: "Someone signs up, signs in by link or resets a password",
    to: "That person",
    preview: null,
  },
];

const FALLBACK = "resend_webhook";
const KNOWN_KINDS = new Set(KINDS.map((k) => k.workflow));

interface EmailEventRow {
  message_id: string;
  workflow: string;
  event: "accepted" | "delivered" | "bounced" | "complained" | "failed";
}

export interface EmailReport {
  status: TelemetryStatus;
  truncated: boolean;
  days: number;
  /** Whether this deployment can send email and hear back about it. */
  sending: boolean;
  webhook: boolean;
  kinds: Array<{
    id: string;
    name: string;
    when: string;
    to: string;
    sent: number;
    delivered: number;
    returned: number;
    spam: number;
    preview: { subject: string; html: string } | null;
  }>;
  /** Emails that did not arrive, and ones marked as spam. */
  problems: { bounced: number; failed: number; complained: number };
}

/** One email causes several events. This keeps one entry per email, with everything that happened. */
export function groupEmails(rows: EmailEventRow[]) {
  const emails = new Map<string, { workflow: string; events: Set<EmailEventRow["event"]> }>();
  for (const row of rows) {
    const email = emails.get(row.message_id) ?? { workflow: FALLBACK, events: new Set() };
    email.events.add(row.event);
    // A kind this page does not know still counts, so the total stays right.
    if (row.workflow !== FALLBACK && KNOWN_KINDS.has(row.workflow)) email.workflow = row.workflow;
    emails.set(row.message_id, email);
  }
  return [...emails.values()];
}

export async function handleAdminEmails(req: NextRequest, deps: AdminGuardDependencies = {}) {
  return adminRoute(req, deps, "Unable to load email deliveries.", async (auth) => {
    const { status, items, truncated } = await readTelemetry<EmailEventRow>(
      auth.adminSupabase,
      "email_events",
      "message_id, workflow, event",
      WINDOW_DAYS
    );
    const emails = groupEmails(items);
    const config = getEmailConfig();
    const report: EmailReport = {
      status,
      truncated,
      days: WINDOW_DAYS,
      sending: config.configured,
      webhook: Boolean((process.env.RESEND_WEBHOOK_SECRET || "").trim()),
      kinds: KINDS.map(({ workflow, name, when, to, preview }) => {
        const mine = emails.filter((e) => e.workflow === workflow);
        const rendered = preview?.(config.siteUrl);
        return {
          id: workflow,
          name,
          when,
          to,
          sent: mine.length,
          delivered: mine.filter((e) => e.events.has("delivered")).length,
          returned: mine.filter((e) => e.events.has("bounced") || e.events.has("failed")).length,
          spam: mine.filter((e) => e.events.has("complained")).length,
          preview: rendered ? { subject: rendered.subject, html: rendered.html } : null,
        };
      }),
      problems: {
        bounced: emails.filter((e) => e.events.has("bounced")).length,
        failed: emails.filter((e) => e.events.has("failed")).length,
        complained: emails.filter((e) => e.events.has("complained")).length,
      },
    };
    return report;
  });
}
