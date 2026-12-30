/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * DevVault — Admin Console V2 Remediation Verification Suite
 *
 * Covers:
 *  - Section A/B: 20261229000000 atomic save_admin_plan_limits RPC & transition history SQL
 *  - Section C: Feedback triage "All statuses" advance, filtered queue, network failure,
 *               reverse-order Undo with updated_at refresh, failed Undo retention,
 *               empty queue Undo visibility, and detail refresh
 *  - Section D: Mobile nav close on link click, System theme persistence, menu focus/Escape,
 *               Operations wrapping, Users keyboard selection button
 *  - Section E: Replay "Other" grouping, UsersOrbit UTC calendar date, ProjectMap scroll
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const jitiFactory = require("jiti");

const ROOT = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const jiti = jitiFactory(__filename, {
  alias: { "@": path.join(ROOT, "src") },
});
const triageState = jiti(path.join(ROOT, "src/components/admin/feedback-triage-state.ts"));

function run() {
  console.log("\nDevVault Admin Console V2 — Remediation Verification Suite\n");

  // [1] 20261229000000 migration: status history table, trigger, coverage start, atomic RPC
  const remSql = read("supabase/migrations/20261229000000_create_admin_remediation_rpcs.sql");
  assert.match(remSql, /CREATE TABLE IF NOT EXISTS public\.beta_feedback_status_history/);
  assert.match(remSql, /REVOKE ALL ON TABLE public\.beta_feedback_status_history FROM PUBLIC, anon, authenticated/);
  assert.match(remSql, /GRANT ALL ON TABLE public\.beta_feedback_status_history TO service_role/);
  assert.match(remSql, /trg_beta_feedback_status_history/);
  assert.match(remSql, /admin_feedback_history_coverage/);
  assert.match(remSql, /openReportsCoverageStart/);
  assert.match(remSql, /openReportsPartial/);
  assert.match(remSql, /CREATE OR REPLACE FUNCTION public\.save_admin_plan_limits/);
  assert.match(remSql, /GRANT EXECUTE ON FUNCTION public\.save_admin_plan_limits.*TO service_role/);
  console.log("  ✓ [1] Remediation migration defines status history, trigger, coverage, and atomic plan-limits RPC");

  // [2] Section C: Exercise actual production triage/undo state helpers + source contracts
  const fbPage = read("src/app/admin/feedback/page.tsx");
  const deckSrc = read("src/components/admin/feedback-triage-deck.tsx");
  const stateSrc = read("src/components/admin/feedback-triage-state.ts");
  assert.match(fbPage, /detailReqSeqRef/);
  assert.match(fbPage, /selectedIdRef/);
  assert.match(fbPage, /loadDetailById\(item\.id\)/);
  assert.match(fbPage, /loadDetailById\(entry\.id\)/);
  assert.match(fbPage, /Network error while updating feedback/);
  assert.match(fbPage, /Network error while undoing triage/);
  assert.match(deckSrc, /applyTriageSuccess/);
  assert.match(deckSrc, /applyUndoResult/);
  assert.match(deckSrc, /buildOrderedTriageDeck/);
  assert.match(stateSrc, /entry\.id === targetId \? \{ \.\.\.entry, updatedAt: res\.updatedAt! \} : entry/);
  assert.match(deckSrc, /if \(!topCard\)[\s\S]*undoStack\.length > 0/);

  const items = [
    { id: "fb1", title: "First", status: "new", updated_at: "t0" },
    { id: "fb2", title: "Second", status: "new", updated_at: "t0" },
  ];
  let triagedInPass = [];
  let undoStack = [];

  // Triage fb1 -> triaged (t1) using actual production helper
  ({ triagedInPass, undoStack } = triageState.applyTriageSuccess(
    triagedInPass,
    undoStack,
    items[0],
    "triaged",
    "t1"
  ));
  const afterFirst = triageState.buildOrderedTriageDeck(items, [], triagedInPass);
  assert.equal(afterFirst[0].id, "fb2", "All-statuses triage must advance past fb1");

  // Consecutive action token on fb1
  ({ triagedInPass, undoStack } = triageState.applyTriageSuccess(
    triagedInPass,
    undoStack,
    { id: "fb1", title: "First", status: "triaged" },
    "in_progress",
    "t2"
  ));

  // Failed Undo retains undoStack
  ({ triagedInPass, undoStack } = triageState.applyUndoResult(
    triagedInPass,
    undoStack,
    "fb1",
    { ok: false }
  ));
  assert.equal(undoStack.length, 2, "Failed Undo must retain undoStack");

  // Successful Undo #1 returns updatedAt "t3" and refreshes remaining fb1 token
  ({ triagedInPass, undoStack } = triageState.applyUndoResult(
    triagedInPass,
    undoStack,
    "fb1",
    { ok: true, updatedAt: "t3" }
  ));
  assert.equal(undoStack.length, 1);
  assert.equal(undoStack[0].updatedAt, "t3", "Remaining undo token for fb1 must get new updatedAt");
  const afterUndo = triageState.buildOrderedTriageDeck(items, [], triagedInPass);
  assert.equal(afterUndo[0].id, "fb1", "Undone card must return to queue");
  console.log("  ✓ [2] Production feedback triage state helpers, detail refresh, and reverse-order Undo verified");

  // [3] Section D: Shell mobile close, System theme persistence, focus/Escape, Operations wrap, Users button
  const shellSrc = read("src/components/admin/admin-shell.tsx");
  const layoutSrc = read("src/app/layout.tsx");
  const opsPage = read("src/app/admin/operations/page.tsx");
  const usersPage = read("src/app/admin/users/page.tsx");
  assert.match(shellSrc, /onClick=\{\(\) => setMobileOpen\(false\)\}/);
  assert.match(shellSrc, /localStorage\.setItem\("devvault-theme", mode\)/);
  assert.match(shellSrc, /const pressed = themeMode === m/);
  assert.match(shellSrc, /e\.key === "Escape"[\s\S]*meTriggerRef\.current\?\.focus\(\)/);
  assert.match(layoutSrc, /mode === 'system'/);
  assert.match(opsPage, /className="v2-seg flex-wrap"/);
  assert.match(usersPage, /<button[\s\S]*onClick=\{\(\) => setSelectedUserId\(u\.id\)\}/);
  console.log("  ✓ [3] Shell mobile nav, System theme persistence, menu focus/Escape, Operations wrap, and Users button verified");

  // [4] Section E: Replay "Other" grouping, UsersOrbit UTC calendar date, ProjectMap scroll
  const replaySrc = read("src/components/admin/overview-replay.tsx");
  const orbitSrc = read("src/components/admin/users-orbit.tsx");
  const mapSrc = read("src/components/admin/project-map-view.tsx");
  assert.match(replaySrc, /hasOtherPlatform && !basePlatSet\.has\("Other"\)/);
  assert.match(replaySrc, /hasOtherCategory && !baseCatSet\.has\("Other"\)/);
  assert.match(replaySrc, /historyStatus === "error"/);
  assert.match(replaySrc, /history\?\.openReportsPartial/);
  assert.match(replaySrc, /openReportsCoverageStart/);
  assert.match(orbitSrc, /activityUtcDay === todayUtcDay/);
  assert.match(mapSrc, /overflow-x-auto/);

  const pageSrc = read("src/app/page.tsx");
  const appShellSrc = read("src/components/layout/app-shell.tsx");
  const vitalsSrc = read("src/components/shared/web-vitals-reporter.tsx");
  const authServiceSrc = read("src/services/auth-service.ts");
  assert.match(pageSrc, /matchMedia\("\(prefers-color-scheme: dark\)"\)/);
  assert.match(pageSrc, /effectivePref\s*!==\s*"system"/);
  assert.match(appShellSrc, /matchMedia\("\(prefers-color-scheme: dark\)"\)/);
  assert.match(appShellSrc, /effectivePref\s*!==\s*"system"/);
  assert.match(deckSrc, /onPointerCancel=\{handlePointerCancel\}/);
  assert.match(deckSrc, /onPointerUp=\{handlePointerEnd\}/);
  assert.match(deckSrc, /handlePointerCancel[\s\S]*applyPointerCancel/);
  assert.match(deckSrc, /handlePointerEnd[\s\S]*applyPointerRelease/);
  assert.ok(!/handlePointerCancel[\s\S]*?commitAction/.test(deckSrc.split("const handlePointerEnd")[0]), "handlePointerCancel must never call commitAction");

  // Behavioral test: active qualifying drag (dx = 220 > 110) on pointercancel vs pointerup
  const activeSession = { pointerId: 1, startX: 100, startY: 100, lastX: 320, lastT: 1000, vx: 0 };
  let cancelTriageCalls = 0;
  const cancelOutcome = triageState.applyPointerCancel(activeSession, 1);
  if (cancelOutcome.action) cancelTriageCalls += 1;
  assert.equal(cancelOutcome.pointer, null, "pointercancel must clear active pointer state");
  assert.deepEqual(cancelOutcome.drag, triageState.resetPointerDrag(), "pointercancel must reset drag state");
  assert.equal(cancelOutcome.action ?? null, null, "pointercancel must not produce an action");
  assert.equal(cancelTriageCalls, 0, "pointercancel must never invoke triage callback");

  const releaseOutcome = triageState.applyPointerRelease(activeSession, 1, 320, 100);
  assert.equal(releaseOutcome.pointer, null, "pointerup must clear active pointer state");
  assert.equal(releaseOutcome.action, "triaged", "qualifying pointerup drag must invoke expected triage action");
  assert.match(deckSrc, /actionInFlightRef/);
  assert.match(deckSrc, /laterTimerRef/);
  assert.match(deckSrc, /clearTimeout\(laterTimerRef\.current\)/);
  assert.match(deckSrc, /if \(saving \|\| !topCard \|\| actionInFlightRef\.current\) return;/);
  assert.match(deckSrc, /if \(!topCard \|\| saving \|\| actionInFlightRef\.current\) return;/);
  assert.match(deckSrc, /finally \{[\s\S]*actionInFlightRef\.current = false;/);
  assert.match(vitalsSrc, /from "web-vitals"/);
  assert.match(vitalsSrc, /onCLS\(sendMetric/);
  assert.match(vitalsSrc, /sampleKey:/);
  assert.match(vitalsSrc, /onINP\(sendMetric\)/);
  assert.match(authServiceSrc, /emailRedirectTo/);
  assert.match(authServiceSrc, /http:\/\/localhost:3000/);
  console.log("  ✓ [4] Replay Other grouping, coverage caveat, System OS listener, web-vitals, pointerCancel, and auth redirect verified\n");
}

run();
