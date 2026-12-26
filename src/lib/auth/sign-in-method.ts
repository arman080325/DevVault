/**
 * Small, non-sensitive notes about how someone signs in.
 *
 * - The provider journey flag lives in sessionStorage and tells the page that a
 *   return from GitHub or Google is a sign-in, not a password recovery link.
 * - The last method lives in localStorage and only powers the "Last used" label.
 */
export type AuthProvider = "github" | "google";
export type SignInMethod = AuthProvider | "email";

export const PROVIDER_NAMES: Record<AuthProvider, string> = { github: "GitHub", google: "Google" };

const JOURNEY_KEY = "devvault-auth-provider";
const METHOD_KEY = "devvault-auth-last-method";

function isProvider(value: unknown): value is AuthProvider {
  return value === "github" || value === "google";
}

export const PROVIDER_JOURNEY_TTL_MS = 15 * 60 * 1000;

interface ProviderJourneyRecord {
  provider: AuthProvider;
  startedAt: number;
  hadSession?: boolean;
}

export interface ProviderReturnState {
  provider: AuthProvider;
  answered: boolean;
  hasError: boolean;
  hasSuccessToken: boolean;
  hadSession: boolean;
  expired: boolean;
}

export function beginProviderJourney(
  provider: AuthProvider,
  options?: { hadSession?: boolean; now?: number }
): void {
  try {
    const record: ProviderJourneyRecord = {
      provider,
      startedAt: options?.now ?? Date.now(),
      hadSession: Boolean(options?.hadSession),
    };
    sessionStorage.setItem(JOURNEY_KEY, JSON.stringify(record));
  } catch {
    // Sign-in still works. Only the tailored message on return is lost.
  }
}

/**
 * Reads and clears the flag.
 * - Expired journeys never confirm sign-in (`hasSuccessToken` is always false and
 *   non-error returns yield null).
 * - Delayed OAuth error callbacks (e.g. `access_denied` after >15m) preserve
 *   provider provenance with `expired: true` so cancellation is not misclassified
 *   as a password recovery error.
 */
export function takeProviderReturn(now = Date.now()): ProviderReturnState | null {
  try {
    const raw = sessionStorage.getItem(JOURNEY_KEY);
    sessionStorage.removeItem(JOURNEY_KEY);
    if (!raw) return null;

    let provider: unknown = null;
    let startedAt: unknown = null;
    let hadSession = false;

    if (raw.startsWith("{")) {
      const parsed = JSON.parse(raw) as Partial<ProviderJourneyRecord>;
      provider = parsed.provider;
      startedAt = parsed.startedAt;
      hadSession = Boolean(parsed.hadSession);
    }

    if (!isProvider(provider) || typeof startedAt !== "number" || !Number.isFinite(startedAt)) {
      return null;
    }

    const answer = `${window.location.search}&${window.location.hash.replace(/^#/, "")}`;
    const hasError = /[?&]error=/.test(answer);
    const expired = now < startedAt || now - startedAt > PROVIDER_JOURNEY_TTL_MS;
    if (expired) {
      return hasError
        ? {
            provider,
            answered: true,
            hasError: true,
            hasSuccessToken: false,
            hadSession,
            expired: true,
          }
        : null;
    }

    const hasSuccessToken = !hasError && /[?&](code|access_token)=/.test(answer);
    const answered = hasError || hasSuccessToken;
    return { provider, answered, hasError, hasSuccessToken, hadSession, expired: false };
  } catch {
    return null;
  }
}

export type OAuthCallbackClassification =
  | { kind: "none" }
  | { kind: "oauth_error"; provider: AuthProvider; cancelled: boolean }
  | { kind: "recovery_error" };

export function classifyOAuthOrRecoveryError(
  providerReturn: ProviderReturnState | null,
  params: {
    isRecovery: boolean;
    error: string | null;
    errorCode: string | null;
    errorDescription: string | null;
    snapshotCode: string | null;
  }
): OAuthCallbackClassification {
  const hasAnyError = Boolean(params.error || params.errorDescription || params.snapshotCode);
  if (!hasAnyError) return { kind: "none" };

  const isExplicitRecoveryError =
    params.isRecovery ||
    params.errorCode === "otp_expired" ||
    params.errorCode === "otp_disabled" ||
    params.snapshotCode === "otp_expired" ||
    params.snapshotCode === "otp_disabled";

  const isAccessDenied =
    params.error === "access_denied" || params.snapshotCode === "access_denied";

  if (
    providerReturn &&
    !isExplicitRecoveryError &&
    (!providerReturn.expired || isAccessDenied)
  ) {
    return {
      kind: "oauth_error",
      provider: providerReturn.provider,
      cancelled: isAccessDenied,
    };
  }

  if (!params.isRecovery) {
    return { kind: "recovery_error" };
  }

  return { kind: "none" };
}

export function isVerifiedOAuthExchange(
  providerReturn: ProviderReturnState | null,
  session: {
    user?: {
      app_metadata?: {
        provider?: unknown;
        providers?: unknown;
      };
    } | null;
  } | null,
  hasRecoveryError: boolean
): boolean {
  if (!providerReturn || providerReturn.expired || hasRecoveryError || providerReturn.hasError) {
    return false;
  }
  if (!providerReturn.answered || !providerReturn.hasSuccessToken || !session) {
    return false;
  }
  const appMeta = session.user?.app_metadata;
  const sessionProvider = appMeta?.provider;
  const providersList = Array.isArray(appMeta?.providers) ? appMeta.providers : null;
  if (typeof sessionProvider === "string") {
    if (sessionProvider === providerReturn.provider) return true;
    if (providersList && providersList.includes(providerReturn.provider)) return true;
    return false;
  }
  return true;
}

export function clearProviderJourney(): void {
  try {
    sessionStorage.removeItem(JOURNEY_KEY);
  } catch {
    // Nothing to clear when storage is blocked.
  }
}

export function rememberSignInMethod(method: SignInMethod): void {
  try {
    localStorage.setItem(METHOD_KEY, method);
  } catch {
    // The label is a convenience only.
  }
}

export function lastSignInMethod(): SignInMethod | null {
  try {
    const method = localStorage.getItem(METHOD_KEY);
    return method === "email" || isProvider(method) ? method : null;
  } catch {
    return null;
  }
}
