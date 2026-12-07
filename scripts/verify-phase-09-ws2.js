/**
 * DevVault — Phase 09 Workstream 2 Verification Suite
 * Production Observability, Structured Telemetry & Privacy Redaction (OPS-01)
 *
 * Test classifications:
 *   [Unit]   — Direct execution of observability TS modules via jiti
 *   [Static] — Next.js 15 Sentry config, instrumentation, and error boundary contracts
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

const rootDir = path.resolve(__dirname, "..");
const jiti = require("jiti")(__filename, {
  alias: {
    "@": path.resolve(rootDir, "src"),
  },
  interopDefault: true,
});

function readText(relPath) {
  return fs.readFileSync(path.resolve(rootDir, relPath), "utf-8");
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

async function main() {
  console.log(`\n${BOLD}${CYAN}Phase 09 WS2 — Production Observability & Privacy Verification${RESET}\n`);

  const redaction = jiti(path.resolve(rootDir, "src/lib/observability/redaction.ts"));
  const telemetry = jiti(path.resolve(rootDir, "src/lib/observability/telemetry.ts"));
  const sentryConfig = jiti(path.resolve(rootDir, "src/lib/observability/sentry-config.ts"));
  const metadataErrors = jiti(path.resolve(rootDir, "src/lib/metadata/errors.ts"));

  it("[Unit] Telemetry schema includes required structured fields and enforces metadata allowlist", () => {
    const record = telemetry.buildTelemetryRecord({
      event: "metadata.extraction.succeeded",
      level: "info",
      requestId: "req-abc-123",
      route: "/api/metadata/extract?token=secret",
      operation: "extract",
      errorCode: undefined,
      durationMs: 42.7,
      metadata: {
        provider: "GITHUB",
        notes: "PRIVATE_USER_NOTE_DO_NOT_SEND",
        description: "PRIVATE_DESCRIPTION",
        email: "user@example.com",
        userId: "fc424d2d-aaeb-4121-b0e7-01d715e118ee",
        targetOrigin: "https://github.com/vercel/next.js?access_token=secret123#frag",
      },
    });

    assert.strictEqual(record.event, "metadata.extraction.succeeded");
    assert.strictEqual(record.level, "info");
    assert.ok(typeof record.timestamp === "string" && record.timestamp.includes("T"));
    assert.ok(typeof record.environment === "string" && record.environment.length > 0);
    assert.strictEqual(record.requestId, "req-abc-123");
    assert.strictEqual(record.route, "/api/metadata/extract");
    assert.strictEqual(record.operation, "extract");
    assert.strictEqual(record.durationMs, 43);
    assert.strictEqual(record.metadata.provider, "GITHUB");
    assert.strictEqual(record.metadata.targetOrigin, "https://github.com/vercel/next.js");
    assert.strictEqual(record.metadata.notes, undefined);
    assert.strictEqual(record.metadata.description, undefined);
    assert.strictEqual(record.metadata.email, undefined);
    assert.strictEqual(record.metadata.userId, undefined);
  });

  it("[Unit] Redaction strips Bearer tokens, JWTs, API keys, connection strings, and query strings", () => {
    const fakeJwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123";
    const sample =
      `Authorization: Bearer secret_token_abc ${fakeJwt} ` +
      `postgres://postgres:supersecret@db.host:5432/postgres ` +
      `ghp_1234567890abcdefghijklmnop apikey=mysecretkey123`;

    const redacted = redaction.redactSensitiveString(sample);
    assert.ok(!redacted.includes("secret_token_abc"));
    assert.ok(!redacted.includes("signature123"));
    assert.ok(!redacted.includes("supersecret"));
    assert.ok(!redacted.includes("ghp_1234567890"));
    assert.ok(!redacted.includes("mysecretkey123"));

    const sanitizedUrl = redaction.sanitizeUrlForTelemetry(
      "https://user:pass@example.com/callback?code=oauth_secret&state=xyz#hash"
    );
    assert.strictEqual(sanitizedUrl, "https://example.com/callback");
  });

  it("[Unit] Non-reversible correlation hash never exposes raw user UUIDs", () => {
    const rawUserId = "fc424d2d-aaeb-4121-b0e7-01d715e118ee";
    const hashed = redaction.hashCorrelationId(rawUserId);
    assert.ok(typeof hashed === "string" && hashed.startsWith("h_"));
    assert.ok(!hashed.includes("fc424d2d"));
    assert.strictEqual(hashed, redaction.hashCorrelationId(rawUserId));
    assert.strictEqual(redaction.hashCorrelationId(""), undefined);
  });

  it("[Unit] Expected vs unexpected error classification avoids high-severity exception capture for expected errors", () => {
    const capturedExceptions = [];
    const capturedEvents = [];
    telemetry.setTelemetryTestSink({
      captureEvent: (rec) => capturedEvents.push(rec),
      captureException: (err, ctx) => capturedExceptions.push({ err, ctx }),
    });

    try {
      const invalidErr = new metadataErrors.InvalidURLError("Bad URL");
      const rateErr = new metadataErrors.MetadataError("Too many", "RATE_LIMIT_EXCEEDED", 429);
      const cancelErr = new metadataErrors.CancelledError();

      assert.strictEqual(telemetry.classifyOperationalError(invalidErr).isExpected, true);
      assert.strictEqual(telemetry.classifyOperationalError(rateErr).isExpected, true);
      assert.strictEqual(telemetry.classifyOperationalError(cancelErr).isExpected, true);

      telemetry.captureOperationalException(invalidErr, {
        event: "metadata.request.rejected",
        route: "/api/metadata/extract",
      });
      assert.strictEqual(capturedExceptions.length, 0);

      const unexpected = new Error("Unexpected database driver crash Bearer secret_abc");
      assert.strictEqual(telemetry.classifyOperationalError(unexpected).isExpected, false);

      telemetry.captureOperationalException(unexpected, {
        event: "metadata.server.unexpected_error",
        route: "/api/metadata/extract",
        requestId: "req-500",
      });
      assert.strictEqual(capturedExceptions.length, 1);
      assert.strictEqual(capturedExceptions[0].ctx.level, "error");
      assert.strictEqual(capturedEvents.length, 2);
    } finally {
      telemetry.setTelemetryTestSink(null);
    }
  });

  it("[Unit] Missing/placeholder Sentry DSN disables Sentry and keeps sink inert (no-op)", () => {
    const prevDsn = process.env.SENTRY_DSN;
    const prevPubDsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
    try {
      delete process.env.SENTRY_DSN;
      delete process.env.NEXT_PUBLIC_SENTRY_DSN;
      assert.strictEqual(sentryConfig.resolveSentryDsn(false), undefined);
      assert.strictEqual(sentryConfig.isSentryEnabled(false), false);

      process.env.NEXT_PUBLIC_SENTRY_DSN = "https://your-sentry-dsn@o0.ingest.sentry.io/0";
      assert.strictEqual(sentryConfig.resolveSentryDsn(true), undefined);
      assert.strictEqual(sentryConfig.isSentryEnabled(true), false);

      let called = false;
      const noopSink = sentryConfig.createSentryTelemetrySink(
        {
          captureException: () => {
            called = true;
          },
          addBreadcrumb: () => {
            called = true;
          },
        },
        false
      );
      assert.strictEqual(noopSink.captureEvent, undefined);
      assert.strictEqual(noopSink.captureException, undefined);
      assert.strictEqual(called, false);
    } finally {
      if (prevDsn !== undefined) process.env.SENTRY_DSN = prevDsn;
      else delete process.env.SENTRY_DSN;
      if (prevPubDsn !== undefined) process.env.NEXT_PUBLIC_SENTRY_DSN = prevPubDsn;
      else delete process.env.NEXT_PUBLIC_SENTRY_DSN;
    }
  });

  it("[Unit] Sentry beforeSend & beforeBreadcrumb strip headers, cookies, PII, and URL query strings", () => {
    const dirtyEvent = {
      message: "Auth failed with Bearer top_secret_jwt_token",
      request: {
        url: "https://devvault-nine.vercel.app/api/metadata/extract?token=secret_q",
        headers: { authorization: "Bearer super_secret", cookie: "sb=123" },
        cookies: { sb: "123" },
        data: { password: "secret" },
      },
      user: {
        id: "fc424d2d-aaeb-4121-b0e7-01d715e118ee",
        email: "owner@example.com",
        ip_address: "1.2.3.4",
      },
      extra: {
        notes: "private notes",
        provider: "GITHUB",
      },
    };

    const cleanEvent = sentryConfig.sanitizeSentryEvent(dirtyEvent);
    assert.ok(!cleanEvent.message.includes("top_secret_jwt_token"));
    assert.strictEqual(cleanEvent.request.headers, undefined);
    assert.strictEqual(cleanEvent.request.cookies, undefined);
    assert.strictEqual(cleanEvent.request.data, undefined);
    assert.strictEqual(cleanEvent.request.url, "https://devvault-nine.vercel.app/api/metadata/extract");
    assert.deepStrictEqual(cleanEvent.user, {});
    assert.strictEqual(cleanEvent.extra.notes, undefined);
    assert.strictEqual(cleanEvent.extra.provider, "GITHUB");

    const cleanCrumb = sentryConfig.sanitizeSentryBreadcrumb({
      category: "navigation",
      data: {
        from: "https://devvault-nine.vercel.app/?code=auth_code",
        to: "https://devvault-nine.vercel.app/library?q=secret",
      },
    });
    assert.strictEqual(cleanCrumb.data.from, "https://devvault-nine.vercel.app/");
    assert.strictEqual(cleanCrumb.data.to, "https://devvault-nine.vercel.app/library");
  });

  await itAsync("[Unit] Disabled monitoring sink never throws and emits no sensitive test data", async () => {
    telemetry.registerTelemetrySink(null);
    const events = [];
    telemetry.setTelemetryTestSink({
      captureEvent: (rec) => events.push(rec),
    });

    try {
      telemetry.emitTelemetry({
        event: "offline.storage.memory_fallback",
        level: "warning",
        operation: "enqueue",
        metadata: {
          storageMode: "memory-fallback",
          operationType: "resource_create",
          notes: "PRIVATE_NOTES",
        },
      });
      assert.strictEqual(events.length, 1);
      const serialized = JSON.stringify(events[0]);
      assert.ok(!serialized.includes("PRIVATE_NOTES"));
      assert.strictEqual(events[0].metadata.storageMode, "memory-fallback");
    } finally {
      telemetry.setTelemetryTestSink(null);
    }
  });

  it("[Static] Metadata API route instruments extraction lifecycle, requestId, and error classification", () => {
    const routeSrc = readText("src/app/api/metadata/extract/route.ts");
    assert.ok(routeSrc.includes("X-Request-Id"));
    assert.ok(routeSrc.includes("metadata.auth.rejected"));
    assert.ok(routeSrc.includes("metadata.rate_limit.exceeded"));
    assert.ok(routeSrc.includes("metadata.request.rejected"));
    assert.ok(routeSrc.includes("metadata.extraction.started"));
    assert.ok(routeSrc.includes("metadata.extraction.succeeded"));
    assert.ok(routeSrc.includes("metadata.deadline.exceeded"));
    assert.ok(routeSrc.includes("metadata.provider.unavailable"));
    assert.ok(routeSrc.includes("metadata.server.unexpected_error"));
    assert.ok(routeSrc.includes("hashCorrelationId"));
  });

  it("[Static] Next.js 15 Sentry instrumentation, error boundaries, and .env.example are properly configured", () => {
    const instSrc = readText("src/instrumentation.ts");
    const clientInstSrc = readText("src/instrumentation-client.ts");
    const serverCfgSrc = readText("sentry.server.config.ts");
    const edgeCfgSrc = readText("sentry.edge.config.ts");
    const appErrSrc = readText("src/app/error.tsx");
    const globalErrSrc = readText("src/app/global-error.tsx");
    const nextCfgSrc = readText("next.config.ts");
    const envExampleSrc = readText(".env.example");

    assert.ok(instSrc.includes("onRequestError") && instSrc.includes("captureOperationalException"));
    assert.ok(clientInstSrc.includes("replaysSessionSampleRate: 0"));
    assert.ok(clientInstSrc.includes("replaysOnErrorSampleRate: 0"));
    assert.ok(serverCfgSrc.includes("sanitizeSentryEvent"));
    assert.ok(edgeCfgSrc.includes("sanitizeSentryEvent"));
    assert.ok(appErrSrc.includes("client.error_boundary.triggered"));
    assert.ok(globalErrSrc.includes("client.error_boundary.triggered"));
    assert.ok(nextCfgSrc.includes("withSentryConfig"));
    assert.ok(envExampleSrc.includes("NEXT_PUBLIC_SENTRY_DSN"));
    assert.ok(envExampleSrc.includes("SENTRY_AUTH_TOKEN"));
  });

  it("[Static] Offline queue, sync service, resource persistence, auth, and SW registration emit bounded telemetry", () => {
    const queueSrc = readText("src/lib/offline/offline-queue-db.ts");
    const syncSrc = readText("src/services/offline-sync-service.ts");
    const resSrc = readText("src/services/resource-service.ts");
    const authSrc = readText("src/services/auth-service.ts");
    const swSrc = readText("src/components/pwa/service-worker-register.tsx");

    assert.ok(queueSrc.includes("offline.storage.memory_fallback"));
    assert.ok(queueSrc.includes("offline.storage.idb_recovered"));
    assert.ok(queueSrc.includes("offline.lease.failed"));
    assert.ok(syncSrc.includes("offline.sync.retry_scheduled"));
    assert.ok(syncSrc.includes("offline.sync.dead_letter"));
    assert.ok(syncSrc.includes("offline.sync.auth_paused"));
    assert.ok(resSrc.includes("persistence.remote.failed"));
    assert.ok(resSrc.includes("persistence.remote.rejected_non_retryable"));
    assert.ok(authSrc.includes("auth.session.error"));
    assert.ok(authSrc.includes("auth.user.error"));
    assert.ok(swSrc.includes("pwa.sw.registration_failed"));
  });

  console.log(`\n${BOLD}Results:${RESET} ${GREEN}${passCount} passed${RESET}, ${failCount > 0 ? RED : GREEN}${failCount} failed${RESET}\n`);
  process.exit(failCount > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
