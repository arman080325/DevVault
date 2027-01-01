/**
 * DevVault — Account & Vault Deletion Verification
 *
 * Runs the real server code against a fake database, so nothing is deleted.
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { NextRequest } = require("next/server");

const ROOT = path.resolve(__dirname, "..");
const jiti = require("jiti")(ROOT, {
  alias: {
    "@": path.join(ROOT, "src"),
    "server-only": path.join(ROOT, "node_modules/server-only/empty.js"),
  },
  interopDefault: false,
});

const { handleDeleteAccount } = jiti("@/lib/account/delete-account");
const { hasFreshProviderSignIn } = jiti("@/lib/account/fresh-sign-in");
const { matchesPhrase, DELETE_ACCOUNT_PHRASE } = jiti("@/lib/account/confirmation");
const journey = jiti("@/lib/account/reauth-journey");
const { purgeRemoteVaultTables, VAULT_CLOUD_TABLES } = jiti("@/lib/supabase/vault-purge");
const { registerTelemetrySink } = jiti("@/lib/observability/telemetry");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8").replace(/\r\n/g, "\n");

const USER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const NOW = Date.parse("2027-01-01T12:00:00Z");
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const token = (claims) => `${b64({ alg: "HS256" })}.${b64({ sub: USER_ID, ...claims })}.sig`;
const googleToken = (secondsAgo) => token({ amr: [{ method: "oauth", timestamp: NOW / 1000 - secondsAgo }] });

let passed = 0;
let failed = 0;
async function it(name, run) {
  try {
    await run();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  ✗ ${name}\n    ${error.stack || error}`);
  }
}

function environment(options = {}) {
  const log = [];
  const files = {
    avatars: { [USER_ID]: [{ id: "a", name: "avatar-1.webp" }] },
    "feedback-attachments": {
      [USER_ID]: [{ id: null, name: "report-1" }],
      [`${USER_ID}/report-1`]: Array.from({ length: options.manyFiles ?? 1 }, (_, i) => ({ id: `s${i}`, name: `shot-${i}.png` })),
    },
  };
  const fail = (step) => (options.failAt === step ? { message: "boom", code: "XX000", status: 500 } : null);
  const admin = {
    storage: {
      from: (bucket) => ({
        async list(folder, { limit, offset }) {
          return { data: (files[bucket][folder] ?? []).slice(offset, offset + limit), error: fail("list") };
        },
        async remove(paths) {
          log.push({ step: "files", bucket, paths });
          return { data: [], error: fail("files") };
        },
      }),
    },
    from: (table) => ({
      select: () => ({
        eq: async () => ({ data: (options.admins ?? [OTHER_ID]).map((user_id) => ({ user_id })), error: fail("roles") }),
      }),
      delete: () => ({
        eq: async (column, value) => {
          log.push({ step: "invitation", table, column, value });
          return { error: fail("invitation") };
        },
      }),
    }),
    auth: {
      admin: {
        async deleteUser(id) {
          log.push({ step: "account", id });
          return { error: options.alreadyGone ? { status: 404 } : fail("account") };
        },
      },
    },
  };
  const user = options.signedOut ? null : { id: USER_ID, email: "Tester@Example.com" };
  const deps = {
    getServerSupabase: async () => ({
      auth: {
        getUser: async () => ({ data: { user }, error: null }),
        getSession: async () => ({ data: { session: { access_token: options.token ?? token({ amr: [] }) } } }),
      },
    }),
    getAdminSupabase: () => (options.noAdmin ? null : admin),
    rateLimiter: { check: async () => ({ limited: Boolean(options.limited), remaining: 1, resetMs: 60_000 }) },
    checkPassword: async (email, password) => {
      assert.strictEqual(email, "Tester@Example.com");
      if (password === "down") throw new Error("offline");
      return password === "right" ? (options.passwordOwner ?? USER_ID) : null;
    },
    now: () => NOW,
  };
  return { deps, log };
}

const request = (body, headers = {}) =>
  new NextRequest("https://devvault.site/api/account/delete", {
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const good = { confirmation: "delete my account", understood: true, password: "right" };

async function expectNothingDeleted(body, status, code, options = {}, headers) {
  const { deps, log } = environment(options);
  const response = await handleDeleteAccount(request(body, headers), deps);
  const answer = await response.json();
  assert.strictEqual(response.status, status);
  assert.strictEqual(answer.code, code);
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.deepStrictEqual(log, []);
  return answer;
}

(async () => {
  const events = [];
  registerTelemetrySink({ captureEvent: (event) => events.push(event) });

  console.log("\n[1] Who may delete an account");
  await it("signed-out people are refused", () => expectNothingDeleted(good, 401, "UNAUTHORIZED", { signedOut: true }));
  await it("other websites are refused", async () => {
    await expectNothingDeleted(good, 403, "CROSS_SITE", {}, { "sec-fetch-site": "cross-site" });
    await expectNothingDeleted(good, 403, "CROSS_SITE", {}, { "sec-fetch-site": "same-site" });
    await expectNothingDeleted(good, 415, "INVALID_CONTENT_TYPE", {}, { "content-type": "text/plain" });
  });
  await it("the phrase, the tick and nothing extra are needed", async () => {
    for (const body of [
      { ...good, confirmation: "delete my vault" },
      { ...good, understood: false },
      { ...good, userId: OTHER_ID },
      { confirmation: good.confirmation, password: "right" },
      "not json",
    ]) {
      await expectNothingDeleted(body, 400, "NOT_CONFIRMED");
    }
    assert.ok(matchesPhrase("  Delete  my account ", DELETE_ACCOUNT_PHRASE));
  });
  await it("a wrong password or someone else's password is refused", async () => {
    await expectNothingDeleted({ ...good, password: "wrong" }, 403, "WRONG_PASSWORD");
    await expectNothingDeleted(good, 403, "WRONG_PASSWORD", { passwordOwner: OTHER_ID });
    // A fresh Google sign-in does not excuse a wrong password
    await expectNothingDeleted({ ...good, password: "wrong" }, 403, "WRONG_PASSWORD", { token: googleToken(10) });
  });
  await it("without a password only a fresh Google or GitHub sign-in counts", async () => {
    const body = { confirmation: good.confirmation, understood: true };
    await expectNothingDeleted(body, 403, "REAUTH_REQUIRED");
    await expectNothingDeleted(body, 403, "REAUTH_REQUIRED", { token: googleToken(601) });
    await expectNothingDeleted(body, 403, "REAUTH_REQUIRED", { token: token({ amr: [{ method: "password", timestamp: NOW / 1000 }] }) });
    await expectNothingDeleted(body, 403, "REAUTH_REQUIRED", { token: "nonsense" });
    const { deps, log } = environment({ token: googleToken(60) });
    assert.strictEqual((await handleDeleteAccount(request(body), deps)).status, 200);
    assert.ok(log.some((entry) => entry.step === "account"));
    assert.strictEqual(hasFreshProviderSignIn(googleToken(60), OTHER_ID, NOW), false);
  });
  await it("too many tries are slowed down", () => expectNothingDeleted(good, 429, "RATE_LIMIT_EXCEEDED", { limited: true }));
  await it("the only admin is kept, and a failed check keeps everyone", async () => {
    await expectNothingDeleted(good, 409, "ONLY_ADMIN", { admins: [USER_ID] });
    await expectNothingDeleted(good, 503, "DELETE_UNAVAILABLE", { failAt: "roles" });
    const { deps } = environment({ admins: [USER_ID, OTHER_ID] });
    assert.strictEqual((await handleDeleteAccount(request(good), deps)).status, 200);
  });

  console.log("\n[2] What is removed");
  await it("files go first, then the invitation, then the account, all of one person", async () => {
    const { deps, log } = environment({ manyFiles: 230 });
    const response = await handleDeleteAccount(request(good), deps);
    assert.strictEqual(response.status, 200);
    assert.deepStrictEqual(await response.json(), { deleted: true });
    const order = log.map((entry) => entry.step);
    assert.ok(order.lastIndexOf("files") < order.indexOf("invitation"));
    assert.ok(order.lastIndexOf("invitation") < order.indexOf("account"));
    assert.strictEqual(order.at(-1), "account");
    const paths = log.filter((entry) => entry.step === "files").flatMap((entry) => entry.paths);
    assert.strictEqual(paths.length, 231);
    assert.ok(paths.every((file) => file.startsWith(`${USER_ID}/`)));
    assert.deepStrictEqual(
      log.filter((entry) => entry.step === "invitation").map((entry) => [entry.table, entry.column, entry.value]),
      [["beta_testers", "user_id", USER_ID], ["beta_testers", "normalized_email", "tester@example.com"]],
    );
    assert.strictEqual(log.at(-1).id, USER_ID);
  });
  await it("a failure says so, keeps the account and can be tried again", async () => {
    for (const failAt of ["list", "files", "invitation"]) {
      const { deps, log } = environment({ failAt });
      const response = await handleDeleteAccount(request(good), deps);
      assert.strictEqual(response.status, 503, failAt);
      assert.doesNotMatch(JSON.stringify(await response.json()), /boom|XX000/);
      assert.ok(!log.some((entry) => entry.step === "account"), failAt);
    }
    assert.strictEqual((await handleDeleteAccount(request(good), environment({ failAt: "account" }).deps)).status, 503);
    assert.strictEqual((await handleDeleteAccount(request(good), environment({ alreadyGone: true }).deps)).status, 200);
    await expectNothingDeleted(good, 503, "DELETE_UNAVAILABLE", { noAdmin: true });
    await expectNothingDeleted({ ...good, password: "down" }, 503, "DELETE_UNAVAILABLE");
  });
  await it("the log holds no name, email, password or account id", () => {
    assert.ok(events.some((event) => event.event === "account.delete.succeeded"));
    assert.ok(events.some((event) => event.event === "account.delete.failed"));
    assert.doesNotMatch(JSON.stringify(events), /example\.com|right|11111111-1111/i);
  });
  await it("the vault is emptied one table at a time, tags included", async () => {
    let running = 0;
    const seen = [];
    await purgeRemoteVaultTables(
      {
        from: (table) => ({
          delete: () => ({
            eq: async (column, value) => {
              running += 1;
              assert.strictEqual(running, 1);
              await new Promise((resolve) => setTimeout(resolve, 2));
              running -= 1;
              seen.push([table, column, value]);
              return { error: null };
            },
          }),
        }),
      },
      USER_ID,
    );
    assert.deepStrictEqual(seen.map(([table]) => table), [...VAULT_CLOUD_TABLES]);
    assert.ok(VAULT_CLOUD_TABLES.includes("tags"));
    assert.ok(seen.every(([, column, value]) => column === "user_id" && value === USER_ID));
  });

  console.log("\n[3] Coming back from Google or GitHub");
  await it("the note works once, for ten minutes and for the same person", () => {
    const store = new Map();
    global.sessionStorage = {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, value),
      removeItem: (key) => store.delete(key),
    };
    journey.beginDeleteJourney(USER_ID, NOW);
    assert.strictEqual(journey.takeDeleteJourney(USER_ID, NOW + 1000), "same");
    assert.strictEqual(journey.takeDeleteJourney(USER_ID, NOW + 1000), null);
    journey.beginDeleteJourney(USER_ID, NOW);
    assert.strictEqual(journey.takeDeleteJourney(OTHER_ID, NOW + 1000), "other");
    journey.beginDeleteJourney(USER_ID, NOW);
    assert.strictEqual(journey.takeDeleteJourney(USER_ID, NOW + 11 * 60_000), null);
    delete global.sessionStorage;
  });

  console.log("\n[4] The page");
  await it("nothing local is removed before the server says the account is gone", () => {
    const page = read("src/app/page.tsx");
    const start = page.indexOf("const handleDeleteAccount");
    const block = page.slice(start, page.indexOf("const clearStartAccountDelete", start));
    const order = ["/api/account/delete", "if (!response.ok)", "forgetSession()", "handleSignOut()", "clearAllForUser(userId)", "forgetDeletedUser(userId)"];
    order.reduce((from, text) => {
      const at = block.indexOf(text, from);
      assert.ok(at >= 0, text);
      return at;
    }, 0);
  });
  await it("both windows ask for a phrase, offer a backup and can be left", () => {
    const zone = read("src/components/settings/danger-zone.tsx");
    for (const text of ["Keep my vault", "Keep my account", "Download a backup first", "I understand this can’t be undone", "DELETE_VAULT_PHRASE", "DELETE_ACCOUNT_PHRASE"]) {
      assert.ok(zone.includes(text), text);
    }
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
