# Email pictures

Files here are served at `https://devvault.site/email/<file>`, which is how an inbox loads them. A folder inside `src` is never served, so pictures kept there would not show up in an email.

| File | Used by |
|---|---|
| `logo.png` | the top of every email |
| `verify-email` | Confirm sign up |
| `reset-password` | Reset password |
| `magic-link` | Magic link, Sign-in method linked |
| `change-email` | Change email address, Email address changed |
| `security-code` | Reauthentication |
| `password-changed` | Password changed |
| `sign-in-removed` | Sign-in method removed |
| `invitation` | Beta invitation, Invite user |
| `feedback-received` | Feedback received |
| `feedback-new` | New feedback, for admins |
| `feedback-reply` | Reply to feedback |
| `feedback-status-*` | Status changes, one picture for each status |

Each name has two files. The `.gif` plays once and stops. The `-still.png` is its last frame, for people who turn motion off.

`vault.gif` is an earlier picture that no email uses.

To draw them again after a logo change (needs Playwright and ffmpeg on your computer):

```bash
node scripts/generate-email-assets.js
```

Sent emails keep loading these addresses, so don't rename or delete a file that has been used. Add a new name instead.
