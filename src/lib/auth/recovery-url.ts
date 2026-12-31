export type SafeRecoveryErrorCode =
  | "access_denied"
  | "otp_expired"
  | "otp_disabled"
  | "invalid_request"
  | "unauthorized_client"
  | "server_error"
  | "temporarily_unavailable"
  | "unexpected_failure"
  | "invalid_or_expired";

export interface RecoveryErrorSnapshot {
  kind: "recovery_error";
  code: SafeRecoveryErrorCode;
  linkingConflict?: boolean;
  message: string;
}

export const SANITIZED_RECOVERY_ERROR_MESSAGE =
  "This email link has expired or was already used. If you were resetting your password, request a new link below.";

const KNOWN_ERROR_CODES = new Set<SafeRecoveryErrorCode>([
  "access_denied",
  "otp_expired",
  "otp_disabled",
  "invalid_request",
  "unauthorized_client",
  "server_error",
  "temporarily_unavailable",
  "unexpected_failure",
]);

let pendingSnapshot: RecoveryErrorSnapshot | null = null;
let initialCaptureDone = false;

function normalizeErrorCode(rawCode: string | null, rawError: string | null): SafeRecoveryErrorCode {
  const candidate = (rawCode || rawError || "").trim().toLowerCase() as SafeRecoveryErrorCode;
  return KNOWN_ERROR_CODES.has(candidate) ? candidate : "invalid_or_expired";
}

export function parseRecoveryErrorFromStrings(
  hash: string,
  search: string,
): RecoveryErrorSnapshot | null {
  const cleanHash = hash.startsWith("#") ? hash.slice(1) : hash;
  const cleanSearch = search.startsWith("?") ? search.slice(1) : search;

  const hashParams = new URLSearchParams(cleanHash);
  const searchParams = new URLSearchParams(cleanSearch);

  const error = hashParams.get("error") || searchParams.get("error");
  const errorCode = hashParams.get("error_code") || searchParams.get("error_code");
  const errorDescription =
    hashParams.get("error_description") || searchParams.get("error_description");

  if (!error && !errorCode && !errorDescription) {
    return null;
  }

  return {
    kind: "recovery_error",
    code: normalizeErrorCode(errorCode, error),
    linkingConflict: /multiple accounts.*linking domain/i.test(errorDescription || ""),
    message: SANITIZED_RECOVERY_ERROR_MESSAGE,
  };
}

/**
 * Captures recovery error metadata in the browser before Supabase URL processing
 * strips the fragment. Never accesses `window` or retains state during SSR.
 */
export function captureRecoveryErrorSnapshot(): RecoveryErrorSnapshot | null {
  if (typeof window === "undefined") {
    return null;
  }

  if (!initialCaptureDone) {
    initialCaptureDone = true;
    let preCaptured = (
      window as Window & {
        __devvaultRecoveryError?: {
          kind?: string;
          code?: string | null;
          linkingConflict?: boolean;
          error?: string | null;
          errorCode?: string | null;
        };
      }
    ).__devvaultRecoveryError;
    if (!preCaptured) {
      try {
        const stored = sessionStorage.getItem("devvault-recovery-error");
        if (stored) {
          preCaptured = JSON.parse(stored) as {
            kind?: string;
            code?: string | null;
            linkingConflict?: boolean;
            error?: string | null;
            errorCode?: string | null;
          };
        }
      } catch {
        // Ignore restricted storage
      }
    }
    if (preCaptured && typeof preCaptured === "object") {
      const code =
        preCaptured.kind === "recovery_error"
          ? normalizeErrorCode(preCaptured.code ?? null, null)
          : normalizeErrorCode(preCaptured.errorCode ?? null, preCaptured.error ?? null);
      pendingSnapshot = {
        kind: "recovery_error",
        code,
        linkingConflict: Boolean(preCaptured.linkingConflict),
        message: SANITIZED_RECOVERY_ERROR_MESSAGE,
      };
      delete (window as Window & { __devvaultRecoveryError?: unknown }).__devvaultRecoveryError;
    } else {
      pendingSnapshot = parseRecoveryErrorFromStrings(
        window.location.hash,
        window.location.search,
      );
    }
  }

  return pendingSnapshot;
}

export function consumeRecoveryErrorSnapshot(): RecoveryErrorSnapshot | null {
  if (typeof window === "undefined") {
    return null;
  }

  captureRecoveryErrorSnapshot();
  const snapshot = pendingSnapshot;
  pendingSnapshot = null;
  delete (window as Window & { __devvaultRecoveryError?: unknown }).__devvaultRecoveryError;
  try {
    sessionStorage.removeItem("devvault-recovery-error");
  } catch {
    // Ignore restricted storage
  }
  return snapshot;
}

export function clearRecoveryErrorSnapshot(): void {
  if (typeof window === "undefined") {
    return;
  }
  pendingSnapshot = null;
  initialCaptureDone = true;
  delete (window as Window & { __devvaultRecoveryError?: unknown }).__devvaultRecoveryError;
  try {
    sessionStorage.removeItem("devvault-recovery-error");
  } catch {
    // Ignore restricted storage
  }
}

const PENDING_RESET_KEY = "devvault-password-reset-pending";

/**
 * Remembers, for this tab only, that someone opened a reset link but hasn't chosen a new
 * password yet. Reloading (or switching a phone to the desktop site) then returns them to it.
 */
export function setPasswordResetPending(userId: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (userId) sessionStorage.setItem(PENDING_RESET_KEY, userId);
    else sessionStorage.removeItem(PENDING_RESET_KEY);
  } catch {
    // Ignore restricted storage
  }
}

export function isPasswordResetPending(userId: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    return sessionStorage.getItem(PENDING_RESET_KEY) === userId;
  } catch {
    return false;
  }
}

export interface AccountRecoveryState {
  activeUserId: string | null;
  completedUserId: string | null;
}

export function createAccountRecoveryState(): AccountRecoveryState {
  return { activeUserId: null, completedUserId: null };
}

export function beginAccountRecovery(
  state: AccountRecoveryState,
  userId: string | null,
): AccountRecoveryState {
  if (!userId) return { activeUserId: null, completedUserId: null };
  return {
    activeUserId: userId,
    completedUserId: state.completedUserId === userId ? state.completedUserId : null,
  };
}

export function completeAccountRecovery(
  state: AccountRecoveryState,
  userId: string | null,
): AccountRecoveryState {
  if (!userId || state.activeUserId !== userId) {
    return state;
  }
  return { activeUserId: null, completedUserId: userId };
}

export function reconcileAccountRecovery(
  state: AccountRecoveryState,
  nextUserId: string | null,
): AccountRecoveryState {
  if (!nextUserId) {
    return { activeUserId: null, completedUserId: null };
  }
  return {
    activeUserId: state.activeUserId === nextUserId ? state.activeUserId : null,
    completedUserId: state.completedUserId === nextUserId ? state.completedUserId : null,
  };
}

export function shouldSuppressWelcomeForRecovery(
  state: AccountRecoveryState,
  userId: string | null,
): boolean {
  if (!userId) return false;
  return state.activeUserId === userId || state.completedUserId === userId;
}

// Capture immediately on browser module evaluation before Supabase processes the URL.
if (typeof window !== "undefined") {
  captureRecoveryErrorSnapshot();
}
