/**
 * DevVault — the emails Supabase Auth sends.
 *
 * Supabase fills in the {{ .Name }} parts and escapes them. The finished files
 * are in supabase/templates; rebuild them with:
 *   node scripts/build-auth-emails.js
 *
 * People's names are left out on purpose: anyone can sign up a stranger's
 * address under any "name", and it would arrive under our logo.
 */
import {
  renderButton,
  renderCode,
  renderEmailLayout,
  renderLinkFallback,
  renderNotice,
  renderParagraph,
  renderStrong,
  type EmailPicture,
} from "./layout";

export interface AuthEmailTemplate {
  /** File name, and the name Supabase uses in config.toml. */
  name:
    | "confirmation"
    | "invite"
    | "magic_link"
    | "email_change"
    | "recovery"
    | "reauthentication"
    | "password_changed"
    | "email_changed"
    | "identity_linked"
    | "identity_unlinked";
  /** The row to open under Authentication, Emails, Templates. */
  dashboardName: string;
  subject: string;
  html: string;
}

const LINK = "{{ .ConfirmationURL }}";
const EMAIL = renderStrong("{{ .Email }}");
// Supabase sends the provider in lower case
const PROVIDER = renderStrong('<span style="text-transform:capitalize;">{{ .Provider }}</span>');

const ACCOUNT_REASON = "You got this because something changed on your DevVault account.";

export function buildAuthEmailTemplates(siteUrl = "https://devvault.site"): AuthEmailTemplate[] {
  const layout = (params: { picture: EmailPicture; pictureAlt: string; preheader: string; heading: string; body: string[]; reason: string }) =>
    renderEmailLayout({
      picture: params.picture,
      pictureAlt: params.pictureAlt,
      preheader: params.preheader,
      heading: params.heading,
      reason: params.reason,
      bodyHtml: params.body.join(""),
      siteUrl,
      assetBase: `${siteUrl}/email`,
    });

  return [
    {
      name: "confirmation",
      dashboardName: "Confirm sign up",
      subject: "Confirm your email for DevVault",
      html: layout({
        picture: "verify-email",
        pictureAlt: "The DevVault door opens on a sealed envelope",
        preheader: "One tap and your vault is ready.",
        heading: "Confirm your email",
        body: [
          renderParagraph(`You're one step from your vault. Confirm that ${EMAIL} is yours and we'll finish setting up your account.`),
          renderButton("Confirm email", LINK),
          renderLinkFallback(LINK),
          renderNotice("Didn't sign up for DevVault? Ignore this email and the address stays unconfirmed."),
        ],
        reason: "You got this because this address was used to sign up for DevVault.",
      }),
    },
    {
      name: "invite",
      dashboardName: "Invite user",
      subject: "You're invited to DevVault",
      html: layout({
        picture: "invitation",
        pictureAlt: "The DevVault door opens on a beta ticket",
        preheader: "Your place in the vault is waiting.",
        heading: "You're invited to DevVault",
        body: [
          renderParagraph("DevVault keeps the articles, repos, videos and notes you want to find again, all in one place."),
          renderParagraph(`This invitation is for ${EMAIL}. Accept it to open your account.`),
          renderButton("Accept invitation", LINK),
          renderLinkFallback(LINK),
          renderNotice("Weren't expecting this? Ignore this email and nothing else happens."),
        ],
        reason: "You got this because someone at DevVault invited this address.",
      }),
    },
    {
      name: "magic_link",
      dashboardName: "Magic link or OTP",
      subject: "Your DevVault sign-in link",
      html: layout({
        picture: "magic-link",
        pictureAlt: "The DevVault door opens on two links joining",
        preheader: "Sign in without a password.",
        heading: "Your sign-in link",
        body: [
          renderParagraph(`Use this link to sign in to DevVault as ${EMAIL}. No password needed.`),
          renderButton("Sign in to DevVault", LINK),
          renderParagraph("Open it in the same browser you asked from. It works once and expires soon."),
          renderLinkFallback(LINK),
          renderNotice("Didn't ask to sign in? Ignore this email, and don't forward it: anyone with the link could open your vault."),
        ],
        reason: "You got this because a sign-in link was requested for this address.",
      }),
    },
    {
      name: "email_change",
      dashboardName: "Change email address",
      subject: "Confirm your DevVault email change",
      html: layout({
        picture: "change-email",
        pictureAlt: "The DevVault door opens on one address replacing another",
        preheader: "Confirm the change to your sign-in address.",
        heading: "Confirm your email change",
        body: [
          renderParagraph(`You asked to change your DevVault email from ${EMAIL} to ${renderStrong("{{ .NewEmail }}")}.`),
          renderButton("Confirm change", LINK),
          renderLinkFallback(LINK),
          renderNotice("Didn't ask for this? Don't use the link. Sign in and change your password, in case someone else has it."),
        ],
        reason: "You got this because an email change was requested on a DevVault account.",
      }),
    },
    {
      name: "recovery",
      dashboardName: "Reset password",
      subject: "Reset your DevVault password",
      html: layout({
        picture: "reset-password",
        pictureAlt: "The DevVault door opens on a new key",
        preheader: "Choose a new password for your vault.",
        heading: "Reset your password",
        body: [
          renderParagraph(`Someone asked to reset the password for ${EMAIL}. If that was you, choose a new one here.`),
          renderButton("Choose a new password", LINK),
          renderParagraph("Open it in the same browser you asked from. It works once and expires soon."),
          renderLinkFallback(LINK),
          renderNotice("Didn't ask for this? Ignore this email and your password stays the same."),
        ],
        reason: "You got this because a password reset was requested for this address.",
      }),
    },
    {
      name: "reauthentication",
      dashboardName: "Reauthentication",
      subject: "Your DevVault security code",
      html: layout({
        picture: "security-code",
        pictureAlt: "The DevVault door opens on a six-digit code",
        preheader: "Enter this code to confirm it's you.",
        heading: "Confirm it's you",
        body: [
          renderParagraph("Enter this code in DevVault to finish the change you started."),
          renderCode("{{ .Token }}"),
          renderParagraph("It works once and expires soon."),
          renderNotice("Never share this code. We won't ask you for it. If you didn't start a change, sign in and choose a new password."),
        ],
        reason: "You got this because a security check was requested on your DevVault account.",
      }),
    },
    // The rest are warnings. They are sent after the change, so there is nothing to confirm.
    {
      name: "password_changed",
      dashboardName: "Password changed",
      subject: "Your DevVault password was changed",
      html: layout({
        picture: "password-changed",
        pictureAlt: "The DevVault door opens on a padlock snapping shut",
        preheader: "If this was you, there's nothing to do.",
        heading: "Your password was changed",
        body: [
          renderParagraph(`The password for ${EMAIL} was just changed. If that was you, there's nothing to do.`),
          renderParagraph(`${renderStrong("Wasn't you?")} Someone else may be in your account. Open DevVault, choose "Forgot password?" on the sign-in screen, and set a new one now.`),
          renderButton("Open DevVault", siteUrl),
          renderNotice("Use a password you don't use anywhere else. We won't ever ask you for it by email."),
        ],
        reason: ACCOUNT_REASON,
      }),
    },
    {
      name: "email_changed",
      dashboardName: "Email address changed",
      subject: "Your DevVault email was changed",
      html: layout({
        picture: "change-email",
        pictureAlt: "The DevVault door opens on one address replacing another",
        preheader: "If this was you, there's nothing to do.",
        heading: "Your email was changed",
        body: [
          renderParagraph(`Your DevVault account now uses ${EMAIL} instead of ${renderStrong("{{ .OldEmail }}")}. If you made this change, there's nothing to do.`),
          renderParagraph(`${renderStrong("Wasn't you?")} Someone else may be in your account. Open DevVault now, with GitHub or Google if you've linked one, and check it.`),
          renderButton("Open DevVault", siteUrl),
          renderNotice("Change the password on your email account too, in case someone else has been reading it."),
        ],
        reason: ACCOUNT_REASON,
      }),
    },
    {
      name: "identity_linked",
      dashboardName: "Sign-in method linked",
      subject: "A new way to sign in was added to DevVault",
      html: layout({
        picture: "magic-link",
        pictureAlt: "The DevVault door opens on two links joining",
        preheader: "If this was you, there's nothing to do.",
        heading: "New sign-in method added",
        body: [
          renderParagraph(`You can now sign in to DevVault as ${EMAIL} with ${PROVIDER}. If you added it, there's nothing to do.`),
          renderParagraph(`${renderStrong("Wasn't you?")} Someone else may be in your account. Open DevVault, choose "Forgot password?" on the sign-in screen, and set a new one now.`),
          renderButton("Open DevVault", siteUrl),
          renderNotice("You can see the sign-in methods on your account in Settings."),
        ],
        reason: ACCOUNT_REASON,
      }),
    },
    {
      name: "identity_unlinked",
      dashboardName: "Sign-in method removed",
      subject: "A way to sign in was removed from DevVault",
      html: layout({
        picture: "sign-in-removed",
        pictureAlt: "The DevVault door opens on a link coming apart",
        preheader: "If this was you, there's nothing to do.",
        heading: "Sign-in method removed",
        body: [
          renderParagraph(`${PROVIDER} can no longer be used to sign in to DevVault as ${EMAIL}. If you removed it, there's nothing to do.`),
          renderParagraph(`${renderStrong("Wasn't you?")} Someone else may be in your account. Open DevVault, choose "Forgot password?" on the sign-in screen, and set a new one now.`),
          renderButton("Open DevVault", siteUrl),
          renderNotice("You can see the sign-in methods on your account in Settings."),
        ],
        reason: ACCOUNT_REASON,
      }),
    },
  ];
}
