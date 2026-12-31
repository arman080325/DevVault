# Production backups

Every night at 02:10 India time, the **Production backup** workflow in GitHub Actions:

1. dumps the database with a login that can only read
2. restores the dump into a throwaway database and compares the rows of every table
3. copies the uploaded files (avatars and feedback attachments) and checks their sizes
4. encrypts everything with `scripts/backup/recipient.txt`
5. stores it in the private Cloudflare R2 bucket `devvault-backups`, then downloads it and compares it

If any step fails, nothing counts as a backup and GitHub emails you about the failed run.

Only the private key can open a backup: `C:\Users\ASUS\.config\age\devvault-backup.key` and its two
offline copies. **If all copies are lost, every backup is lost too.** Never put the key in GitHub, R2 or a chat.

## Not included

- Dashboard settings: auth providers, email templates, SMTP and URLs
- Keys in Vercel, Resend, Cloudflare and GitHub
- Supabase Vault (DevVault keeps nothing in it)

## First-time setup

### 1. Create the read-only login

In the Supabase SQL editor, paste `scripts/backup/create-backup-reader.sql`. Replace the password with a
long random one (letters and digits only), run it, and close the tab without saving.

### 2. Create Storage keys

Supabase → Storage → S3 configuration → turn on the S3 connection and create an access key named `github-backup`.

### 3. Add the secrets

GitHub → repository Settings → Environments → **production-backup**. Under *Deployment branches*, allow only
`main`. Then add these environment secrets:

| Secret | Value |
|:--|:--|
| `BACKUP_DB_URL` | `postgresql://backup_reader.jjzwpydspnhpoxhckeko:PASSWORD@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require` |
| `STORAGE_S3_ACCESS_KEY_ID` | From step 2 |
| `STORAGE_S3_SECRET_ACCESS_KEY` | From step 2 |
| `R2_ENDPOINT` | `https://ACCOUNT_ID.r2.cloudflarestorage.com`, without the bucket name |
| `R2_ACCESS_KEY_ID` | The `devvault-backup-uploader` token |
| `R2_SECRET_ACCESS_KEY` | The `devvault-backup-uploader` token |

Check the host in `BACKUP_DB_URL` against Supabase → Connect → **Session pooler**. Port 6543 does not work here.

### 4. Run it once

GitHub → Actions → **Production backup** → Run workflow. Then open one backup, as below, to prove your key works.

## Open a backup

Download the newest file from R2 (`daily/YYYY/MM/`), then in PowerShell:

```powershell
age -d -i $HOME\.config\age\devvault-backup.key -o backup.tar.gz devvault-DATE.tar.gz.age
mkdir opened; tar -xzf backup.tar.gz -C opened
```

The folder holds real member data. Delete it when you are done.

## Restore

Restore into a **new, empty** Supabase project, never over production. `restore.sh` refuses both production
and a project that already holds data. It needs Docker Desktop:

```powershell
docker run --rm -it -v "${PWD}:/work" -v "D:\Projects\DevVault\scripts\backup:/backup:ro" -e TARGET_DB_URL="SESSION_POOLER_URL_OF_THE_NEW_PROJECT" postgres:17 bash /backup/restore.sh /work/opened
```

Then upload the folders in `opened\files` to the buckets with the same names (Supabase → Storage), copy the
dashboard settings, and point the keys in Vercel at the new project. Members keep their accounts and passwords,
but have to sign in again.

## Good to know

- GitHub pauses scheduled workflows in a public repository after 60 days without activity. Any commit keeps it on.
- The backup never deletes old files. Set how long to keep them with a lifecycle rule on the bucket.
