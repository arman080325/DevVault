/**
 * DevVault — Transactional Email Workflows (Server-Only)
 *
 * Orchestrates email delivery for beta invitations, feedback confirmations,
 * admin new-feedback alerts, status updates, and admin replies.
 * Never throws into callers so database transactions are never rolled back by
 * email provider availability.
 */

import "server-only";
import { type SupabaseClient } from "@supabase/supabase-js";
import { getEmailConfig, isValidEmailAddress } from "@/lib/email/config";
import {
  type EmailSendResult,
  type EmailServiceDependencies,
  sendTransactionalEmail,
} from "@/lib/email/resend-service";
import {
  buildAdminFeedbackReplyEmail,
  buildAdminNewFeedbackEmail,
  buildBetaInvitationEmail,
  buildFeedbackConfirmationEmail,
  buildFeedbackStatusUpdateEmail,
} from "@/lib/email/templates";
import { type Database } from "@/lib/supabase/types";

export interface EmailWorkflowDependencies extends EmailServiceDependencies {
  siteUrl?: string;
}

async function resolveProfileRecipient(
  adminSupabase: SupabaseClient<Database>,
  userId: string
): Promise<{ email: string | null; fullName: string | null }> {
  try {
    const { data, error } = await adminSupabase
      .from("profiles")
      .select("email, full_name")
      .eq("id", userId)
      .maybeSingle();
    if (error || !data) return { email: null, fullName: null };
    const email =
      data.email && isValidEmailAddress(data.email)
        ? data.email.trim().toLowerCase()
        : null;
    return {
      email,
      fullName: data.full_name?.trim() || null,
    };
  } catch {
    return { email: null, fullName: null };
  }
}

export async function resolveAdminNotificationRecipients(
  adminSupabase: SupabaseClient<Database>
): Promise<string[]> {
  const config = getEmailConfig();
  if (config.adminNotificationEmails.length > 0) {
    return config.adminNotificationEmails;
  }

  try {
    const { data: roleRows, error: roleErr } = await adminSupabase
      .from("user_roles")
      .select("user_id")
      .eq("role", "admin");
    if (roleErr || !roleRows || roleRows.length === 0) return [];

    const adminIds = roleRows.map((r) => r.user_id).filter(Boolean);
    if (adminIds.length === 0) return [];

    const { data: profiles, error: profErr } = await adminSupabase
      .from("profiles")
      .select("email")
      .in("id", adminIds);
    if (profErr || !profiles) return [];

    const seen = new Set<string>();
    for (const p of profiles) {
      if (p.email && isValidEmailAddress(p.email)) {
        seen.add(p.email.trim().toLowerCase());
      }
    }
    return Array.from(seen).slice(0, 10);
  } catch {
    return [];
  }
}

export async function sendBetaInvitationEmail(
  input: {
    testerId: string;
    email: string;
    cohort?: string | null;
    recipientName?: string | null;
  },
  deps: EmailWorkflowDependencies = {}
): Promise<EmailSendResult> {
  const siteUrl = deps.siteUrl ?? getEmailConfig().siteUrl;
  const rendered = buildBetaInvitationEmail({
    recipientEmail: input.email,
    recipientName: input.recipientName,
    cohort: input.cohort,
    siteUrl,
  });

  return sendTransactionalEmail(
    {
      to: input.email,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      idempotencyKey: `beta-invite:${input.testerId}`,
      category: "beta_invitation",
      correlationId: input.testerId,
    },
    deps
  );
}

export async function sendFeedbackSubmissionEmails(
  adminSupabase: SupabaseClient<Database>,
  input: {
    feedbackId: string;
    reportNumber?: number | null;
    userId: string;
    userEmail?: string | null;
    title: string;
    category: string;
    severity: string;
    createdAt: string;
  },
  deps: EmailWorkflowDependencies = {}
): Promise<{ confirmation: EmailSendResult; adminAlert: EmailSendResult }> {
  const siteUrl = deps.siteUrl ?? getEmailConfig().siteUrl;

  let recipientEmail =
    input.userEmail && isValidEmailAddress(input.userEmail)
      ? input.userEmail.trim().toLowerCase()
      : null;
  if (!recipientEmail) {
    const profile = await resolveProfileRecipient(adminSupabase, input.userId);
    recipientEmail = profile.email;
  }

  const confirmationRendered = buildFeedbackConfirmationEmail({
    feedbackId: input.feedbackId,
    reportNumber: input.reportNumber,
    title: input.title,
    category: input.category,
    severity: input.severity,
    submittedAt: input.createdAt,
    siteUrl,
  });

  const adminAlertRendered = buildAdminNewFeedbackEmail({
    feedbackId: input.feedbackId,
    reportNumber: input.reportNumber,
    title: input.title,
    category: input.category,
    severity: input.severity,
    submittedAt: input.createdAt,
    siteUrl,
  });

  const adminRecipients = await resolveAdminNotificationRecipients(adminSupabase);

  const [confirmation, adminAlert] = await Promise.all([
    recipientEmail
      ? sendTransactionalEmail(
          {
            to: recipientEmail,
            subject: confirmationRendered.subject,
            html: confirmationRendered.html,
            text: confirmationRendered.text,
            idempotencyKey: `feedback-confirm:${input.feedbackId}`,
            category: "feedback_confirmation",
            correlationId: input.feedbackId,
          },
          deps
        )
      : Promise.resolve<EmailSendResult>({
          sent: false,
          accepted: false,
          skipped: true,
          errorCode: "NO_RECIPIENT",
        }),
    adminRecipients.length > 0
      ? sendTransactionalEmail(
          {
            to: adminRecipients,
            subject: adminAlertRendered.subject,
            html: adminAlertRendered.html,
            text: adminAlertRendered.text,
            idempotencyKey: `feedback-admin:${input.feedbackId}`,
            category: "feedback_admin_alert",
            correlationId: input.feedbackId,
          },
          deps
        )
      : Promise.resolve<EmailSendResult>({
          sent: false,
          accepted: false,
          skipped: true,
          errorCode: "NO_ADMIN_RECIPIENTS",
        }),
  ]);

  return { confirmation, adminAlert };
}

export async function sendFeedbackStatusUpdateEmail(
  adminSupabase: SupabaseClient<Database>,
  input: {
    feedbackId: string;
    reportNumber?: number | null;
    userId: string;
    title: string;
    previousStatus: string;
    newStatus: string;
    updatedAt: string;
  },
  deps: EmailWorkflowDependencies = {}
): Promise<EmailSendResult> {
  if (input.previousStatus === input.newStatus) {
    return {
      sent: false,
      accepted: false,
      skipped: true,
      errorCode: "STATUS_UNCHANGED",
    };
  }

  const profile = await resolveProfileRecipient(adminSupabase, input.userId);
  if (!profile.email) {
    return {
      sent: false,
      accepted: false,
      skipped: true,
      errorCode: "NO_RECIPIENT",
    };
  }

  const siteUrl = deps.siteUrl ?? getEmailConfig().siteUrl;
  const rendered = buildFeedbackStatusUpdateEmail({
    feedbackId: input.feedbackId,
    reportNumber: input.reportNumber,
    title: input.title,
    previousStatus: input.previousStatus,
    newStatus: input.newStatus,
    siteUrl,
  });

  return sendTransactionalEmail(
    {
      to: profile.email,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      idempotencyKey: `feedback-status:${input.feedbackId}:${input.updatedAt}:${input.newStatus}`,
      category: "feedback_status_update",
      correlationId: input.feedbackId,
    },
    deps
  );
}

export async function sendAdminFeedbackReplyEmail(
  adminSupabase: SupabaseClient<Database>,
  input: {
    replyId: string;
    feedbackId: string;
    reportNumber?: number | null;
    userId: string;
    title: string;
    replyBody: string;
  },
  deps: EmailWorkflowDependencies = {}
): Promise<EmailSendResult> {
  const profile = await resolveProfileRecipient(adminSupabase, input.userId);
  if (!profile.email) {
    return {
      sent: false,
      accepted: false,
      skipped: true,
      errorCode: "NO_RECIPIENT",
    };
  }

  const siteUrl = deps.siteUrl ?? getEmailConfig().siteUrl;
  const rendered = buildAdminFeedbackReplyEmail({
    feedbackId: input.feedbackId,
    reportNumber: input.reportNumber,
    title: input.title,
    replyBody: input.replyBody,
    siteUrl,
  });

  return sendTransactionalEmail(
    {
      to: profile.email,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      idempotencyKey: `feedback-reply:${input.replyId}`,
      category: "feedback_admin_reply",
      correlationId: input.feedbackId,
    },
    deps
  );
}

