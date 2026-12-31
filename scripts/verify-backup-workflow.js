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
assert.match(code(backup), /put-object[^|]*--body "\$WORK\/\$archive"/);
assert.doesNotMatch(code(backup), /s3 rm|delete-object|--delete|set -x|\bcat "?\$WORK/);
console.log("PASS  [3] every archive is restored and encrypted before upload, and R2 files are never deleted");

assert.match(code(restore), /PRODUCTION_REF=jjzwpydspnhpoxhckeko/);
assert.match(code(restore), /the target is the production project/);
assert.match(code(restore), /the target is not empty/);
assert.match(code(restore), /ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL/);
console.log("PASS  [4] a restore refuses production and used projects, and keeps permissions closed");
