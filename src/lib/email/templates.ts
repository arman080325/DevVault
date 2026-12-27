/**
 * DevVault — Branded Responsive Transactional Email Templates
 *
 * Uses DevVault's editorial parchment, espresso, and rust palette with zero
 * external asset dependencies, strict HTML escaping, URL validation, and
 * plain-text alternatives for every email.
 */

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export function escapeHtml(raw: string | null | undefined): string {
  if (!raw) return "";
  return String(raw)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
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

function renderInfoBlock(rows: Array<{ label: string; value: string }>): string {
  const items = rows
    .map(
      (r) => `
      <tr>
        <td style="padding:6px 0;font-size:12px;color:#6E655E;width:130px;vertical-align:top;">${escapeHtml(r.label)}</td>
        <td style="padding:6px 0;font-size:13px;color:#1E1915;font-weight:600;">${escapeHtml(r.value)}</td>
      </tr>`
    )
    .join("");

  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0;background-color:#FAF8F4;border:1px solid #E5DDD2;border-radius:10px;padding:14px 16px;">
      ${items}
    </table>`;
}

function renderButton(label: string, href: string): string {
  const safeHref = escapeHtml(href);
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0 10px;">
      <tr>
        <td style="background-color:#B4532A;border-radius:8px;">
          <a href="${safeHref}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:12px 22px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;font-weight:600;color:#FFFFFF;text-decoration:none;">
            ${escapeHtml(label)}
          </a>
        </td>
      </tr>
    </table>`;
}

function renderSecurityNotice(notice: string): string {
  return `
    <p style="margin:18px 0 0;padding:12px 14px;background-color:#F5F1E9;border-left:3px solid #B4532A;border-radius:4px;font-size:12px;line-height:1.5;color:#5A524C;">
      ${escapeHtml(notice)}
    </p>`;
}

/** The logo in the header is a styled table cell, so it shows even when images are blocked. */
function renderEmailLayout(params: {
  preheader: string;
  heading: string;
  bodyHtml: string;
  siteUrl: string;
}): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1.0" />
  <title>${escapeHtml(params.heading)}</title>
</head>
<body style="margin:0;padding:0;background-color:#F5F1E9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1E1915;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(params.preheader)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#F5F1E9;padding:28px 14px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;background-color:#FFFFFF;border:1px solid #E5DDD2;border-radius:14px;overflow:hidden;">
          <tr>
            <td style="padding:22px 28px;border-bottom:1px solid #EFE9DF;background-color:#FAF8F4;">
              <table role="presentation" cellpadding="0" cellspacing="0">
                <tr>
                  <td aria-hidden="true" width="28" height="28" align="center" valign="middle" style="width:28px;height:28px;background-color:#B94F37;border-radius:4px 14px 14px 4px;font-family:Arial,Helvetica,sans-serif;font-size:17px;line-height:28px;font-weight:700;color:#FFFDF8;">V</td>
                  <td valign="middle" style="padding-left:10px;">
                    <span style="font-family:Georgia,'Times New Roman',serif;font-size:20px;font-weight:700;letter-spacing:-0.02em;color:#1E1915;">DevVault</span>
                    <span style="display:inline-block;margin-left:8px;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.08em;color:#B4532A;">Notifications</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <h1 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',serif;font-size:22px;line-height:1.3;font-weight:600;color:#1E1915;">
                ${escapeHtml(params.heading)}
              </h1>
              ${params.bodyHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:18px 28px;border-top:1px solid #EFE9DF;background-color:#FAF8F4;font-size:12px;line-height:1.5;color:#6E655E;">
              <p style="margin:0;">DevVault — Personal Developer Knowledge Vault · <a href="${escapeHtml(params.siteUrl)}" style="color:#B4532A;text-decoration:none;">${escapeHtml(params.siteUrl)}</a></p>
              <p style="margin:4px 0 0;">This is an automated transactional notification. Do not reply to this address.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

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

  const infoRows = [
    { label: "Invited account", value: input.recipientEmail },
    ...(input.cohort ? [{ label: "Beta cohort", value: input.cohort }] : []),
    { label: "Access level", value: "In-app Beta Feedback & Early Features" },
  ];

  const bodyHtml = `
    <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#332C27;">${escapeHtml(greeting)}</p>
    <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#332C27;">
      You have been invited to join the DevVault Beta program. Your account has been enabled for early beta testing and direct in-app feedback submission.
    </p>
    ${renderInfoBlock(infoRows)}
    <p style="margin:0 0 10px;font-size:14px;line-height:1.6;color:#332C27;">
      Sign in or create your DevVault account using <strong>${escapeHtml(input.recipientEmail)}</strong> (with a verified email address) to activate your beta access automatically.
    </p>
    ${renderButton("Open DevVault", signInUrl)}
    ${renderSecurityNotice(
      "If you were not expecting a DevVault beta invitation, you can safely ignore this email. No account changes are made unless you sign in with this verified email address."
    )}`;

  const text = [
    greeting,
    "",
    "You have been invited to join the DevVault Beta program.",
    `Invited account: ${input.recipientEmail}`,
    input.cohort ? `Beta cohort: ${input.cohort}` : null,
    "",
    `Sign in or create your account using ${input.recipientEmail} (verified email required) at: ${signInUrl}`,
    "",
    "Security notice: If you did not expect this invitation, please ignore this email.",
  ]
    .filter((line): line is string => line !== null)
    .join("\n");

  return {
    subject: "You're invited to the DevVault Beta",
    html: renderEmailLayout({
      preheader: "Your DevVault beta access is ready.",
      heading: "Welcome to DevVault Beta",
      bodyHtml,
      siteUrl: signInUrl,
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
  const refLabel = input.reportNumber ? `#${input.reportNumber} (${input.feedbackId.slice(0, 8)})` : input.feedbackId;

  const bodyHtml = `
    <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#332C27;">
      Thank you for helping improve DevVault. We have received your beta feedback report.
    </p>
    ${renderInfoBlock([
      { label: "Title", value: input.title },
      { label: "Reference", value: refLabel },
      { label: "Category", value: input.category },
      { label: "Severity", value: input.severity },
      { label: "Submitted", value: input.submittedAt },
    ])}
    <p style="margin:0 0 10px;font-size:14px;line-height:1.6;color:#332C27;">
      Our team reviews every beta report and will notify you when its status changes or an administrator replies.
    </p>
    ${renderButton("Return to DevVault", appUrl)}`;

  const text = [
    "Thank you for helping improve DevVault. Your beta feedback report has been received.",
    "",
    `Title: ${input.title}`,
    `Reference: ${refLabel}`,
    `Category: ${input.category}`,
    `Severity: ${input.severity}`,
    `Submitted: ${input.submittedAt}`,
    "",
    `Open DevVault: ${appUrl}`,
  ].join("\n");

  return {
    subject: `[DevVault] Feedback received: ${input.title.slice(0, 80)}`,
    html: renderEmailLayout({
      preheader: `Feedback ${refLabel} has been received.`,
      heading: "Feedback received",
      bodyHtml,
      siteUrl: appUrl,
    }),
    text,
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
  const adminDetailUrl = sanitizeEmailUrl(
    `/admin/feedback?selected=${encodeURIComponent(input.feedbackId)}`,
    input.siteUrl
  );
  const refLabel = input.reportNumber ? `#${input.reportNumber} (${input.feedbackId.slice(0, 8)})` : input.feedbackId;

  const bodyHtml = `
    <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#332C27;">
      A new beta feedback report was submitted and is ready for triage in the DevVault Admin Console.
    </p>
    ${renderInfoBlock([
      { label: "Title", value: input.title },
      { label: "Reference", value: refLabel },
      { label: "Category", value: input.category },
      { label: "Severity", value: input.severity },
      { label: "Submitted", value: input.submittedAt },
    ])}
    ${renderButton("Review in Admin Console", adminDetailUrl)}
    ${renderSecurityNotice(
      "For privacy and security, private screenshots and user diagnostics are only accessible inside the authenticated Admin Console."
    )}`;

  const text = [
    "New DevVault beta feedback submitted:",
    "",
    `Title: ${input.title}`,
    `Reference: ${refLabel}`,
    `Category: ${input.category}`,
    `Severity: ${input.severity}`,
    `Submitted: ${input.submittedAt}`,
    "",
    `Review in Admin Console: ${adminDetailUrl}`,
  ].join("\n");

  return {
    subject: `[DevVault Admin] New ${input.severity} ${input.category} feedback: ${input.title.slice(0, 70)}`,
    html: renderEmailLayout({
      preheader: `New ${input.severity} feedback (${refLabel}) awaiting triage.`,
      heading: "New beta feedback report",
      bodyHtml,
      siteUrl: sanitizeEmailUrl("/", input.siteUrl),
    }),
    text,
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
  const refLabel = input.reportNumber ? `#${input.reportNumber} (${input.feedbackId.slice(0, 8)})` : input.feedbackId;

  const bodyHtml = `
    <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#332C27;">
      The status of your DevVault beta feedback report has been updated.
    </p>
    ${renderInfoBlock([
      { label: "Title", value: input.title },
      { label: "Reference", value: refLabel },
      { label: "Previous status", value: input.previousStatus },
      { label: "New status", value: input.newStatus },
    ])}
    ${renderButton("Open DevVault", appUrl)}`;

  const text = [
    "Your DevVault beta feedback status has been updated.",
    "",
    `Title: ${input.title}`,
    `Reference: ${refLabel}`,
    `Previous status: ${input.previousStatus}`,
    `New status: ${input.newStatus}`,
    "",
    `Open DevVault: ${appUrl}`,
  ].join("\n");

  return {
    subject: `[DevVault] Feedback status updated to ${input.newStatus}: ${input.title.slice(0, 70)}`,
    html: renderEmailLayout({
      preheader: `Feedback ${refLabel} is now ${input.newStatus}.`,
      heading: "Feedback status updated",
      bodyHtml,
      siteUrl: appUrl,
    }),
    text,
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
  const refLabel = input.reportNumber ? `#${input.reportNumber} (${input.feedbackId.slice(0, 8)})` : input.feedbackId;

  const bodyHtml = `
    <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#332C27;">
      A DevVault administrator replied to your beta feedback report.
    </p>
    ${renderInfoBlock([
      { label: "Title", value: input.title },
      { label: "Reference", value: refLabel },
    ])}
    <div style="margin:16px 0;padding:14px 16px;background-color:#FAF8F4;border:1px solid #E5DDD2;border-radius:10px;font-size:14px;line-height:1.6;color:#1E1915;white-space:pre-wrap;">${escapeHtml(input.replyBody)}</div>
    ${renderButton("Open DevVault", appUrl)}`;

  const text = [
    "A DevVault administrator replied to your beta feedback report.",
    "",
    `Title: ${input.title}`,
    `Reference: ${refLabel}`,
    "",
    "Reply:",
    input.replyBody,
    "",
    `Open DevVault: ${appUrl}`,
  ].join("\n");

  return {
    subject: `[DevVault] Reply on your feedback: ${input.title.slice(0, 70)}`,
    html: renderEmailLayout({
      preheader: `New administrator reply on feedback ${refLabel}.`,
      heading: "New reply on your feedback",
      bodyHtml,
      siteUrl: appUrl,
    }),
    text,
  };
}
