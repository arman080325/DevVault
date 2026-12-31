# Supabase Auth emails

These are built from `src/lib/email/auth-templates.ts`. Change that file, then run:

```bash
node scripts/build-auth-emails.js
```

## Put them live

1. Deploy `public/email` first. Check that https://devvault.site/email/verify-email.gif opens.
2. In Supabase, open **Authentication, Emails, Templates**.
3. Open each row, paste the subject, then replace the whole body with the file.
4. Save, then send yourself one of each.

| Row in Supabase | File | Subject |
|---|---|---|
| Confirm sign up | `confirmation.html` | Confirm your email for DevVault |
| Invite user | `invite.html` | You're invited to DevVault |
| Magic link or OTP | `magic_link.html` | Your DevVault sign-in link |
| Change email address | `email_change.html` | Confirm your DevVault email change |
| Reset password | `recovery.html` | Reset your DevVault password |
| Reauthentication | `reauthentication.html` | Your DevVault security code |

These are in the **Security** part of the same page. Paste the subject and body, turn on the switch, then choose **Save changes**.

| Row in Supabase | File | Subject |
|---|---|---|
| Password changed | `password_changed.html` | Your DevVault password was changed |
| Email address changed | `email_changed.html` | Your DevVault email was changed |
| Sign-in method linked | `identity_linked.html` | A new way to sign in was added to DevVault |
| Sign-in method removed | `identity_unlinked.html` | A way to sign in was removed from DevVault |

Leave the phone and MFA rows off. DevVault uses neither.

Leave every `{{ .Name }}` part as it is. Supabase fills those in.

## Good to know

- Supabase's built-in sender is limited to 2 emails an hour. For real users, add your own sender under **SMTP Settings**. Resend, which already sends the app's emails, works there.
- Turn off link tracking for these emails in the sender you use. Tracking rewrites the links and can break them.
- The app has no sign-in-link or security-code screen yet, so those two emails are ready but nothing sends them today.
