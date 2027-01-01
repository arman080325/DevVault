import { getBrowserSupabase, isSupabaseConfigured } from "@/lib/supabase/client";
import { buildWelcomedUserMetadata, hasWelcomedAt, markWelcomed } from "@/lib/auth/first-visit";
import { beginDeleteJourney, clearDeleteJourney } from "@/lib/account/reauth-journey";
import { finishPasswordReset } from "@/lib/auth/pending-reset";
import { captureOperationalException } from "@/lib/observability/telemetry";
import { type ProfileRow } from "@/lib/supabase/types";
import { UserMessage } from "@/lib/user-messages";
import {
  beginProviderJourney,
  clearProviderJourney,
  PROVIDER_NAMES,
  type AuthProvider,
} from "@/lib/auth/sign-in-method";
import { type User, type Session, type UserIdentity } from "@supabase/supabase-js";

let enabledProviders: Promise<AuthProvider[] | null> | null = null;

export interface AuthState {
  user: User | null;
  profile: ProfileRow | null;
  session: Session | null;
  isLoading: boolean;
  isConfigured: boolean;
}

export type AuthChangeEvent =
  | "INITIAL_SESSION"
  | "SIGNED_IN"
  | "SIGNED_OUT"
  | "TOKEN_REFRESHED"
  | "USER_UPDATED"
  | "PASSWORD_RECOVERY"
  | string;

export type AuthChangeCallback = (
  event: AuthChangeEvent,
  session: Session | null,
  user: User | null
) => void;

export const authService = {
  isConfigured(): boolean {
    return isSupabaseConfigured();
  },

  async getSession(): Promise<Session | null> {
    const supabase = getBrowserSupabase();
    if (!supabase) return null;
    try {
      const { data, error } = await supabase.auth.getSession();
      if (error) throw error;
      return data.session;
    } catch (err) {
      console.warn("AuthService.getSession error:", err);
      captureOperationalException(err, {
        event: "auth.session.error",
        operation: "getSession",
        levelOverride: "warning",
      });
      return null;
    }
  },

  async getUser(): Promise<User | null> {
    const supabase = getBrowserSupabase();
    if (!supabase) return null;
    try {
      const { data, error } = await supabase.auth.getUser();
      if (error) throw error;
      return data.user;
    } catch (err) {
      console.warn("AuthService.getUser error:", err);
      captureOperationalException(err, {
        event: "auth.user.error",
        operation: "getUser",
        levelOverride: "warning",
      });
      return null;
    }
  },

  async getProfile(userId: string): Promise<ProfileRow | null> {
    const supabase = getBrowserSupabase();
    if (!supabase) return null;
    try {
      const { data, error } = await supabase
        .from("profiles")
        .select("*")
        .eq("id", userId)
        .single();
      if (error) {
        // If profile doesn't exist yet, return null
        return null;
      }
      return data as ProfileRow;
    } catch (err) {
      console.warn("AuthService.getProfile error:", err);
      return null;
    }
  },

  async signUp(email: string, password: string, fullName: string) {
    const supabase = getBrowserSupabase();
    if (!supabase) {
      throw new Error("Supabase is not configured. Please add NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY to .env.local");
    }

    const emailRedirectTo =
      typeof window !== "undefined" && window.location?.origin
        ? window.location.origin
        : "http://localhost:3000";

    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo,
        data: {
          full_name: fullName,
          role_title: "Personal vault",
        },
      },
    });

    if (error) throw error;
    return data;
  },

  async signIn(email: string, password: string) {
    const supabase = getBrowserSupabase();
    if (!supabase) {
      throw new Error("Supabase is not configured. Please add NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY to .env.local");
    }

    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error) throw error;
    return data;
  },

  /**
   * Leaves for GitHub or Google. The browser client finishes the exchange when
   * the person comes back, the same way it does for recovery links.
   */
  async signInWithProvider(provider: AuthProvider, options?: { deleteAccountOf?: string }): Promise<void> {
    const supabase = getBrowserSupabase();
    if (!supabase) {
      throw new Error("Supabase is not configured. Please add NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY to .env.local");
    }

    const { data: sessionData } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
    beginProviderJourney(provider, { hadSession: Boolean(sessionData?.session), mode: "sign-in" });
    if (options?.deleteAccountOf) beginDeleteJourney(options.deleteAccountOf);
    else clearDeleteJourney();
    const { error } = await supabase.auth.signInWithOAuth({
      provider,
      options: {
        redirectTo: `${window.location.origin}/`,
        // Lets them pick the right account when the browser knows several
        ...(options?.deleteAccountOf && provider === "google"
          ? { queryParams: { prompt: "select_account" } }
          : {}),
      },
    });
    if (error) {
      clearDeleteJourney();
      clearProviderJourney();
      throw error;
    }
  },

  async getLinkedIdentities(): Promise<UserIdentity[]> {
    const supabase = getBrowserSupabase();
    if (!supabase) return [];
    const { data, error } = await supabase.auth.getUserIdentities();
    if (error) throw error;
    return data?.identities ?? [];
  },

  /**
   * Explicit authenticated identity linking for adding GitHub/Google to an
   * already-signed-in DevVault account without ambiguous email-domain matching.
   */
  async linkIdentityWithProvider(provider: AuthProvider): Promise<void> {
    const supabase = getBrowserSupabase();
    if (!supabase) {
      throw new Error("Supabase is not configured. Please add NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY to .env.local");
    }

    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError) throw userError;
    if (!user) {
      throw new UserMessage("Sign in to DevVault before you link another account.");
    }

    const { data: identitiesData, error: identitiesError } = await supabase.auth.getUserIdentities();
    if (identitiesError) throw identitiesError;
    const existingIdentities = identitiesData?.identities ?? [];
    if (existingIdentities.some((identity) => identity.provider === provider)) {
      throw new UserMessage(`${PROVIDER_NAMES[provider]} is already linked to this account.`);
    }

    beginProviderJourney(provider, {
      hadSession: true,
      mode: "link",
      expectedUserId: user.id,
    });

    const { error } = await supabase.auth.linkIdentity({
      provider,
      options: { redirectTo: `${window.location.origin}/` },
    });
    if (error) {
      clearProviderJourney();
      const lower = (error.message || "").toLowerCase();
      if (lower.includes("manual linking")) {
        // Manual Linking is switched off in the Supabase Auth settings
        throw new UserMessage(
          `Linking ${PROVIDER_NAMES[provider]} isn’t available right now.`
        );
      }
      if (lower.includes("already") && lower.includes("linked")) {
        throw new UserMessage(
          `This ${PROVIDER_NAMES[provider]} account is already linked to another DevVault user.`
        );
      }
      throw error;
    }
  },

  /**
   * Which providers are switched on in Supabase, or null when that is unknown.
   * Lets the form hide a button that would only lead to an error page.
   */
  getEnabledProviders(): Promise<AuthProvider[] | null> {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const apikey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!isSupabaseConfigured() || !url || !apikey) return Promise.resolve(null);

    enabledProviders ??= fetch(`${url}/auth/v1/settings`, { headers: { apikey } })
      .then(async (response) => {
        if (!response.ok) return null;
        const settings = (await response.json()) as { external?: Record<string, boolean> };
        if (!settings.external) return null;
        return (["github", "google"] as const).filter((provider) => settings.external?.[provider] === true);
      })
      .catch(() => null)
      .then((result) => {
        if (result === null) enabledProviders = null; // Ask again next time
        return result;
      });
    return enabledProviders;
  },

  async signOut() {
    const supabase = getBrowserSupabase();
    if (!supabase) return;
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
  },

  /** Drops the session from this browser even when the account or the connection is already gone. */
  async forgetSession(): Promise<void> {
    const supabase = getBrowserSupabase();
    if (!supabase) return;
    await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
  },

  async resetPassword(email: string, redirectTo?: string) {
    const supabase = getBrowserSupabase();
    if (!supabase) {
      throw new Error("Supabase is not configured. Please add credentials to .env.local");
    }

    const defaultRedirect = typeof window !== "undefined"
      ? `${window.location.origin}/`
      : (process.env.NEXT_PUBLIC_SITE_URL ? `${process.env.NEXT_PUBLIC_SITE_URL}/` : undefined);

    const targetRedirect = redirectTo || defaultRedirect;

    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: targetRedirect,
    });

    if (error) throw error;
  },

  async updatePassword(password: string): Promise<User> {
    const supabase = getBrowserSupabase();
    if (!supabase) {
      throw new Error("Supabase is not configured. Please add credentials to .env.local");
    }

    const { data, error } = await supabase.auth.updateUser({
      password,
    });

    if (error) throw error;
    if (!data.user) {
      throw new Error("Failed to update password: No user session returned");
    }
    finishPasswordReset(data.user.id);
    return data.user;
  },

  async markWelcomeCompleted(expectedUserId?: string): Promise<User | null> {
    const supabase = getBrowserSupabase();
    if (!supabase) return null;

    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError) throw userError;
    if (!user) {
      throw new Error("Failed to persist welcome completion: No authenticated user session");
    }
    if (expectedUserId && user.id !== expectedUserId) {
      throw new Error("Failed to persist welcome completion: Active account changed");
    }

    if (hasWelcomedAt(user)) {
      markWelcomed(user.id);
      return user;
    }

    const { data, error } = await supabase.auth.updateUser({
      data: buildWelcomedUserMetadata(user.user_metadata),
    });

    if (error) throw error;
    if (!data.user) {
      throw new Error("Failed to persist welcome completion: No user returned");
    }
    if (expectedUserId && data.user.id !== expectedUserId) {
      throw new Error("Failed to persist welcome completion: Active account changed");
    }

    markWelcomed(data.user.id);
    return data.user;
  },

  parseRecoveryUrlParams(): {
    isRecovery: boolean;
    error: string | null;
    errorCode: string | null;
    errorDescription: string | null;
  } {
    if (typeof window === "undefined") {
      return { isRecovery: false, error: null, errorCode: null, errorDescription: null };
    }

    // Inspect both hash fragment and query search params
    const hash = window.location.hash.startsWith("#") ? window.location.hash.slice(1) : window.location.hash;
    const search = window.location.search.startsWith("?") ? window.location.search.slice(1) : window.location.search;

    const hashParams = new URLSearchParams(hash);
    const searchParams = new URLSearchParams(search);

    const type = hashParams.get("type") || searchParams.get("type");
    const error = hashParams.get("error") || searchParams.get("error");
    const errorCode = hashParams.get("error_code") || searchParams.get("error_code");
    const errorDescription = hashParams.get("error_description") || searchParams.get("error_description");

    const isRecovery = type === "recovery";

    return {
      isRecovery,
      error,
      errorCode,
      errorDescription: errorDescription ? decodeURIComponent(errorDescription.replace(/\+/g, " ")) : null,
    };
  },

  clearRecoveryUrlParams() {
    if (typeof window === "undefined") return;
    try {
      const url = new URL(window.location.href);
      let modified = false;

      if (
        url.hash &&
        (url.hash.includes("access_token") ||
          url.hash.includes("type=recovery") ||
          url.hash.includes("error=") ||
          url.hash.includes("error_code=") ||
          url.hash.includes("error_description="))
      ) {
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
        window.history.replaceState({}, document.title, url.toString());
      }
    } catch {
      // Ignore URL manipulation failures in restricted environments
    }
  },

  async updateProfile(userId: string, updates: Partial<ProfileRow>): Promise<ProfileRow | null> {
    const supabase = getBrowserSupabase();
    if (!supabase) return null;

    const { data, error } = await (supabase.from("profiles") as any)
      .update(updates)
      .eq("id", userId)
      .select()
      .single();

    if (error) throw error;
    return data as ProfileRow;
  },

  onAuthStateChange(callback: AuthChangeCallback): () => void {
    const supabase = getBrowserSupabase();
    if (!supabase) {
      return () => {};
    }

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      callback(event as AuthChangeEvent, session, session?.user ?? null);
    });

    return () => {
      subscription.unsubscribe();
    };
  },
};
