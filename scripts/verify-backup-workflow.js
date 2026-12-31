/**
 * Guards the nightly production backup. It reads files only: no network, no secrets.
 * Run: node scripts/verify-backup-workflow.js
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8").replace(/\r\n/g, "\n");
const workflow = read(".github/workflows/backup.yml");
const backup = read("scripts/backup/backup.sh");
const restore = read("scripts/backup/restore.sh");
const code = (source) => source.replace(/^\s*#.*$/gm, "");

// Pull requests come from anyone, because the repository is public.
const triggers = workflow.slice(workflow.indexOf("\non:"), workflow.indexOf("\npermissions:"));
assert.match(triggers, /schedule:/);
assert.doesNotMatch(triggers, /pull_request|push:|workflow_run|repository_dispatch/);
assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
assert.match(workflow, /environment: production-backup/);
assert.match(workflow, /permissions:\n {2}contents: read\n/);
for (const [, ref] of workflow.matchAll(/uses: \S+@(\S+)/g)) assert.match(ref, /^[0-9a-f]{40}$/, "actions are pinned to a commit");
console.log("PASS  [1] only the schedule or a maintainer can start a backup, and only from main");

const recipient = read("scripts/backup/recipient.txt").trim();
assert.match(recipient, /^age1pq1[a-z0-9]{1900,}$/);
for (const file of fs.readdirSync(path.join(__dirname, "backup"))) {
  assert.doesNotMatch(read(`scripts/backup/${file}`), /AGE-SECRET-KEY/i, `${file} holds no private key`);
}
console.log("PASS  [2] the repository holds the public key only");

const order = ["pg_restore", "row-counts.tsv\" \"$WORK/restored-counts.tsv", "age -R", "put-object", "get-object"].map((s) => code(backup).indexOf(s));
assert.ok(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), "restore check, compare, encrypt, upload, read back");
assert.ok(code(backup).includes('\ncmp -s "$WORK/$archive" "$WORK/readback" || fail '), "the copy in R2 is compared");
assert.match(code(backup), /put-object[^|]*--body "\$WORK\/\$archive"/);
assert.doesNotMatch(code(backup), /s3 rm|delete-object|--delete|set -x|\bcat "?\$WORK/);
console.log("PASS  [3] every archive is restored and encrypted before upload, and R2 files are never deleted");

const guards = [
  "\nPRODUCTION_REF=jjzwpydspnhpoxhckeko\n",
  '\ncase "$TARGET_DB_URL" in *"$PRODUCTION_REF"*) fail ',
  '\n[ "$(db -A -t -c "SELECT (SELECT count(*) FROM auth.users)',
  ')" = 0 ] \\\n  || fail "the target is not empty."',
  "\necho 'BEGIN;",
].map((line) => code(restore).replace("\n{\n  echo", "\necho").indexOf(line));
assert.ok(guards.every((at, i) => at > 0 && (i === 0 || at > guards[i - 1])), "both guards run before anything is written");
for (const table of ["auth.users", "pg_tables", "storage.buckets", "storage.objects"]) {
  assert.ok(code(restore).slice(guards[2], guards[4]).includes(`FROM ${table}`), `${table} must be empty`);
}
assert.match(code(restore), /\(schema_migrations\|refresh_tokens\|/, "old tokens would clash with new sign-ins");
assert.match(code(restore), /ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL/);
console.log("PASS  [4] a restore refuses production and used projects, and keeps permissions closed");
