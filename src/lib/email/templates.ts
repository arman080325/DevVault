/**
 * DevVault — Branded Responsive Transactional Email Templates
 *
 * The app's own emails, sent through Resend. The shared look is in layout.ts.
 * Every value is escaped, every link is pinned to the site's origin, and every
 * email has a plain-text version.
 */
import {
  escapeHtml,
  renderButton,
  renderDetails,
  renderEmailLayout,
  renderMessage,
  renderNotice,
  renderParagraph,
  renderStrong,
  resolveEmailAssetBase,
  type EmailPicture,
} from "./layout";

export { escapeHtml };

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

/**
 * Resolves a path or URL strictly against the canonical site origin.
 * Rejects javascript:, data:, file:, or foreign-origin redirects.
 */
export function sanitizeEmailUrl(
  rawUrl: string | null | undefined,
  canonicalSiteUrl: string
): string {
  let base: URL;
  try {
    base = new URL(canonicalSiteUrl);
  } catch {
    base = new URL("https://devvault.site");
  }
  if (!rawUrl) return base.origin;
  try {
    const resolved = rawUrl.startsWith("/")
      ? new URL(rawUrl, base.origin)
      : new URL(rawUrl);
    if (
      (resolved.protocol === "https:" || resolved.protocol === "http:") &&
      resolved.origin === base.origin
    ) {
      return resolved.toString();
    }
  } catch {
    // Fall back to canonical origin
  }
  return base.origin;
}

const STATUSES: Record<string, { label: string; heading: string; message: string; picture: EmailPicture; pictureAlt: string }> = {
  new: {
    label: "new",
    heading: "Your report is back in the queue",
    message: "We've moved your report back to new and will look at it again.",
    picture: "feedback-status-new",
    pictureAlt: "Progress: step one of four, new",
  },
  triaged: {
    label: "triaged",
    heading: "We've read your report",
    message: "Your report has been read and sorted. Next, someone picks it up.",
    picture: "feedback-status-triaged",
    pictureAlt: "Progress: step two of four, triaged",
  },
  in_progress: {
    label: "in progress",
    heading: "We're working on it",
    message: "Someone has picked up your report and is working on it now.",
    picture: "feedback-status-in-progress",
    pictureAlt: "Progress: step three of four, in progress",
  },
  resolved: {
    label: "resolved",
    heading: "Your report is resolved",
    message: "Your report is marked resolved. If you still see the problem, send another report from the app.",
    picture: "feedback-status-resolved",
    pictureAlt: "Progress: step four of four, resolved",
  },
  wont_fix: {
    label: "won't fix",
    heading: "We've closed your report",
    message: "We looked at your report and decided not to make this change. Thank you for taking the time to send it.",
    picture: "feedback-status-wont-fix",
    pictureAlt: "Progress: closed without a change",
  },
};

const CATEGORIES: Record<string, string> = { ux: "UX" };

const statusLabel = (status: string) => STATUSES[status]?.label ?? status.replace(/_/g, " ");
const sentenceCase = (value: string) => value.charAt(0).toUpperCase() + value.slice(1).replace(/_/g, " ");
const categoryLabel = (category: string) => CATEGORIES[category] ?? sentenceCase(category);

function formatSubmittedAt(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const text = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(date);
  return `${text} UTC`;
}

const reference = (input: { feedbackId: string; reportNumber?: number | null }) =>
  input.reportNumber ? `#${input.reportNumber} (${input.feedbackId.slice(0, 8)})` : input.feedbackId;

const FEEDBACK_REASON = "You got this because you sent feedback from your DevVault account.";

export function buildBetaInvitationEmail(input: {
  recipientEmail: string;
  recipientName?: string | null;
  cohort?: string | null;
  siteUrl: string;
}): RenderedEmail {
  const signInUrl = sanitizeEmailUrl("/", input.siteUrl);
  const greeting = input.recipientName?.trim()
    ? `Hi ${input.recipientName.trim()},`
    : "Hello,";

  const bodyHtml = [
    renderParagraph(escapeHtml(greeting)),
    renderParagraph(
      "You're in the DevVault beta. You'll see new features early, and you can send us feedback from inside the app."
    ),
    renderParagraph(
      `Sign in or create an account with ${renderStrong(escapeHtml(input.recipientEmail))}. Once that address is verified, your beta access turns on by itself.`
    ),
    input.cohort ? renderDetails([{ label: "Beta cohort", value: input.cohort }]) : "",
    renderButton("Open DevVault", escapeHtml(signInUrl)),
    renderNotice("Weren't expecting this? Ignore this email. Nothing changes unless you sign in with this address."),
  ].join("");

  const text = [
    greeting,
    "",
    "You're in the DevVault beta. You'll see new features early, and you can send us feedback from inside the app.",
    "",
    `Invited account: ${input.recipientEmail}`,
    input.cohort ? `Beta cohort: ${input.cohort}` : null,
    "",
    `Sign in or create an account with ${input.recipientEmail}: ${signInUrl}`,
    "Once that address is verified, your beta access turns on by itself.",
    "",
    "Weren't expecting this? Ignore this email. Nothing changes unless you sign in with this address.",
  ]
    .filter((line): line is string => line !== null)
    .join("\n");

  return {
    subject: "You're invited to the DevVault Beta",
    html: renderEmailLayout({
      picture: "invitation",
      pictureAlt: "The DevVault door opens on a beta ticket",
      preheader: "Your beta access is ready.",
      heading: "Welcome to the DevVault beta",
      bodyHtml,
      siteUrl: signInUrl,
      assetBase: resolveEmailAssetBase(signInUrl),
      reason: "You got this because someone at DevVault invited this address.",
    }),
    text,
  };
}

export function buildFeedbackConfirmationEmail(input: {
  feedbackId: string;
  reportNumber?: number | null;
  title: string;
  category: string;
  severity: string;
  submittedAt: string;
  siteUrl: string;
}): RenderedEmail {
  const appUrl = sanitizeEmailUrl("/", input.siteUrl);
  const refLabel = reference(input);
  const rows = [
    { label: "Title", value: input.title },
    { label: "Reference", value: refLabel },
    { label: "Category", value: categoryLabel(input.category) },
    { label: "Severity", value: sentenceCase(input.severity) },
    { label: "Sent", value: formatSubmittedAt(input.submittedAt) },
  ];
  const next = "We read every report. We'll email you when its status changes or someone replies.";

  return {
    subject: `[DevVault] Feedback received: ${input.title.slice(0, 80)}`,
    html: renderEmailLayout({
      picture: "feedback-received",
      pictureAlt: "Your feedback goes into the vault and the door closes",
      preheader: `Your report ${refLabel} is safely with us.`,
      heading: "We've got your feedback",
      bodyHtml: [
        renderParagraph("Thank you for helping make DevVault better. Your report is safely in the vault."),
        renderDetails(rows),
        renderParagraph(next),
        renderButton("Open DevVault", escapeHtml(appUrl)),
      ].join(""),
      siteUrl: appUrl,
      assetBase: resolveEmailAssetBase(appUrl),
      reason: FEEDBACK_REASON,
    }),
    text: [
      "Thank you for helping make DevVault better. We've got your feedback.",
      "",
      ...rows.map((row) => `${row.label}: ${row.value}`),
      "",
      next,
      "",
      `Open DevVault: ${appUrl}`,
    ].join("\n"),
  };
}

export function buildAdminNewFeedbackEmail(input: {
  feedbackId: string;
  reportNumber?: number | null;
  title: string;
  category: string;
  severity: string;
  submittedAt: string;
  siteUrl: string;
}): RenderedEmail {
  const appUrl = sanitizeEmailUrl("/", input.siteUrl);
  const adminDetailUrl = sanitizeEmailUrl(
    `/admin/feedback?selected=${encodeURIComponent(input.feedbackId)}`,
    input.siteUrl
  );
  const refLabel = reference(input);
  const rows = [
    { label: "Title", value: input.title },
    { label: "Severity", value: sentenceCase(input.severity) },
    { label: "Category", value: categoryLabel(input.category) },
    { label: "Reference", value: refLabel },
    { label: "Sent", value: formatSubmittedAt(input.submittedAt) },
  ];

  return {
    subject: `[DevVault Admin] New ${input.severity} feedback (${categoryLabel(input.category)}): ${input.title.slice(0, 70)}`,
    html: renderEmailLayout({
      picture: "feedback-new",
      pictureAlt: "The DevVault door opens on a new message",
      preheader: `${sentenceCase(input.severity)} severity, ready to triage.`,
      heading: "New beta feedback",
      bodyHtml: [
        renderParagraph("A tester sent a report. It's ready for you to triage."),
        renderDetails(rows),
        renderButton("Review report", escapeHtml(adminDetailUrl)),
        renderNotice("Screenshots and device details stay in the admin console and are never sent by email."),
      ].join(""),
      siteUrl: appUrl,
      assetBase: resolveEmailAssetBase(appUrl),
      reason: "You got this because you're a DevVault admin.",
    }),
    text: [
      "A tester sent a report. It's ready for you to triage.",
      "",
      ...rows.map((row) => `${row.label}: ${row.value}`),
      "",
      `Review report: ${adminDetailUrl}`,
    ].join("\n"),
  };
}

export function buildFeedbackStatusUpdateEmail(input: {
  feedbackId: string;
  reportNumber?: number | null;
  title: string;
  previousStatus: string;
  newStatus: string;
  siteUrl: string;
}): RenderedEmail {
  const appUrl = sanitizeEmailUrl("/", input.siteUrl);
  const refLabel = reference(input);
  const before = statusLabel(input.previousStatus);
  const now = statusLabel(input.newStatus);
  const status = STATUSES[input.newStatus] ?? {
    heading: "Your report has a new status",
    message: `Your report is now marked ${now}.`,
    picture: "feedback-reply" as const,
    pictureAlt: "The DevVault door opens on a message",
  };
  const rows = [
    { label: "Title", value: input.title },
    { label: "Reference", value: refLabel },
    { label: "Status", value: `${sentenceCase(now)} (was ${before})` },
  ];

  return {
    subject: `[DevVault] Feedback status updated to ${now}: ${input.title.slice(0, 70)}`,
    html: renderEmailLayout({
      picture: status.picture,
      pictureAlt: status.pictureAlt,
      preheader: `Report ${refLabel} is now ${now}.`,
      heading: status.heading,
      bodyHtml: [
        renderParagraph(escapeHtml(status.message)),
        renderDetails(rows),
        renderButton("Open DevVault", escapeHtml(appUrl)),
      ].join(""),
      siteUrl: appUrl,
      assetBase: resolveEmailAssetBase(appUrl),
      reason: FEEDBACK_REASON,
    }),
    text: [
      status.message,
      "",
      `Title: ${input.title}`,
      `Reference: ${refLabel}`,
      `Previous status: ${before}`,
      `New status: ${now}`,
      "",
      `Open DevVault: ${appUrl}`,
    ].join("\n"),
  };
}

export function buildAdminFeedbackReplyEmail(input: {
  feedbackId: string;
  reportNumber?: number | null;
  title: string;
  replyBody: string;
  siteUrl: string;
}): RenderedEmail {
  const appUrl = sanitizeEmailUrl("/", input.siteUrl);
  const refLabel = reference(input);

  return {
    subject: `[DevVault] Reply on your feedback: ${input.title.slice(0, 70)}`,
    html: renderEmailLayout({
      picture: "feedback-reply",
      pictureAlt: "The DevVault door opens on a reply being typed",
      preheader: input.replyBody.replace(/\s+/g, " ").trim().slice(0, 110),
      heading: "You have a reply",
      bodyHtml: [
        renderParagraph(`We answered your report ${renderStrong(escapeHtml(input.title))}.`),
        renderMessage(input.replyBody),
        renderDetails([{ label: "Reference", value: refLabel }]),
        renderButton("Open DevVault", escapeHtml(appUrl)),
      ].join(""),
      siteUrl: appUrl,
      assetBase: resolveEmailAssetBase(appUrl),
      reason: FEEDBACK_REASON,
    }),
    text: [
      "We answered your DevVault feedback report.",
      "",
      `Title: ${input.title}`,
      `Reference: ${refLabel}`,
      "",
      "Reply:",
      input.replyBody,
      "",
      `Open DevVault: ${appUrl}`,
    ].join("\n"),
  };
}
