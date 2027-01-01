/**
 * DevVault — Beta Testing & Admin Console: Phase 3.4 UI & Integration Tests
 *
 * Covers:
 *   1. Eligibility-based visibility (fetchBetaEligibility & canUserAccessBetaFeedback)
 *   2. Form validation (title, description, category, severity)
 *   3. Attachment count (<= 3) and file validation (JPEG/PNG/WebP, <= 4 MB, > 0)
 *   4. Privacy-safe diagnostics preview (collectSafeDiagnostics)
 *   5. Submission workflow, duplicate idempotency key preservation, partial failure
 *      retry (attachments only), and network failure handling
 *   6. Theme & mobile responsiveness contracts (BetaFeedbackModal & Dialog)
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const CYAN = "\x1b[36m";
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";

let passCount = 0;
let failCount = 0;

const ROOT_DIR = path.resolve(__dirname, "..");

function readText(relPath) {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), "utf-8");
}

function it(description, fn) {
  try {
    fn();
    console.log(`  ${GREEN}✓${RESET} ${description}`);
    passCount++;
  } catch (err) {
    console.error(`  ${RED}✗${RESET} ${description}`);
    console.error(`    ${RED}${err && err.stack ? err.message : String(err)}${RESET}`);
    failCount++;
  }
}

async function itAsync(description, fn) {
  try {
    await fn();
    console.log(`  ${GREEN}✓${RESET} ${description}`);
    passCount++;
  } catch (err) {
    console.error(`  ${RED}✗${RESET} ${description}`);
    console.error(`    ${RED}${err && err.stack ? err.message : String(err)}${RESET}`);
    failCount++;
  }
}

const jiti = require("jiti")(ROOT_DIR, {
  alias: {
    "@": path.join(ROOT_DIR, "src"),
    "server-only": path.join(ROOT_DIR, "node_modules/server-only/empty.js"),
  },
  interopDefault: false,
  requireCache: true,
});

const {
  canUserAccessBetaFeedback,
  collectSafeDiagnostics,
  fetchBetaEligibility,
  processAttachmentSelections,
  submitFeedbackWithAttachments,
  validateClientAttachmentFile,
  validateFeedbackForm,
} = jiti("@/lib/beta/feedback-client");

async function main() {
  console.log(`\n${BOLD}${CYAN}DevVault Beta Phase 3.4 UI & Integration Suite${RESET}\n`);

  console.log(`${BOLD}[1] Eligibility-Based Visibility${RESET}`);
  it("allows active beta testers and admins; hides from others and null", () => {
    assert.strictEqual(
      canUserAccessBetaFeedback({ isBetaTester: true, status: "active", isAdmin: false }),
      true
    );
    assert.strictEqual(
      canUserAccessBetaFeedback({ isBetaTester: false, status: null, isAdmin: true }),
      true
    );
    assert.strictEqual(
      canUserAccessBetaFeedback({ isBetaTester: false, status: null, isAdmin: false }),
      false
    );
    assert.strictEqual(
      canUserAccessBetaFeedback({ isBetaTester: false, status: "revoked", isAdmin: false }),
      false
    );
    assert.strictEqual(canUserAccessBetaFeedback(null), false);
  });

  await itAsync("fetchBetaEligibility fails closed on HTTP error and network failure", async () => {
    const errRes = await fetchBetaEligibility(async () =>
      new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 })
    );
    assert.deepStrictEqual(errRes, {
      isBetaTester: false,
      status: null,
      isAdmin: false,
    });

    const netRes = await fetchBetaEligibility(async () => {
      throw new Error("offline");
    });
    assert.deepStrictEqual(netRes, {
      isBetaTester: false,
      status: null,
      isAdmin: false,
    });

    const okRes = await fetchBetaEligibility(async () =>
      new Response(
        JSON.stringify({ isBetaTester: true, status: "active", isAdmin: false }),
        { status: 200 }
      )
    );
    assert.strictEqual(canUserAccessBetaFeedback(okRes), true);
  });

  await itAsync("account switch from eligible User A to ineligible User B aborts stale request and fails closed", async () => {
    const controllerA = new AbortController();
    let resolveA;
    const pendingA = fetchBetaEligibility(
      (_url, init) =>
        new Promise((resolve) => {
          resolveA = resolve;
          init?.signal?.addEventListener("abort", () => {
            resolve(
              new Response(
                JSON.stringify({ isBetaTester: true, status: "active", isAdmin: false }),
                { status: 200 }
              )
            );
          });
        }),
      controllerA.signal
    );

    // Simulate switching to User B before User A's fetch completes
    controllerA.abort();
    const resB = await fetchBetaEligibility(async () =>
      new Response(
        JSON.stringify({ isBetaTester: false, status: null, isAdmin: false }),
        { status: 200 }
      )
    );
    assert.strictEqual(canUserAccessBetaFeedback(resB), false);

    if (resolveA) {
      resolveA(
        new Response(
          JSON.stringify({ isBetaTester: true, status: "active", isAdmin: false }),
          { status: 200 }
        )
      );
    }
    await pendingA;
  });

  console.log(`\n${BOLD}[2] Form & Attachment Validation${RESET}`);
  it("validates title, description, category, and severity constraints", () => {
    const bad = validateFeedbackForm({
      title: "ab",
      description: "short",
      category: "invalid",
      severity: "urgent",
    });
    assert.ok(bad.title);
    assert.ok(bad.description);
    assert.ok(bad.category);
    assert.ok(bad.severity);

    const good = validateFeedbackForm({
      title: "Valid feedback title",
      description: "Detailed steps to reproduce the issue.",
      category: "bug",
      severity: "high",
    });
    assert.deepStrictEqual(good, {});
  });

  it("enforces max 3 attachments, 4 MB limit, non-empty, and JPEG/PNG/WebP only", () => {
    assert.strictEqual(
      validateClientAttachmentFile(
        { name: "a.png", size: 1024, type: "image/png" },
        0
      ).valid,
      true
    );
    assert.strictEqual(
      validateClientAttachmentFile(
        { name: "exact-4mib.png", size: 4 * 1024 * 1024, type: "image/png" },
        0
      ).valid,
      true
    );
    const limitCheck = validateClientAttachmentFile(
      { name: "4th.png", size: 1024, type: "image/png" },
      3
    );
    assert.strictEqual(limitCheck.valid, false);
    assert.strictEqual(
      limitCheck.message,
      "You can attach up to 3 screenshots per report."
    );
    const oversizedCheck = validateClientAttachmentFile(
      { name: "big.png", size: 4 * 1024 * 1024 + 1, type: "image/png" },
      0
    );
    assert.strictEqual(oversizedCheck.valid, false);
    assert.strictEqual(
      oversizedCheck.message,
      "This image is too large. Maximum file size is 4 MB."
    );
    const emptyCheck = validateClientAttachmentFile(
      { name: "empty.png", size: 0, type: "image/png" },
      0
    );
    assert.strictEqual(emptyCheck.valid, false);
    assert.strictEqual(
      emptyCheck.message,
      "This file is empty. Choose a valid image file."
    );
    const svgCheck = validateClientAttachmentFile(
      { name: "bad.svg", size: 500, type: "image/svg+xml" },
      0
    );
    assert.strictEqual(svgCheck.valid, false);
    assert.strictEqual(
      svgCheck.message,
      "This file type isn't supported. Choose a JPEG, PNG, or WebP image."
    );
  });

  it("processAttachmentSelections appends sequentially, handles mixed batches, deduplicates, and enforces max 3", () => {
    const createdUrlsFor = [];
    const mkUrl = (f) => {
      createdUrlsFor.push(f.name);
      return `blob:mock/${f.name}`;
    };

    const jpg = { name: "a.jpg", size: 1759, type: "image/jpeg", lastModified: 1 };
    const webp = { name: "b.webp", size: 34, type: "image/webp", lastModified: 2 };
    const png4m = { name: "c.png", size: 4 * 1024 * 1024, type: "image/png", lastModified: 3 };
    const svg = { name: "bad.svg", size: 69, type: "image/svg+xml", lastModified: 4 };

    const step1 = processAttachmentSelections({
      existingItems: [],
      selectedFiles: [jpg],
      createPreviewUrl: mkUrl,
    });
    assert.strictEqual(step1.addedItems.length, 1);
    assert.strictEqual(step1.errorMessage, null);

    // Mixed batch: invalid SVG before valid WebP still appends WebP
    const step2 = processAttachmentSelections({
      existingItems: step1.addedItems,
      selectedFiles: [svg, webp],
      createPreviewUrl: mkUrl,
    });
    assert.strictEqual(step2.addedItems.length, 1);
    assert.strictEqual(step2.addedItems[0].file.name, "b.webp");
    assert.strictEqual(
      step2.errorMessage,
      "This file type isn't supported. Choose a JPEG, PNG, or WebP image."
    );

    // Duplicate selection rejected without creating preview URL
    const dupStep = processAttachmentSelections({
      existingItems: [...step1.addedItems, ...step2.addedItems],
      selectedFiles: [jpg],
      createPreviewUrl: mkUrl,
    });
    assert.strictEqual(dupStep.addedItems.length, 0);
    assert.strictEqual(dupStep.errorMessage, "This image is already attached.");

    // 3rd valid exact 4 MiB PNG accepted; 4th rejected
    const step3 = processAttachmentSelections({
      existingItems: [...step1.addedItems, ...step2.addedItems],
      selectedFiles: [png4m, { name: "d.png", size: 100, type: "image/png", lastModified: 5 }],
      createPreviewUrl: mkUrl,
    });
    assert.strictEqual(step3.addedItems.length, 1);
    assert.strictEqual(step3.addedItems[0].file.name, "c.png");
    assert.strictEqual(
      step3.errorMessage,
      "You can attach up to 3 screenshots per report."
    );
    assert.deepStrictEqual(createdUrlsFor, ["a.jpg", "b.webp", "c.png"]);
  });

  console.log(`\n${BOLD}[3] Privacy-Safe Diagnostics Preview${RESET}`);
  it("collectSafeDiagnostics includes only the 6 approved fields and strips query/hash", () => {
    const diag = collectSafeDiagnostics({
      appVersion: "1.0.0",
      routeContext: "/library?token=secret#top",
      syncStatus: "synced",
      win: { innerWidth: 360, innerHeight: 780 },
      nav: {
        userAgent: "Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36",
        onLine: true,
      },
    });
    assert.deepStrictEqual(Object.keys(diag).sort(), [
      "appVersion",
      "browserInfo",
      "isOnline",
      "routeContext",
      "syncStatus",
      "viewport",
    ]);
    assert.strictEqual(diag.routeContext, "/library");
    assert.strictEqual(diag.viewport, "360x780");
    assert.strictEqual(diag.browserInfo, "Chrome 131.0.0.0");
  });

  console.log(`\n${BOLD}[4] Submission Workflow, Retries & Partial Failures${RESET}`);
  await itAsync("submits feedback then uploads its attachment (full_success)", async () => {
    const calls = [];
    const file = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    Object.defineProperty(file, "name", { value: "shot.png" });

    const res = await submitFeedbackWithAttachments({
      values: {
        title: "UI alignment",
        description: "Button spacing is tight on mobile.",
        category: "ux",
        severity: "medium",
      },
      diagnostics: collectSafeDiagnostics({
        appVersion: "1.0.0",
        routeContext: "/home",
        syncStatus: "synced",
        win: { innerWidth: 390, innerHeight: 844 },
        nav: { userAgent: "Chrome/131.0", onLine: true },
      }),
      attachments: [
        {
          localId: "att-1",
          file,
          previewUrl: "blob:mock-1",
          status: "pending",
        },
      ],
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
      fetchImpl: async (url) => {
        calls.push(String(url));
        if (url === "/api/feedback") {
          return new Response(
            JSON.stringify({ feedback: { id: "fb-123" }, deduplicated: false }),
            { status: 201 }
          );
        }
        return new Response(
          JSON.stringify({ attachment: { id: "a-1" } }),
          { status: 201 }
        );
      },
    });

    assert.strictEqual(res.outcome, "full_success");
    assert.strictEqual(res.feedbackId, "fb-123");
    assert.strictEqual(res.uploadedCount, 1);
    assert.deepStrictEqual(calls, [
      "/api/feedback",
      "/api/feedback/fb-123/attachments",
    ]);
  });

  await itAsync("sends the person's own category and uploads every screenshot at the same time", async () => {
    let body = null;
    let running = 0;
    let most = 0;
    const attachments = [1, 2, 3].map((n) => {
      const file = new Blob([new Uint8Array([n])], { type: "image/png" });
      Object.defineProperty(file, "name", { value: `${n}.png` });
      return { localId: `p-${n}`, file, previewUrl: `blob:${n}`, status: "pending" };
    });
    const res = await submitFeedbackWithAttachments({
      values: {
        title: "Shortcut idea",
        description: "A key to open the library.",
        category: "other",
        customCategory: "Keyboard shortcuts",
        severity: "low",
      },
      diagnostics: collectSafeDiagnostics({
        appVersion: "1.0.0",
        routeContext: "/home",
        syncStatus: "synced",
        win: { innerWidth: 390, innerHeight: 844 },
        nav: { userAgent: "Chrome/131.0", onLine: true },
      }),
      attachments,
      idempotencyKey: "44444444-4444-4444-8444-444444444444",
      fetchImpl: async (url, init) => {
        if (url === "/api/feedback") {
          body = JSON.parse(init.body);
          return new Response(JSON.stringify({ feedback: { id: "fb-9" } }), { status: 201 });
        }
        most = Math.max(most, ++running);
        await new Promise((resolve) => setTimeout(resolve, 10));
        running--;
        return new Response(JSON.stringify({ attachment: { id: "a" } }), { status: 201 });
      },
    });
    assert.strictEqual(res.uploadedCount, 3);
    assert.strictEqual(most, 3);
    assert.strictEqual(body.category, "other");
    assert.strictEqual(body.customCategory, "Keyboard shortcuts");
  });

  it("remembers a person's own categories without repeats, per person", () => {
    const c = jiti("@/lib/beta/feedback-categories");
    const store = new Map();
    global.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
    let names = c.addSavedCategory([], "  Keyboard   shortcuts ");
    names = c.addSavedCategory(names, "Colours");
    names = c.addSavedCategory(names, "keyboard shortcuts");
    assert.deepStrictEqual(names, ["keyboard shortcuts", "Colours"]);
    c.writeSavedCategories("user-a", names);
    assert.deepStrictEqual(c.readSavedCategories("user-a"), names);
    assert.deepStrictEqual(c.readSavedCategories("user-b"), []);
    assert.strictEqual(c.builtInCategoryNamed("bug"), "bug");
    assert.strictEqual(c.feedbackCategoryLabel("other", "Colours"), "Colours");
    assert.strictEqual(c.feedbackCategoryLabel("bug", "Colours"), "Bug");
    delete global.localStorage;
  });

  await itAsync("handles partial attachment failure and retries only failed screenshots without duplicating feedback", async () => {
    const calls = [];
    const file1 = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    Object.defineProperty(file1, "name", { value: "ok.png" });
    const file2 = new Blob([new Uint8Array([4, 5, 6])], { type: "image/png" });
    Object.defineProperty(file2, "name", { value: "fail.png" });

    const attachments = [
      { localId: "a1", file: file1, previewUrl: "blob:1", status: "pending" },
      { localId: "a2", file: file2, previewUrl: "blob:2", status: "pending" },
    ];

    const first = await submitFeedbackWithAttachments({
      values: {
        title: "Partial upload test",
        description: "Testing partial failure recovery.",
        category: "bug",
        severity: "high",
      },
      diagnostics: collectSafeDiagnostics({
        appVersion: "1.0.0",
        routeContext: "/library",
        syncStatus: "synced",
        win: { innerWidth: 1440, innerHeight: 900 },
        nav: { userAgent: "Chrome/131.0", onLine: true },
      }),
      attachments,
      idempotencyKey: "22222222-2222-4222-8222-222222222222",
      onAttachmentStatus: (id, status) => {
        const target = attachments.find((a) => a.localId === id);
        if (target) target.status = status;
      },
      fetchImpl: async (url) => {
        calls.push(String(url));
        if (url === "/api/feedback") {
          return new Response(
            JSON.stringify({ feedback: { id: "fb-partial" }, deduplicated: false }),
            { status: 201 }
          );
        }
        if (calls.filter((u) => u.includes("/attachments")).length === 2) {
          return new Response(
            JSON.stringify({ message: "Temporary storage error" }),
            { status: 503 }
          );
        }
        return new Response(JSON.stringify({ attachment: { id: "ok" } }), {
          status: 201,
        });
      },
    });

    assert.strictEqual(first.outcome, "partial_success");
    assert.strictEqual(first.feedbackId, "fb-partial");
    assert.strictEqual(first.uploadedCount, 1);
    assert.strictEqual(first.failedAttachments.length, 1);

    // Retry with existingFeedbackId: must NOT call POST /api/feedback again, and must skip uploaded a1
    calls.length = 0;
    const retry = await submitFeedbackWithAttachments({
      values: {
        title: "Partial upload test",
        description: "Testing partial failure recovery.",
        category: "bug",
        severity: "high",
      },
      diagnostics: collectSafeDiagnostics({
        appVersion: "1.0.0",
        routeContext: "/library",
        syncStatus: "synced",
        win: { innerWidth: 1440, innerHeight: 900 },
        nav: { userAgent: "Chrome/131.0", onLine: true },
      }),
      attachments,
      idempotencyKey: "22222222-2222-4222-8222-222222222222",
      existingFeedbackId: first.feedbackId,
      fetchImpl: async (url) => {
        calls.push(String(url));
        return new Response(JSON.stringify({ attachment: { id: "ok2" } }), {
          status: 201,
        });
      },
    });

    assert.strictEqual(retry.outcome, "full_success");
    assert.deepStrictEqual(calls, ["/api/feedback/fb-partial/attachments"]);
  });

  await itAsync("handles network failure on feedback creation and preserves idempotencyKey", async () => {
    const sentBodies = [];
    const res = await submitFeedbackWithAttachments({
      values: {
        title: "Network failure test",
        description: "Simulating dropped network on submit.",
        category: "bug",
        severity: "medium",
      },
      diagnostics: collectSafeDiagnostics({
        appVersion: "1.0.0",
        routeContext: "/home",
        syncStatus: "offline",
        win: { innerWidth: 360, innerHeight: 740 },
        nav: { userAgent: "Firefox/130.0", onLine: false },
      }),
      attachments: [],
      idempotencyKey: "33333333-3333-4333-8333-333333333333",
      fetchImpl: async (_url, init) => {
        sentBodies.push(JSON.parse(String(init.body)));
        throw new Error("net::ERR_INTERNET_DISCONNECTED");
      },
    });

    assert.strictEqual(res.outcome, "error");
    assert.strictEqual(res.errorCode, "NETWORK_ERROR");
    assert.strictEqual(res.feedbackId, null);
    assert.strictEqual(
      sentBodies[0].idempotencyKey,
      "33333333-3333-4333-8333-333333333333"
    );
  });

  console.log(`\n${BOLD}[5] Theme, Accessibility, Lifecycle & Responsive Modal Contracts${RESET}`);
  it("BetaFeedbackModal uses theme-aware tokens, revokes object URLs, and fits 360px viewports", () => {
    const modalSrc = readText("src/components/modals/beta-feedback-modal.tsx");
    assert.ok(modalSrc.includes("URL.revokeObjectURL"));
    assert.ok(modalSrc.includes("Maximum 4 MB per screenshot."));
    assert.ok(modalSrc.includes("bg-background"));
    assert.ok(modalSrc.includes("text-foreground"));
    assert.ok(modalSrc.includes("max-w-lg"));
    assert.ok(modalSrc.includes("feedback-chips") && modalSrc.includes("feedback-segments"));
    assert.ok(modalSrc.includes('addEventListener("drop"'));
    assert.ok(!modalSrc.includes("JSON.stringify(diagnostics"));
    assert.ok(modalSrc.includes("Discard unsaved feedback?"));
  });

  it("BetaFeedbackModal enforces synchronous submit guard, mounted-state guard, and accessible error links", () => {
    const modalSrc = readText("src/components/modals/beta-feedback-modal.tsx");
    assert.ok(modalSrc.includes("isSubmittingRef = useRef(false)"));
    assert.ok(modalSrc.includes("if (isSubmittingRef.current || isSubmitting) return;"));
    assert.ok(modalSrc.includes("isSubmittingRef.current = true;"));
    assert.ok(modalSrc.includes("finally {"));
    assert.ok(modalSrc.includes("isMountedRef = useRef(true)"));
    assert.ok(modalSrc.includes("if (!isMountedRef.current)"));
    assert.ok(modalSrc.includes("aria-invalid={Boolean(fieldErrors.title)}"));
    assert.ok(modalSrc.includes('id="beta-feedback-title-error"'));
    assert.ok(modalSrc.includes("aria-invalid={Boolean(fieldErrors.description)}"));
    assert.ok(modalSrc.includes('id="beta-feedback-description-error"'));
    assert.ok(modalSrc.includes('id="beta-feedback-attachment-error"'));
    assert.ok(modalSrc.includes('aria-live="polite"'));
    assert.ok(modalSrc.includes("bg-destructive/10"));
    assert.ok(modalSrc.includes("onError={() => handlePreviewError(item.localId)}"));
    assert.ok(modalSrc.includes("Couldn&apos;t preview image"));
    assert.ok(modalSrc.includes("attachments.some((item) => item.previewError)"));

    const pageSrc = readText("src/app/page.tsx");
    assert.ok(pageSrc.includes("controller?.abort()"));
    assert.ok(pageSrc.includes("setBetaEligibility(null);"));
  });

  console.log(
    `\n${BOLD}Summary:${RESET} ${GREEN}${passCount} passed${RESET}, ${
      failCount > 0 ? RED : GREEN
    }${failCount} failed${RESET}\n`
  );

  if (failCount > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
