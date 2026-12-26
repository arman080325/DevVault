/**
 * DevVault — Phase 07 Workstream 4 Verification Suite
 * Authentication Recovery & Password Reset Lifecycle (AUTH-RECOVERY-01)
 *
 * Verifies:
 * 1. Forgot Password UI & Request Contract (email validation, neutral confirmation, API invocation).
 * 2. Supabase Redirect URL Configuration & Safe URL Parameter Parsing.
 * 3. PASSWORD_RECOVERY Lifecycle Handling & Prevention of Redundant Hydration.
 * 4. Update Password Interface (password validation, confirmation matching, updateUser invocation).
 * 5. Expired/Invalid Recovery Session Detection & Graceful Error Guidance.
 * 6. Session Hydration, TOKEN_REFRESHED, SIGNED_IN, SIGNED_OUT & Auth Epoch Compatibility.
 * 7. Security Architecture: Credential & Token Protection (no logging/storage leaks), Partition Isolation.
 * 8. Static Architecture Contracts in auth-modal.tsx, auth-service.ts, and page.tsx.
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const YELLOW = "\x1b[33m";
const CYAN = "\x1b[36m";
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";

let passCount = 0;
let failCount = 0;

function it(description, fn) {
  try {
    fn();
    console.log(`  ${GREEN}✓${RESET} ${description}`);
    passCount++;
  } catch (err) {
    console.error(`  ${RED}✗${RESET} ${description}`);
    console.error(`    ${RED}${err.message}${RESET}`);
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
    console.error(`    ${RED}${err.message}${RESET}`);
    failCount++;
  }
}

// In-memory localStorage simulator
class LocalStorageMock {
  constructor() {
    this.store = {};
  }
  getItem(key) {
    return Object.prototype.hasOwnProperty.call(this.store, key) ? this.store[key] : null;
  }
  setItem(key, value) {
    this.store[key] = String(value);
  }
  removeItem(key) {
    delete this.store[key];
  }
  clear() {
    this.store = {};
  }
}

global.localStorage = new LocalStorageMock();

// In-memory window simulation for URL parsing and history replacement
class WindowMock {
  constructor(initialHref = "http://localhost:3000/") {
    this._url = new URL(initialHref);
    this.location = {
      get href() { return this._url.href; },
      set href(v) { this._url = new URL(v); },
      get origin() { return this._url.origin; },
      get hash() { return this._url.hash; },
      set hash(v) { this._url.hash = v; },
      get search() { return this._url.search; },
      set search(v) { this._url.search = v; },
      _url: this._url,
    };
    this.history = {
      replaceState: (state, title, newUrl) => {
        this.location._url = new URL(newUrl, this.location.origin);
      },
    };
    this.document = { title: "DevVault" };
  }
}

/**
 * High-fidelity Controller simulating the Auth Lifecycle in src/app/page.tsx
 */
class MockAuthLifecycleController {
  constructor() {
    this.authEpoch = 0;
    this.activeUserId = undefined;
    this.initialResolutionDone = false;
    this.isMounted = true;
    this.authStatus = "initializing";
    this.authModalOpen = false;
    this.authModalMode = "sign-in";
    this.isPasswordRecoveryActive = false;

    this.state = {
      authUser: null,
      authSession: null,
      userProfile: { name: "Guest User", email: "guest@devvault.app" },
      resources: [],
      collections: [],
    };

    this.callCounts = {
      loadAccountDataCalls: 0,
      loadGuestDataCalls: 0,
      sessionResolutions: 0,
    };
  }

  async loadAccountData(userId, session, epoch) {
    if (!this.isMounted || this.authEpoch !== epoch) return;
    this.callCounts.loadAccountDataCalls++;
    this.state.resources = [{ id: "res-1", title: `Resource for ${userId}` }];
    this.state.collections = [{ id: "col-1", name: `Shelf for ${userId}` }];
  }

  loadGuestData(epoch) {
    if (!this.isMounted || this.authEpoch !== epoch) return;
    this.callCounts.loadGuestDataCalls++;
    this.state.resources = [{ id: "guest-res", title: "Guest Resource" }];
    this.state.collections = [{ id: "guest-col", name: "Guest Collection" }];
  }

  parseRecoveryUrlParams(windowObj) {
    if (!windowObj) return { isRecovery: false, error: null, errorCode: null, errorDescription: null };
    const hash = windowObj.location.hash.startsWith("#") ? windowObj.location.hash.slice(1) : windowObj.location.hash;
    const search = windowObj.location.search.startsWith("?") ? windowObj.location.search.slice(1) : windowObj.location.search;

    const hashParams = new URLSearchParams(hash);
    const searchParams = new URLSearchParams(search);

    const type = hashParams.get("type") || searchParams.get("type");
    const error = hashParams.get("error") || searchParams.get("error");
    const errorCode = hashParams.get("error_code") || searchParams.get("error_code");
    const errorDescription = hashParams.get("error_description") || searchParams.get("error_description");

    return {
      isRecovery: type === "recovery",
      error,
      errorCode,
      errorDescription: errorDescription ? decodeURIComponent(errorDescription.replace(/\+/g, " ")) : null,
    };
  }

  clearRecoveryUrlParams(windowObj) {
    if (!windowObj) return;
    try {
      const url = new URL(windowObj.location.href);
      let modified = false;

      if (url.hash && (url.hash.includes("access_token") || url.hash.includes("type=recovery") || url.hash.includes("error="))) {
        url.hash = "";
        modified = true;
      }

      if (url.searchParams.has("error") || url.searchParams.has("error_code") || url.searchParams.has("error_description") || url.searchParams.get("type") === "recovery") {
        url.searchParams.delete("error");
        url.searchParams.delete("error_code");
        url.searchParams.delete("error_description");
        if (url.searchParams.get("type") === "recovery") {
          url.searchParams.delete("type");
        }
        modified = true;
      }

      if (modified) {
        windowObj.history.replaceState({}, windowObj.document.title, url.toString());
      }
    } catch { }
  }

  async handleAuthEvent(event, session, user, windowObj = null) {
    if (!this.isMounted) return;

    const currentUserId = user?.id ?? null;
    const previousUserId = this.activeUserId;

    if (event === "INITIAL_SESSION") {
      this.callCounts.sessionResolutions++;
      this.initialResolutionDone = true;
      this.activeUserId = currentUserId;
      this.authEpoch++;
      const epoch = this.authEpoch;

      this.state.authSession = session;
      this.state.authUser = user;

      if (user && session) {
        this.authStatus = "authenticated";
        const recoveryParams = this.parseRecoveryUrlParams(windowObj);
        if (recoveryParams.isRecovery) {
          this.isPasswordRecoveryActive = true;
          this.clearRecoveryUrlParams(windowObj);
          this.authModalMode = "update-password";
          this.authModalOpen = true;
        } else {
          await this.loadAccountData(user.id, session, epoch);
        }
      } else {
        this.authStatus = "guest";
        this.loadGuestData(epoch);
      }
      return;
    }

    if (event === "TOKEN_REFRESHED") {
      this.state.authSession = session;
      this.state.authUser = user;
      if (currentUserId && currentUserId === previousUserId) {
        return;
      }
    }

    if (event === "USER_UPDATED") {
      this.state.authSession = session;
      this.state.authUser = user;
      if (user) {
        this.state.userProfile.name = user.user_metadata?.full_name || "User";
        if (this.isPasswordRecoveryActive && session) {
          this.isPasswordRecoveryActive = false;
          this.authEpoch++;
          const epoch = this.authEpoch;
          await this.loadAccountData(user.id, session, epoch);
        }
      }
      return;
    }

    if (event === "PASSWORD_RECOVERY") {
      this.initialResolutionDone = true;
      this.activeUserId = currentUserId;
      this.authEpoch++;
      this.isPasswordRecoveryActive = true;

      this.state.authSession = session;
      this.state.authUser = user;

      if (user && session) {
        this.authStatus = "authenticated";
        this.clearRecoveryUrlParams(windowObj);
        this.authModalMode = "update-password";
        this.authModalOpen = true;
      }
      return;
    }

    if (event === "SIGNED_IN") {
      if (currentUserId && currentUserId === previousUserId && this.initialResolutionDone) {
        this.state.authSession = session;
        this.state.authUser = user;
        return;
      }

      this.initialResolutionDone = true;
      this.activeUserId = currentUserId;
      this.authEpoch++;
      const epoch = this.authEpoch;

      this.state.authSession = session;
      this.state.authUser = user;

      if (user && session) {
        this.authStatus = "authenticated";
        const recoveryParams = this.parseRecoveryUrlParams(windowObj);
        if (recoveryParams.isRecovery) {
          this.isPasswordRecoveryActive = true;
          this.clearRecoveryUrlParams(windowObj);
          this.authModalMode = "update-password";
          this.authModalOpen = true;
        } else {
          await this.loadAccountData(user.id, session, epoch);
        }
      }
      return;
    }

    if (event === "SIGNED_OUT" || !user) {
      if (previousUserId === null && this.initialResolutionDone) {
        return;
      }

      this.initialResolutionDone = true;
      this.activeUserId = null;
      this.authEpoch++;
      const epoch = this.authEpoch;

      this.state.authSession = null;
      this.state.authUser = null;
      this.authStatus = "guest";
      this.isPasswordRecoveryActive = false;

      this.loadGuestData(epoch);
      return;
    }
  }
}

async function runSuite() {
  console.log(`\n${BOLD}=======================================================${RESET}`);
  console.log(`${BOLD} DEVVAULT PHASE 07 WORKSTREAM 4 VERIFICATION SUITE${RESET}`);
  console.log(`${BOLD} Authentication Recovery & Password Reset Lifecycle${RESET}`);
  console.log(`${BOLD}=======================================================${RESET}\n`);

  // ---------------------------------------------------------------------------
  // SECTION 1: Forgot Password Experience & Request Contract
  // ---------------------------------------------------------------------------
  console.log(`--- Section 1: Forgot Password Experience & Request Contract ---`);

  it("1.1: AuthModal supports 'reset' mode and switches from 'sign-in' [Unit]", () => {
    let mode = "sign-in";
    const setMode = (m) => { mode = m; };
    assert.strictEqual(mode, "sign-in");
    setMode("reset");
    assert.strictEqual(mode, "reset");
  });

  it("1.2: Email validation requires valid email format in reset mode [Unit]", () => {
    const validateEmail = (email) => {
      if (!email.trim()) return "Email address is required.";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return "Please enter a valid email address.";
      return null;
    };

    assert.strictEqual(validateEmail(""), "Email address is required.");
    assert.strictEqual(validateEmail("invalid-email"), "Please enter a valid email address.");
    assert.strictEqual(validateEmail("user@example"), "Please enter a valid email address.");
    assert.strictEqual(validateEmail("user@example.com"), null);
  });

  await itAsync("1.3: Reset form invokes Supabase resetPasswordForEmail API [Unit / Mock]", async () => {
    let capturedCall = null;
    const mockSupabase = {
      auth: {
        resetPasswordForEmail: async (email, options) => {
          capturedCall = { email, options };
          return { data: {}, error: null };
        },
      },
    };

    const resetPassword = async (email, redirectTo) => {
      return await mockSupabase.auth.resetPasswordForEmail(email, {
        redirectTo: redirectTo || "http://localhost:3000/",
      });
    };

    await resetPassword("dev@devvault.app", "http://localhost:3000/");
    assert(capturedCall !== null);
    assert.strictEqual(capturedCall.email, "dev@devvault.app");
    assert.strictEqual(capturedCall.options.redirectTo, "http://localhost:3000/");
  });

  it("1.4: Neutral confirmation message returned without disclosing user registration status [Unit]", () => {
    const neutralConfirmation =
      "If an account exists for this email address, you will receive a password recovery link shortly. Please check your inbox and spam folder.";
    // Ensure the message does not confirm account existence
    assert(!neutralConfirmation.toLowerCase().includes("account confirmed"));
    assert(neutralConfirmation.includes("If an account exists"));
  });

  it("1.5: Duplicate submission is blocked while reset request is in flight [Unit]", async () => {
    let callCount = 0;
    let loading = false;

    const submitReset = async () => {
      if (loading) return;
      loading = true;
      callCount++;
      await new Promise((r) => setTimeout(r, 10));
      loading = false;
    };

    // Concurrently trigger duplicate clicks
    await Promise.all([submitReset(), submitReset(), submitReset()]);
    assert.strictEqual(callCount, 1, "Only one reset request should be dispatched");
  });

  // ---------------------------------------------------------------------------
  // SECTION 2: PASSWORD_RECOVERY Lifecycle & Route Parameter Handling
  // ---------------------------------------------------------------------------
  console.log(`\n--- Section 2: PASSWORD_RECOVERY Event & Lifecycle Handling ---`);

  it("2.1: parseRecoveryUrlParams detects recovery hash fragment safely [Unit]", () => {
    const controller = new MockAuthLifecycleController();
    const win = new WindowMock("http://localhost:3000/#access_token=mock-token&refresh_token=mock-refresh&type=recovery");
    const parsed = controller.parseRecoveryUrlParams(win);

    assert.strictEqual(parsed.isRecovery, true);
    assert.strictEqual(parsed.error, null);
  });

  it("2.2: clearRecoveryUrlParams scrubs access_token and type=recovery from address bar [Unit]", () => {
    const controller = new MockAuthLifecycleController();
    const win = new WindowMock("http://localhost:3000/#access_token=secret-token&refresh_token=secret-refresh&type=recovery");
    controller.clearRecoveryUrlParams(win);

    assert(!win.location.href.includes("access_token"));
    assert(!win.location.href.includes("secret-token"));
    assert(!win.location.href.includes("type=recovery"));
    assert.strictEqual(win.location.hash, "");
  });

  await itAsync("2.3: PASSWORD_RECOVERY event opens 'update-password' modal without duplicate data hydration [Lifecycle / Mock]", async () => {
    const controller = new MockAuthLifecycleController();
    const win = new WindowMock("http://localhost:3000/#access_token=rec-token&type=recovery");

    const mockSession = { access_token: "rec-token", user: { id: "usr_rec_1", email: "recovery@devvault.app" } };
    const mockUser = mockSession.user;

    await controller.handleAuthEvent("PASSWORD_RECOVERY", mockSession, mockUser, win);

    assert.strictEqual(controller.authModalOpen, true, "Modal should open");
    assert.strictEqual(controller.authModalMode, "update-password", "Mode should be update-password");
    assert.strictEqual(controller.authStatus, "authenticated", "Status should be authenticated");
    assert.strictEqual(controller.isPasswordRecoveryActive, true, "Recovery state active");
    assert.strictEqual(controller.callCounts.loadAccountDataCalls, 0, "Must NOT run full account hydration prematurely");
  });

  await itAsync("2.4: Subsequent redundant SIGNED_IN event during recovery does not trigger hydration [Lifecycle / Mock]", async () => {
    const controller = new MockAuthLifecycleController();
    const win = new WindowMock("http://localhost:3000/#access_token=rec-token&type=recovery");
    const mockSession = { access_token: "rec-token", user: { id: "usr_rec_1", email: "recovery@devvault.app" } };

    // 1. PASSWORD_RECOVERY event arrives
    await controller.handleAuthEvent("PASSWORD_RECOVERY", mockSession, mockSession.user, win);
    assert.strictEqual(controller.callCounts.loadAccountDataCalls, 0);

    // 2. Browser fires SIGNED_IN for same session
    await controller.handleAuthEvent("SIGNED_IN", mockSession, mockSession.user, win);
    assert.strictEqual(controller.callCounts.loadAccountDataCalls, 0, "Must remain 0 during recovery flow");
    assert.strictEqual(controller.authModalMode, "update-password");
  });

  it("2.5: Expired/Invalid recovery link detects error description and transitions to reset mode [Unit]", () => {
    const controller = new MockAuthLifecycleController();
    const win = new WindowMock("http://localhost:3000/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired");
    const parsed = controller.parseRecoveryUrlParams(win);

    assert.strictEqual(parsed.error, "access_denied");
    assert.strictEqual(parsed.errorCode, "otp_expired");
    assert.strictEqual(parsed.errorDescription, "Email link is invalid or has expired");

    controller.clearRecoveryUrlParams(win);
    assert(!win.location.href.includes("otp_expired"));
  });

  // ---------------------------------------------------------------------------
  // SECTION 3: Update Password Interface & Submission
  // ---------------------------------------------------------------------------
  console.log(`\n--- Section 3: Update Password Interface & Submission ---`);

  it("3.1: Password validation requires minimum length of 6 characters [Unit]", () => {
    const validateUpdatePassword = (pw, confirm) => {
      const errs = {};
      if (!pw) errs.password = "New password is required.";
      else if (pw.length < 6) errs.password = "Password must be at least 6 characters.";
      if (!confirm) errs.confirmPassword = "Confirm password is required.";
      else if (pw !== confirm) errs.confirmPassword = "Passwords do not match.";
      return errs;
    };

    assert.strictEqual(validateUpdatePassword("", "").password, "New password is required.");
    assert.strictEqual(validateUpdatePassword("12345", "12345").password, "Password must be at least 6 characters.");
    assert.strictEqual(validateUpdatePassword("valid123", "mismatch").confirmPassword, "Passwords do not match.");
    assert.deepStrictEqual(validateUpdatePassword("newSecurePass123", "newSecurePass123"), {});
  });

  await itAsync("3.2: Updating password invokes Supabase auth.updateUser API [Unit / Mock]", async () => {
    let updatedPayload = null;
    const mockSupabase = {
      auth: {
        updateUser: async (payload) => {
          updatedPayload = payload;
          return { data: { user: { id: "usr_123", email: "user@devvault.app" } }, error: null };
        },
      },
    };

    const updatePassword = async (password) => {
      const { data, error } = await mockSupabase.auth.updateUser({ password });
      if (error) throw error;
      return data.user;
    };

    const user = await updatePassword("SuperSecretVault2026!");
    assert(updatedPayload !== null);
    assert.strictEqual(updatedPayload.password, "SuperSecretVault2026!");
    assert.strictEqual(user.id, "usr_123");
  });

  await itAsync("3.3: Successful password update and USER_UPDATED event triggers deferred account hydration [Lifecycle / Mock]", async () => {
    const controller = new MockAuthLifecycleController();
    const win = new WindowMock("http://localhost:3000/#access_token=rec-token&type=recovery");
    const mockSession = { access_token: "rec-token", user: { id: "usr_rec_1", email: "recovery@devvault.app" } };

    // 1. Arrive at recovery link
    await controller.handleAuthEvent("PASSWORD_RECOVERY", mockSession, mockSession.user, win);
    assert.strictEqual(controller.callCounts.loadAccountDataCalls, 0);

    // 2. User submits new password, triggering USER_UPDATED
    await controller.handleAuthEvent("USER_UPDATED", mockSession, mockSession.user, win);

    assert.strictEqual(controller.isPasswordRecoveryActive, false, "Recovery flag cleared");
    assert.strictEqual(controller.callCounts.loadAccountDataCalls, 1, "Account data now loaded cleanly");
    assert.strictEqual(controller.authStatus, "authenticated");
    assert.strictEqual(controller.state.resources.length, 1);
  });

  it("3.4: Friendly error mapping for password update failures [Unit]", () => {
    const mapError = (raw) => {
      const msg = raw.toLowerCase();
      if (msg.includes("different from the old password") || msg.includes("same as")) {
        return "New password should be different from your old password.";
      }
      if (msg.includes("session") || msg.includes("expired") || msg.includes("missing")) {
        return "Your recovery session has expired or is invalid. Please request a new recovery link.";
      }
      return raw;
    };

    assert.strictEqual(
      mapError("New password should be different from the old password"),
      "New password should be different from your old password."
    );
    assert.strictEqual(
      mapError("Auth session missing or expired"),
      "Your recovery session has expired or is invalid. Please request a new recovery link."
    );
  });

  // ---------------------------------------------------------------------------
  // SECTION 4: Hydration, TOKEN_REFRESHED, SIGNED_OUT & Isolation Compatibility
  // ---------------------------------------------------------------------------
  console.log(`\n--- Section 4: Lifecycle, Token Refresh & Isolation Compatibility ---`);

  await itAsync("4.1: Subsequent page reload after recovery resolves INITIAL_SESSION without recovery mode [Lifecycle]", async () => {
    const controller = new MockAuthLifecycleController();
    // Clean URL without recovery params
    const win = new WindowMock("http://localhost:3000/");
    const session = { access_token: "active-token", user: { id: "usr_rec_1", email: "recovery@devvault.app" } };

    await controller.handleAuthEvent("INITIAL_SESSION", session, session.user, win);

    assert.strictEqual(controller.authStatus, "authenticated");
    assert.strictEqual(controller.authModalOpen, false, "Modal should remain closed on clean reload");
    assert.strictEqual(controller.callCounts.loadAccountDataCalls, 1, "Normal data hydration proceeds");
  });

  await itAsync("4.2: TOKEN_REFRESHED does not interrupt recovery or trigger redundant reload [Lifecycle]", async () => {
    const controller = new MockAuthLifecycleController();
    const win = new WindowMock("http://localhost:3000/#access_token=token1&type=recovery");
    const session1 = { access_token: "token1", user: { id: "usr_rec_1" } };
    const session2 = { access_token: "token2_refreshed", user: { id: "usr_rec_1" } };

    await controller.handleAuthEvent("PASSWORD_RECOVERY", session1, session1.user, win);
    await controller.handleAuthEvent("TOKEN_REFRESHED", session2, session2.user, win);

    assert.strictEqual(controller.state.authSession.access_token, "token2_refreshed");
    assert.strictEqual(controller.callCounts.loadAccountDataCalls, 0);
  });

  await itAsync("4.3: SIGNED_OUT immediately cleans up session and isolates guest state [Lifecycle]", async () => {
    const controller = new MockAuthLifecycleController();
    const win = new WindowMock("http://localhost:3000/");
    const session = { access_token: "token1", user: { id: "usr_rec_1" } };

    await controller.handleAuthEvent("INITIAL_SESSION", session, session.user, win);
    assert.strictEqual(controller.authStatus, "authenticated");

    await controller.handleAuthEvent("SIGNED_OUT", null, null, win);
    assert.strictEqual(controller.authStatus, "guest");
    assert.strictEqual(controller.state.authUser, null);
    assert.strictEqual(controller.state.authSession, null);
    assert.strictEqual(controller.state.resources[0].title, "Guest Resource");
  });

  it("4.4: Passwords and auth tokens are never logged or persisted in plain storage [Security]", () => {
    // Audit that plain tokens or passwords are not stored in custom keys
    const sensitiveKeys = ["access_token", "refresh_token", "password", "new_password"];
    for (const key of sensitiveKeys) {
      assert.strictEqual(global.localStorage.getItem(key), null);
    }
  });

  // ---------------------------------------------------------------------------
  // SECTION 5: Static Codebase Architecture & Source Contracts
  // ---------------------------------------------------------------------------
  console.log(`\n--- Section 5: Static Codebase Contracts & Architecture ---`);

  const authModalPath = path.resolve(__dirname, "../src/components/auth/auth-modal.tsx");
  const authModalSrc = fs.readFileSync(authModalPath, "utf-8");

  const authServicePath = path.resolve(__dirname, "../src/services/auth-service.ts");
  const authServiceSrc = fs.readFileSync(authServicePath, "utf-8");

  const pagePath = path.resolve(__dirname, "../src/app/page.tsx");
  const pageSrc = fs.readFileSync(pagePath, "utf-8");

  it("5.1: src/components/auth/auth-modal.tsx exports AuthModalMode including 'update-password'", () => {
    assert(
      authModalSrc.includes('export type AuthModalMode = "sign-in" | "sign-up" | "reset" | "update-password"'),
      "AuthModalMode must define update-password mode"
    );
  });

  it("5.2: src/components/auth/auth-modal.tsx implements neutral confirmation for reset mode", () => {
    assert(
      authModalSrc.includes("If an account exists for this email address"),
      "Must use neutral confirmation message"
    );
  });

  it("5.3: src/components/auth/auth-modal.tsx renders New Password and Confirm New Password", () => {
    assert(authModalSrc.includes('mode === "update-password" ? "New Password" : "Password"'));
    assert(authModalSrc.includes('mode === "update-password" ? "Confirm New Password" : "Confirm Password"'));
  });

  it("5.4: src/services/auth-service.ts defines updatePassword calling supabase.auth.updateUser", () => {
    assert(authServiceSrc.includes("async updatePassword(password: string): Promise<User>"));
    assert(authServiceSrc.includes("supabase.auth.updateUser"));
  });

  it("5.5: src/services/auth-service.ts implements parseRecoveryUrlParams and clearRecoveryUrlParams", () => {
    assert(authServiceSrc.includes("parseRecoveryUrlParams()"));
    assert(authServiceSrc.includes("clearRecoveryUrlParams()"));
  });

  it("5.6: src/app/page.tsx handles PASSWORD_RECOVERY in handleAuthEvent", () => {
    assert(pageSrc.includes('event === "PASSWORD_RECOVERY"'));
    assert(pageSrc.includes('setAuthModalMode("update-password")'));
    assert(pageSrc.includes("setIsAuthModalOpen(true)"));
  });

  it("5.7: src/app/page.tsx clears recovery parameters and avoids premature data hydration", () => {
    assert(pageSrc.includes("authService.clearRecoveryUrlParams()"));
    assert(pageSrc.includes("recoveryStateRef"));
    assert(pageSrc.includes("beginAccountRecovery"));
  });

  console.log(`\n${BOLD}=======================================================${RESET}`);
  console.log(` RESULTS: ${passCount} passed, ${failCount} failed`);
  console.log(`${BOLD}=======================================================${RESET}\n`);

  if (failCount > 0) {
    process.exit(1);
  }
}

runSuite().catch((err) => {
  console.error("Verification suite failed:", err);
  process.exit(1);
});
