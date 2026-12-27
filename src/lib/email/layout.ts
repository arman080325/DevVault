/**
 * DevVault — the shared look of every email.
 *
 * Used by the Resend templates (templates.ts) and by the Supabase Auth
 * templates (auth-templates.ts), so both arrive as one brand.
 *
 * Pictures live in public/email and load from the deployed site. An email must
 * still make sense without them: every fact and link is real text.
 */

export function escapeHtml(raw: string | null | undefined): string {
  if (!raw) return "";
  return String(raw)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const PRODUCTION_ORIGIN = "https://devvault.site";

/** Inboxes can't reach localhost, so emails sent from there borrow the live pictures. */
export function resolveEmailAssetBase(siteUrl: string): string {
  try {
    const parsed = new URL(siteUrl);
    if (parsed.protocol === "https:") return `${parsed.origin}/email`;
  } catch {
    // Fall through to the live site
  }
  return `${PRODUCTION_ORIGIN}/email`;
}

export type EmailPicture =
  | "verify-email"
  | "reset-password"
  | "magic-link"
  | "change-email"
  | "security-code"
  | "password-changed"
  | "sign-in-removed"
  | "invitation"
  | "feedback-received"
  | "feedback-new"
  | "feedback-reply"
  | "feedback-status-new"
  | "feedback-status-triaged"
  | "feedback-status-in-progress"
  | "feedback-status-resolved"
  | "feedback-status-wont-fix";

const SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const SERIF = "Georgia,'Times New Roman',serif";
const MONO = "Menlo,Consolas,'Courier New',monospace";

/** Takes HTML. Escape anything that did not come from this codebase. */
export function renderParagraph(html: string): string {
  return `
              <p class="dv-text" style="margin:0 0 16px;font-family:${SANS};font-size:16px;line-height:1.6;color:#4A4139;">${html}</p>`;
}

export function renderStrong(value: string): string {
  return `<strong class="dv-ink" style="font-weight:600;color:#29241F;word-break:break-word;">${value}</strong>`;
}

/** Square on the hinge side and round on the other, like the door in the logo. */
export function renderButton(label: string, href: string): string {
  return `
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" class="dv-button" style="margin:26px 0 24px;border-collapse:separate;">
                <tr>
                  <td align="center" bgcolor="#B94F37" style="background-color:#B94F37;border-radius:7px 25px 25px 7px;">
                    <a href="${href}" target="_blank" rel="noopener noreferrer" class="dv-button-link" style="display:block;padding:15px 30px 15px 24px;font-family:${SANS};font-size:16px;line-height:20px;font-weight:600;color:#FFFFFF;text-decoration:none;border-radius:7px 25px 25px 7px;">${escapeHtml(label)}</a>
                  </td>
                </tr>
              </table>`;
}

/** The whole address, for when a button is blocked or the email is read elsewhere. */
export function renderLinkFallback(href: string): string {
  return `
              <p class="dv-muted" style="margin:0 0 20px;font-family:${SANS};font-size:13px;line-height:1.55;color:#6B6156;">If the button doesn't work, copy this address into your browser:<br /><a href="${href}" class="dv-link" style="color:#A3432D;text-decoration:underline;word-break:break-all;">${href}</a></p>`;
}

export function renderCode(code: string): string {
  return `
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0;">
                <tr>
                  <td align="center" class="dv-panel" bgcolor="#F1E8D8" style="padding:22px 12px;background-color:#F1E8D8;border-radius:7px 25px 25px 7px;">
                    <span class="dv-ink dv-code" style="font-family:${MONO};font-size:34px;line-height:42px;font-weight:700;letter-spacing:6px;color:#29241F;">${code}</span>
                  </td>
                </tr>
              </table>`;
}

export function renderDetails(rows: Array<{ label: string; value: string }>): string {
  const items = rows
    .map(
      (row) => `
                <tr>
                  <td class="dv-muted dv-rule" valign="top" width="112" style="width:112px;padding:11px 12px 11px 0;border-top:1px solid #E6DCCB;font-family:${SANS};font-size:14px;line-height:1.45;color:#6B6156;">${escapeHtml(row.label)}</td>
                  <td class="dv-ink dv-rule" valign="top" style="padding:11px 0;border-top:1px solid #E6DCCB;font-family:${SANS};font-size:14px;line-height:1.45;font-weight:600;color:#29241F;word-break:break-word;">${escapeHtml(row.value)}</td>
                </tr>`
    )
    .join("");
  return `
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0;">${items}
              </table>`;
}

/** Someone's own words, in the speech bubble from the picture above them. */
export function renderMessage(text: string): string {
  return `
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0;">
                <tr>
                  <td class="dv-panel dv-ink" bgcolor="#F1E8D8" style="padding:18px 20px;background-color:#F1E8D8;border-radius:20px 20px 20px 4px;font-family:${SANS};font-size:16px;line-height:1.6;color:#29241F;word-break:break-word;">${escapeHtml(text).replace(/\r\n|\r|\n/g, "<br />")}</td>
                </tr>
              </table>`;
}

/** What to do if the email was not expected. Takes HTML, like renderParagraph. */
export function renderNotice(html: string): string {
  return `
              <p class="dv-muted dv-rule" style="margin:24px 0 0;padding:18px 0 0;border-top:1px solid #E6DCCB;font-family:${SANS};font-size:14px;line-height:1.55;color:#6B6156;">${html}</p>`;
}

const STYLES = `
    :root { color-scheme: light dark; supported-color-schemes: light dark; }
    body { margin: 0; padding: 0; -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
    img { border: 0; -ms-interpolation-mode: bicubic; }
    .dv-button-link:hover { background-color: #A3432D !important; }
    @media (max-width: 480px) {
      .dv-page { padding: 18px 10px 26px !important; }
      .dv-body { padding: 26px 22px 28px !important; }
      .dv-title { font-size: 27px !important; }
      .dv-button { width: 100% !important; }
      .dv-code { font-size: 29px !important; letter-spacing: 4px !important; }
    }
    @media (prefers-color-scheme: dark) {
      .dv-bg, .dv-page { background-color: #191613 !important; }
      .dv-card { background-color: #24201C !important; border-color: #3B342D !important; }
      .dv-panel { background-color: #342D26 !important; }
      .dv-rule { border-color: #3B342D !important; }
      .dv-title, .dv-ink { color: #F5EEE2 !important; }
      .dv-text { color: #D6CBBC !important; }
      .dv-muted { color: #AFA291 !important; }
      .dv-link { color: #EE9A7F !important; }
    }`;

export function renderEmailLayout(params: {
  picture: EmailPicture;
  /** Shown in place of the picture when the inbox blocks images. */
  pictureAlt: string;
  preheader: string;
  heading: string;
  bodyHtml: string;
  siteUrl: string;
  assetBase: string;
  /** Why this person got the email. */
  reason: string;
}): string {
  const { assetBase, picture } = params;
  // Same colour as the wall in the picture, so there is no flash while it loads
  const wall = /^(feedback|invitation)/.test(picture) ? "#E8DAC2" : "#29241F";
  const altColour = wall === "#29241F" ? "#F5EEE2" : "#29241F";
  // Keeps the inbox preview from running on into the body text
  const padding = "&#847;&zwnj;&nbsp;".repeat(60);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="color-scheme" content="light dark" />
  <meta name="supported-color-schemes" content="light dark" />
  <meta name="format-detection" content="telephone=no,date=no,address=no,email=no,url=no" />
  <title>${escapeHtml(params.heading)}</title>
  <style>${STYLES}
  </style>
</head>
<body class="dv-bg" style="margin:0;padding:0;background-color:#F5F1E9;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;">${escapeHtml(params.preheader)}${padding}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="dv-bg" bgcolor="#F5F1E9" style="background-color:#F5F1E9;">
    <tr>
      <td align="center" class="dv-page" style="padding:30px 16px 40px;">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;">
          <tr>
            <td style="padding:0 4px 18px;">
              <a href="${escapeHtml(params.siteUrl)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">
                <img src="${assetBase}/logo.png" width="38" height="38" alt="" style="display:inline-block;vertical-align:middle;width:38px;height:38px;border:0;" />
                <span class="dv-ink" style="display:inline-block;vertical-align:middle;padding-left:8px;font-family:${SERIF};font-size:21px;line-height:38px;font-weight:700;color:#29241F;">DevVault</span>
              </a>
            </td>
          </tr>
          <tr>
            <td class="dv-card" bgcolor="#FFFCF6" style="background-color:#FFFCF6;border:1px solid #E6DCCB;border-radius:18px;overflow:hidden;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="center" bgcolor="${wall}" style="background-color:${wall};border-radius:17px 17px 0 0;font-size:0;line-height:0;">
                    <picture>
                      <source media="(prefers-reduced-motion: reduce)" srcset="${assetBase}/${picture}-still.png" />
                      <img src="${assetBase}/${picture}.gif" width="598" alt="${escapeHtml(params.pictureAlt)}" style="display:block;width:100%;max-width:598px;height:auto;border:0;border-radius:17px 17px 0 0;font-family:${SERIF};font-size:16px;line-height:44px;color:${altColour};" />
                    </picture>
                  </td>
                </tr>
                <tr>
                  <td class="dv-body" style="padding:34px 40px 36px;">
              <h1 class="dv-title" style="margin:0 0 14px;font-family:${SERIF};font-size:31px;line-height:1.2;font-weight:600;color:#29241F;">${escapeHtml(params.heading)}</h1>${params.bodyHtml}
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td class="dv-muted" style="padding:20px 6px 0;font-family:${SANS};font-size:13px;line-height:1.6;color:#6B6156;">
              ${escapeHtml(params.reason)} Replies to this address aren't read.<br />
              <a href="${escapeHtml(params.siteUrl)}" target="_blank" rel="noopener noreferrer" class="dv-link" style="color:#A3432D;text-decoration:underline;">${escapeHtml(params.siteUrl.replace(/^https?:\/\//, "").replace(/\/$/, ""))}</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}
