"use client";

import * as React from "react";
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { AppShell } from "@/components/layout/app-shell";
import { type NavPage, type UserProfile } from "@/components/layout/sidebar";
import { HomeView } from "@/components/views/home-view";
import { LibraryView } from "@/components/views/library-view";
import { ExploreView } from "@/components/views/explore-view";
import { CollectionsView } from "@/components/views/collections-view";
import { ActivityView } from "@/components/views/activity-view";
import { SettingsView } from "@/components/views/settings-view";
import { ResourceDetailDrawer } from "@/components/modals/resource-detail-drawer";
import { QuickCaptureModal } from "@/components/modals/quick-capture-modal";
import { BetaFeedbackModal } from "@/components/modals/beta-feedback-modal";
import {
  canUserAccessBetaFeedback,
  fetchBetaEligibility,
  type BetaEligibilityState,
} from "@/lib/beta/feedback-client";
import { AuthModal, type AuthModalMode } from "@/components/auth/auth-modal";
import { Icon } from "@/components/shared/icon";
import { authService } from "@/services/auth-service";
import {
  type AuthProvider,
  classifyOAuthOrRecoveryError,
  isVerifiedOAuthExchange,
  PROVIDER_NAMES,
  rememberSignInMethod,
  takeProviderReturn,
} from "@/lib/auth/sign-in-method";
import { describeLink, type FirstLinkSaveResult, markWelcomed, needsWelcome } from "@/lib/auth/first-visit";
import {
  type AccountRecoveryState,
  beginAccountRecovery,
  clearRecoveryErrorSnapshot,
  completeAccountRecovery,
  consumeRecoveryErrorSnapshot,
  createAccountRecoveryState,
  reconcileAccountRecovery,
  SANITIZED_RECOVERY_ERROR_MESSAGE,
  shouldSuppressWelcomeForRecovery,
} from "@/lib/auth/recovery-url";
import {
  isPasswordResetPending,
  onPasswordResetFinished,
  setPasswordResetPending,
} from "@/lib/auth/pending-reset";
import { avatarService } from "@/services/avatar-service";
import { resourceService } from "@/services/resource-service";
import { collectionService } from "@/services/collection-service";
import { executeClearVault } from "@/lib/supabase/vault-purge";
import { migrationService } from "@/services/migration-service";
import { offlineSyncService } from "@/services/offline-sync-service";
import { offlineQueueDB } from "@/lib/offline/offline-queue-db";
import { partitionedStorage, DEFAULT_GUEST_PROFILE } from "@/lib/storage/partitioned-storage";
import { hasFreshProviderSignIn } from "@/lib/account/fresh-sign-in";
import { takeDeleteJourney } from "@/lib/account/reauth-journey";
import { type DeleteAccountInput } from "@/components/settings/danger-zone";
import { plainError, UserMessage, type ShowToast, type SyncStatus, type ToastTone } from "@/lib/user-messages";
import { storageReliability } from "@/lib/storage/storage-reliability";
import { crossTabSync } from "@/lib/sync/cross-tab-sync";
import { resourceCache } from "@/lib/cache/resource-cache";
import {
  createVaultBackupPayload,
  parseAndNormalizeVaultBackup,
} from "@/lib/storage/backup-codec";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { MobileInstallBanner } from "@/components/pwa/mobile-install-banner";
import { IOSInstallModal } from "@/components/pwa/ios-install-modal";
import { executeThemeTransition } from "@/lib/theme-transition";
import { SavedLinkHint } from "@/components/how-it-works/saved-link-hint";
import {
  countReplayHint,
  forgetReplayLink,
  rememberReplayLink,
  shouldOfferReplay,
} from "@/lib/how-it-works/replay-link";
import { type User, type Session } from "@supabase/supabase-js";
import {
  FigmaResource,
  CollectionItem,
} from "@/data/figmaResources";

function resolveProfileDisplayName(
  remoteProfile: {
    full_name?: string | null;
    email?: string | null;
    role_title?: string | null;
    avatar_url?: string | null;
    avatar_path?: string | null;
  } | null,
  user: { id?: string; email?: string; user_metadata?: Record<string, any> } | null
): UserProfile {
  const meta = (user?.user_metadata || {}) as Record<string, any>;
  const metaName = (meta.full_name || meta.name || meta.display_name || meta.first_name) as string | undefined;
  const email = remoteProfile?.email || user?.email || "";
  const emailHandle = email.split("@")[0]?.toLowerCase();

  let nameCandidate = (remoteProfile?.full_name || metaName || "").trim();
  // If remoteProfile.full_name was auto-filled with raw email handle, prefer metadata or cached local name if human
  if (nameCandidate.toLowerCase() === emailHandle && metaName && metaName.toLowerCase() !== emailHandle) {
    nameCandidate = metaName.trim();
  }
  const cachedProfile = user?.id ? partitionedStorage.getUserProfile(user.id) : null;
  const savedName = cachedProfile?.name || null;
  if (
    (!nameCandidate || nameCandidate.toLowerCase() === emailHandle) &&
    savedName &&
    !savedName.includes("@") &&
    !/\d/.test(savedName)
  ) {
    nameCandidate = savedName.trim();
  }

  const avatarPath =
    remoteProfile?.avatar_path ||
    meta.avatar_path ||
    cachedProfile?.avatar_path ||
    null;

  let avatarUrl =
    remoteProfile?.avatar_url ||
    meta.avatar_url ||
    cachedProfile?.avatar_url ||
    null;

  if (!avatarUrl && avatarPath) {
    avatarUrl = avatarService.getPublicAvatarUrl(avatarPath);
  }

  return {
    name: nameCandidate || remoteProfile?.full_name || "",
    email,
    role: remoteProfile?.role_title || cachedProfile?.role || "Personal vault",
    avatar_url: avatarUrl,
    avatar_path: avatarPath,
  };
}

function DashboardContent() {
  const searchParams = useSearchParams();
  const urlTab = searchParams.get("tab") as NavPage | null;
  const urlTheme = searchParams.get("theme");
  const urlResourceId = searchParams.get("resource");
  const isModalParam = searchParams.get("modal") === "capture";

  const [page, setPage] = React.useState<NavPage>(urlTab || "home");
  const [theme, setTheme] = React.useState<"light" | "dark">(
    urlTheme === "dark" ? "dark" : "light"
  );
  const [resources, setResources] = React.useState<FigmaResource[]>([]);
  const [collections, setCollections] = React.useState<CollectionItem[]>([]);
  const [selectedResource, setSelectedResource] = React.useState<FigmaResource | null>(null);
  const [isCaptureOpen, setIsCaptureOpen] = React.useState(isModalParam);
  const [searchQuery, setSearchQuery] = React.useState("");
  const [selectedCollection, setSelectedCollection] = React.useState<string>("All");
  const [searchRefreshTrigger, setSearchRefreshTrigger] = React.useState<number>(0);

  const triggerSearchRefresh = React.useCallback(() => {
    setSearchRefreshTrigger((prev) => prev + 1);
  }, []);
  const [toast, setToast] = React.useState(false);
  const [toastMessage, setToastMessage] = React.useState<{ text: string; tone: ToastTone } | null>(null);
  const toastTimerRef = React.useRef<number | undefined>(undefined);
  const [showReplayHint, setShowReplayHint] = React.useState(false);
  const showToast = React.useCallback<ShowToast>((text, tone = "success") => {
    setShowReplayHint(false);
    setToastMessage({ text, tone });
    window.clearTimeout(toastTimerRef.current);
    // Longer sentences stay long enough to be read
    toastTimerRef.current = window.setTimeout(
      () => setToastMessage(null),
      Math.max(tone === "error" ? 5000 : 3000, text.length * 60),
    );
  }, []);
  const [betaEligibility, setBetaEligibility] =
    React.useState<BetaEligibilityState | null>(null);
  const [isFeedbackOpen, setIsFeedbackOpen] = React.useState(false);

  // Authentication & Session State (Phase 02 & Phase 06)
  const [authUser, setAuthUser] = React.useState<User | null>(null);
  const [authSession, setAuthSession] = React.useState<Session | null>(null);
  const [authStatus, setAuthStatus] = React.useState<"initializing" | "authenticated" | "guest" | "signing_out">(
    authService.isConfigured() ? "initializing" : "guest"
  );
  const [isAuthModalOpen, setIsAuthModalOpen] = React.useState(false);
  const [authModalMode, setAuthModalMode] = React.useState<AuthModalMode>("sign-in");
  const [authNotice, setAuthNotice] = React.useState<string | null>(null);
  const [authWelcome, setAuthWelcome] = React.useState<{ id: string; name: string } | null>(null);

  // Migration & Sync State (Phase 02 & Polish)
  const [migrationAvailable, setMigrationAvailable] = React.useState(false);
  const [isMigrating, setIsMigrating] = React.useState(false);
  const [migrationProgress, setMigrationProgress] = React.useState({ current: 0, total: 0 });
  const [isOnline, setIsOnline] = React.useState<boolean>(true);
  const [syncError, setSyncError] = React.useState<boolean>(false);
  const [isSyncBannerDismissed, setIsSyncBannerDismissed] = React.useState<boolean>(false);
  const [isLocalBannerDismissed, setIsLocalBannerDismissed] = React.useState<boolean>(false);
  const [pendingSyncCount, setPendingSyncCount] = React.useState<number>(0);
  const [isSyncEngineActive, setIsSyncEngineActive] = React.useState<boolean>(false);
  const [enabledProviders, setEnabledProviders] = React.useState<AuthProvider[]>([]);
  const [startAccountDelete, setStartAccountDelete] = React.useState(false);
  const [linkingProvider, setLinkingProvider] = React.useState<AuthProvider | null>(null);
  const [verifiedLinkedProviders, setVerifiedLinkedProviders] = React.useState<AuthProvider[] | null>(null);

  // Authentication Lifecycle & Epoch Guards (AUTH-01, DATA-01)
  const authEpochRef = React.useRef(0);
  const activeUserIdRef = React.useRef<string | null | undefined>(undefined);
  const initialResolutionDoneRef = React.useRef(false);
  const isMountedRef = React.useRef(true);
  const recoveryStateRef = React.useRef<AccountRecoveryState>(createAccountRecoveryState());

  // User Profile State
  const [userProfile, setUserProfile] = React.useState<UserProfile>(DEFAULT_GUEST_PROFILE);

  // Synchronize theme from URL or localStorage and respond to OS changes when preference is "system"
  React.useEffect(() => {
    const applyResolvedTheme = (resolved: "light" | "dark") => {
      setTheme(resolved);
      if (resolved === "dark") {
        document.documentElement.classList.add("dark");
        document.documentElement.classList.remove("light");
      } else {
        document.documentElement.classList.remove("dark");
        document.documentElement.classList.add("light");
      }
    };

    try {
      const savedTheme = localStorage.getItem("devvault-theme");
      const rawTheme = urlTheme || savedTheme;
      if (rawTheme) {
        const resolved: "light" | "dark" =
          rawTheme === "system"
            ? window.matchMedia("(prefers-color-scheme: dark)").matches
              ? "dark"
              : "light"
            : rawTheme === "dark"
              ? "dark"
              : "light";
        applyResolvedTheme(resolved);
      }
    } catch {}

    if (typeof window === "undefined" || !window.matchMedia) return;
    const mql = window.matchMedia("(prefers-color-scheme: dark)");
    const onSystemThemeChange = (event: MediaQueryListEvent) => {
      try {
        const activeUrlTheme = new URLSearchParams(window.location.search).get("theme");
        const effectivePref = activeUrlTheme || localStorage.getItem("devvault-theme");
        if (effectivePref !== "system") return;
        applyResolvedTheme(event.matches ? "dark" : "light");
      } catch {}
    };
    mql.addEventListener("change", onSystemThemeChange);
    return () => mql.removeEventListener("change", onSystemThemeChange);
  }, [urlTheme]);

  // Synchronize profile, preferences, guest vault, and Supabase auth session once on mount
  React.useEffect(() => {
    isMountedRef.current = true;

    try {
      // Initialize font typography preference and display density
      const savedFont = localStorage.getItem("devvault-font-preference") || "newsreader";
      document.documentElement.setAttribute("data-font-pref", savedFont);
      const savedDensity = localStorage.getItem("devvault-density");
      if (savedDensity === "compact") {
        document.documentElement.classList.add("compact-density");
      } else {
        document.documentElement.classList.remove("compact-density");
      }

      // Initialize partitioned storage and quarantine any legacy shared keys
      partitionedStorage.quarantineLegacyDataIfNeeded();

      const initialGuestProfile = partitionedStorage.getUserProfile(null);
      if (initialGuestProfile) {
        setUserProfile({
          name: initialGuestProfile.name,
          email: initialGuestProfile.email,
          role: initialGuestProfile.role,
          avatar_url: initialGuestProfile.avatar_url ?? null,
          avatar_path: initialGuestProfile.avatar_path ?? null,
        });
      }
    } catch { }

    const loadGuestData = (epoch: number) => {
      if (!isMountedRef.current || authEpochRef.current !== epoch) return;
      setMigrationAvailable(false);
      // AUTH-02: partitionedStorage initializes demo fixtures only on first-ever visit (key === null)
      // and returns [] when a guest has explicitly cleared their vault (key === "[]").
      const guestRes = partitionedStorage.getUserResources(null);
      setResources(guestRes);

      const guestCols = partitionedStorage.getUserCollections(null);
      setCollections(guestCols);

      const guestProfile = partitionedStorage.getUserProfile(null);
      setUserProfile({
        name: guestProfile?.name || DEFAULT_GUEST_PROFILE.name,
        email: guestProfile?.email || DEFAULT_GUEST_PROFILE.email,
        role: guestProfile?.role || DEFAULT_GUEST_PROFILE.role,
        avatar_url: guestProfile?.avatar_url ?? null,
        avatar_path: guestProfile?.avatar_path ?? null,
      });
    };

    const loadAccountData = async (
      userId: string,
      session: Session,
      epoch: number
    ) => {
      // Invalidate in-memory query cache to guarantee user isolation
      resourceService.invalidateCache(userId);

      // Fast mount: load partitioned offline cache for this user without substituting demo collections (AUTH-02)
      const cachedRes = partitionedStorage.getUserResources(userId);
      const cachedCols = partitionedStorage.getUserCollections(userId);
      const cachedProfile = partitionedStorage.getUserProfile(userId);
      if (isMountedRef.current && authEpochRef.current === epoch) {
        setResources(cachedRes);
        setCollections(cachedCols);
        // On a new device the sign-in itself already carries a name, so nobody is greeted as a guest
        setUserProfile(
          cachedProfile?.name ? cachedProfile : resolveProfileDisplayName(null, session.user),
        );
      }

      // Fetch cloud profile, resources, and collections in parallel
      try {
        const [remoteProfile, resResult, colResult] = await Promise.all([
          authService.getProfile(userId),
          resourceService.fetchResourcesWithStatus(userId),
          collectionService.fetchCollectionsWithStatus(userId),
        ]);

        // Stale asynchronous response discarded if user or session transitioned
        if (!isMountedRef.current || authEpochRef.current !== epoch) {
          return;
        }

        const resolvedProfile = resolveProfileDisplayName(remoteProfile, session.user);
        setUserProfile(resolvedProfile);
        partitionedStorage.setUserProfile(userId, resolvedProfile);

        // AUTH-02: Authoritative empty cloud responses ([]) replace stale cached data;
        // failed cloud fetches preserve valid cached data.
        if (resResult.fromRemote) {
          setResources(resResult.items);
        }
        if (colResult.fromRemote) {
          setCollections(colResult.items);
        }

        // Check if local guest data is eligible for migration to this account
        const detection = migrationService.detectLocalData(userId);
        setMigrationAvailable(detection.hasData);
      } catch (err) {
        console.warn("[AuthLifecycle] Error fetching cloud data for user:", err);
      }
    };

    const handleAuthEvent = async (
      event: string,
      session: Session | null,
      user: User | null
    ) => {
      if (!isMountedRef.current) return;

      const currentUserId = user?.id ?? null;
      const previousUserId = activeUserIdRef.current;

      // 1. Initial Session Resolution
      if (event === "INITIAL_SESSION") {
        initialResolutionDoneRef.current = true;
        activeUserIdRef.current = currentUserId;
        authEpochRef.current += 1;
        const epoch = authEpochRef.current;

        setAuthSession(session);
        setAuthUser(user);

        if (user && session) {
          setAuthStatus("authenticated");
          const recoveryParams = authService.parseRecoveryUrlParams();
          if (recoveryParams.isRecovery) {
            recoveryStateRef.current = beginAccountRecovery(recoveryStateRef.current, user.id);
            authService.clearRecoveryUrlParams();
            setAuthModalMode("update-password");
            setIsAuthModalOpen(true);
          } else {
            recoveryStateRef.current = reconcileAccountRecovery(recoveryStateRef.current, user.id);
            // The page reloaded before a new password was chosen: carry on where they were
            if (isPasswordResetPending(user.id)) {
              recoveryStateRef.current = beginAccountRecovery(recoveryStateRef.current, user.id);
              setAuthModalMode("update-password");
              setIsAuthModalOpen(true);
            }
            await loadAccountData(user.id, session, epoch);
          }
        } else {
          recoveryStateRef.current = reconcileAccountRecovery(recoveryStateRef.current, null);
          setAuthStatus("guest");
          loadGuestData(epoch);
        }
        return;
      }

      // 2. Token Refreshed: Same user renewed access token in background
      if (event === "TOKEN_REFRESHED") {
        setAuthSession(session);
        setAuthUser(user);
        if (currentUserId && currentUserId === previousUserId) {
          // User identity is unchanged, do not trigger redundant data reload
          return;
        }
      }

      // 3. User Updated
      if (event === "USER_UPDATED") {
        setAuthSession(session);
        setAuthUser(user);
        if (user) {
          setUserProfile((prev) => resolveProfileDisplayName(null, user));
          if (recoveryStateRef.current.activeUserId === user.id && session) {
            recoveryStateRef.current = completeAccountRecovery(recoveryStateRef.current, user.id);
            authEpochRef.current += 1;
            const epoch = authEpochRef.current;
            await loadAccountData(user.id, session, epoch);
          }
        }
        return;
      }

      // 4. Password Recovery Flow (AUTH-RECOVERY-01)
      if (event === "PASSWORD_RECOVERY") {
        clearRecoveryErrorSnapshot();
        initialResolutionDoneRef.current = true;
        activeUserIdRef.current = currentUserId;
        authEpochRef.current += 1;
        recoveryStateRef.current = beginAccountRecovery(recoveryStateRef.current, user?.id ?? null);

        setAuthSession(session);
        setAuthUser(user);

        if (user && session) {
          setAuthStatus("authenticated");
          setPasswordResetPending(user.id);
          authService.clearRecoveryUrlParams();
          setAuthModalMode("update-password");
          setIsAuthModalOpen(true);
        }
        return;
      }

      // 5. Signed In (modal sign-in, signup, or cross-tab login)
      if (event === "SIGNED_IN") {
        if (currentUserId && currentUserId === previousUserId && initialResolutionDoneRef.current) {
          // Redundant event for already active user
          setAuthSession(session);
          setAuthUser(user);
          return;
        }

        initialResolutionDoneRef.current = true;
        activeUserIdRef.current = currentUserId;
        authEpochRef.current += 1;
        const epoch = authEpochRef.current;

        setAuthSession(session);
        setAuthUser(user);

        if (user && session) {
          setAuthStatus("authenticated");
          const recoveryParams = authService.parseRecoveryUrlParams();
          if (recoveryParams.isRecovery) {
            recoveryStateRef.current = beginAccountRecovery(recoveryStateRef.current, user.id);
            authService.clearRecoveryUrlParams();
            setAuthModalMode("update-password");
            setIsAuthModalOpen(true);
          } else {
            recoveryStateRef.current = reconcileAccountRecovery(recoveryStateRef.current, user.id);
            await loadAccountData(user.id, session, epoch);
          }
        }
        return;
      }

      // 6. Signed Out (explicit sign-out or cross-tab sign-out)
      if (event === "SIGNED_OUT" || !user) {
        setPasswordResetPending(null);
        recoveryStateRef.current = reconcileAccountRecovery(recoveryStateRef.current, null);
        if (previousUserId === null && initialResolutionDoneRef.current) {
          // Already in guest state, ignore redundant event
          return;
        }

        initialResolutionDoneRef.current = true;
        activeUserIdRef.current = null;
        authEpochRef.current += 1;
        const epoch = authEpochRef.current;

        // Isolate state immediately
        offlineSyncService.cancel();
        forgetReplayLink();
        setShowReplayHint(false);
        setPendingSyncCount(0);
        setIsSyncEngineActive(false);
        resourceService.invalidateCache();

        setAuthSession(null);
        setAuthUser(null);
        setAuthStatus("guest");

        loadGuestData(epoch);
        return;
      }
    };

    if (!authService.isConfigured()) {
      initialResolutionDoneRef.current = true;
      activeUserIdRef.current = null;
      loadGuestData(authEpochRef.current);
      setAuthStatus("guest");
      return () => {
        isMountedRef.current = false;
      };
    }

    // Coming back from GitHub or Google. Their errors are not recovery link errors.
    const providerReturn = takeProviderReturn();
    const providerName = providerReturn ? PROVIDER_NAMES[providerReturn.provider] : "";

    // Check for recovery link errors (e.g. expired or invalid recovery token)
    const recoveryParams = authService.parseRecoveryUrlParams();
    const recoveryErrorSnapshot = consumeRecoveryErrorSnapshot();
    const hasRecoveryError = Boolean(
      recoveryParams.error || recoveryParams.errorDescription || recoveryErrorSnapshot
    );
    const errorClassification = classifyOAuthOrRecoveryError(providerReturn, {
      isRecovery: recoveryParams.isRecovery,
      error: recoveryParams.error,
      errorCode: recoveryParams.errorCode,
      errorDescription: recoveryParams.errorDescription,
      snapshotCode: recoveryErrorSnapshot?.code ?? null,
      snapshotLinkingConflict: recoveryErrorSnapshot?.linkingConflict ?? false,
    });

    if (errorClassification.kind === "oauth_error") {
      authService.clearRecoveryUrlParams();
      if (errorClassification.mode === "link") {
        const msg = errorClassification.cancelled
          ? `${PROVIDER_NAMES[errorClassification.provider]} linking was cancelled.`
          : errorClassification.linkingConflict
            ? `This ${PROVIDER_NAMES[errorClassification.provider]} account is already linked to another DevVault user.`
            : `${PROVIDER_NAMES[errorClassification.provider]} could not be linked. Try again from Settings.`;
        showToast(msg, errorClassification.cancelled ? "info" : "error");
      } else {
        setAuthNotice(
          errorClassification.cancelled
            ? `${PROVIDER_NAMES[errorClassification.provider]} sign-in was cancelled. You can try again or use your email.`
            : errorClassification.linkingConflict
              ? `This ${PROVIDER_NAMES[errorClassification.provider]} account shares an email with an existing DevVault account. Sign in with your existing method (such as Google or email), then link ${PROVIDER_NAMES[errorClassification.provider]} from Settings.`
              : `${PROVIDER_NAMES[errorClassification.provider]} couldn’t sign you in. Try again or use your email.`
        );
        setAuthModalMode("sign-in");
        setIsAuthModalOpen(true);
      }
    } else if (errorClassification.kind === "recovery_error") {
      authService.clearRecoveryUrlParams();
      // Email links work once. Phones open the original link again when they switch to the
      // desktop site, so someone already signed in must not be sent to the reset screen.
      const showUsedLink = async () => {
        const session = await authService.getSession().catch(() => null);
        if (!isMountedRef.current) return;
        if (session?.user) {
          if (isPasswordResetPending(session.user.id)) return;
          showToast("That email link was already used or has expired. You’re still signed in.", "info");
          return;
        }
        setAuthNotice(recoveryErrorSnapshot?.message ?? SANITIZED_RECOVERY_ERROR_MESSAGE);
        setAuthModalMode("reset");
        setIsAuthModalOpen(true);
      };
      void showUsedLink();
    }

    // Subscribe to auth state updates
    const unsubscribe = authService.onAuthStateChange(handleAuthEvent);

    // Resolve initial session exactly once via fallback if INITIAL_SESSION is delayed
    const resolveInitialFallback = async () => {
      try {
        const session = await authService.getSession();
        if (!initialResolutionDoneRef.current && isMountedRef.current) {
          await handleAuthEvent("INITIAL_SESSION", session, session?.user ?? null);
        }
        if (providerReturn && !hasRecoveryError && !providerReturn.hasError && isMountedRef.current) {
          if (providerReturn.mode === "link") {
            if (providerReturn.expectedUserId && session?.user?.id !== providerReturn.expectedUserId) {
              showToast(`You switched accounts, so ${providerName} wasn’t linked. Try again from Settings.`, "error");
            } else if (isVerifiedOAuthExchange(providerReturn, session, hasRecoveryError)) {
              const identities = await authService.getLinkedIdentities().catch(() => []);
              const confirmedLinked =
                identities.some((id) => id.provider === providerReturn.provider) ||
                Boolean(session?.user?.identities?.some((id) => id.provider === providerReturn.provider));
              if (!isMountedRef.current) return;
              if (confirmedLinked) {
                const linkedList = identities
                  .map((id) => id.provider)
                  .filter((p): p is AuthProvider => p === "github" || p === "google");
                if (linkedList.length > 0) setVerifiedLinkedProviders(linkedList);
                showToast(`${providerName} linked to your DevVault account`);
              } else {
                showToast(`${providerName} could not be linked. Try again from Settings.`, "error");
              }
            } else if (providerReturn.answered && !providerReturn.expired) {
              showToast(`${providerName} could not be linked. Try again from Settings.`, "error");
            }
          } else if (isVerifiedOAuthExchange(providerReturn, session, hasRecoveryError)) {
            rememberSignInMethod(providerReturn.provider);
            const deleteReturn = session?.user ? takeDeleteJourney(session.user.id) : null;
            if (deleteReturn === "other") {
              showToast("You signed in with a different account, so nothing was deleted.", "error");
            } else if (deleteReturn === "same") {
              setPage("settings");
              setStartAccountDelete(true);
            } else {
              showToast(`Signed in with ${providerName}`);
            }
          } else if (providerReturn.answered && !providerReturn.expired && !session) {
            setAuthNotice(`${providerName} sign-in didn’t finish. Try again or use your email.`);
            setAuthModalMode("sign-in");
            setIsAuthModalOpen(true);
          }
        }
      } catch (err) {
        if (!initialResolutionDoneRef.current && isMountedRef.current) {
          initialResolutionDoneRef.current = true;
          activeUserIdRef.current = null;
          loadGuestData(authEpochRef.current);
          setAuthStatus("guest");
        }
      }
    };

    resolveInitialFallback();

    return () => {
      isMountedRef.current = false;
      unsubscribe();
    };
  }, [showToast]);

  React.useEffect(
    () =>
      onPasswordResetFinished((userId) => {
        if (!isAuthModalOpen || authModalMode !== "update-password" || authUser?.id !== userId) return;
        setIsAuthModalOpen(false);
        setAuthNotice(null);
        showToast("Your new password was saved in another tab.");
      }),
    [authModalMode, authUser?.id, isAuthModalOpen, showToast],
  );

  const isSameAuthSession = React.useCallback(
    (epoch: number, userId: string | null) =>
      isMountedRef.current &&
      authEpochRef.current === epoch &&
      activeUserIdRef.current === userId,
    []
  );

  // LS-02: Surface localStorage quota/write failures visibly rather than dropping silently
  React.useEffect(() => {
    let lastShownAt = 0;
    return partitionedStorage.subscribeStorageErrors((err) => {
      const now = Date.now();
      if (now - lastShownAt < 4000) return;
      lastShownAt = now;
      if (err.quotaExceeded) {
        showToast(
          "This browser’s storage is full. Recent changes could be lost if you close this page.",
          "error"
        );
      } else {
        showToast("Recent changes couldn’t be saved on this device. They could be lost if you close this page.", "error");
      }
    });
  }, [showToast]);

  // Network & Session Banner State (Polish Sprint)
  React.useEffect(() => {
    if (typeof window === "undefined") return;
    setIsOnline(navigator.onLine);
    try {
      setIsSyncBannerDismissed(sessionStorage.getItem("devvault-dismiss-sync-banner") === "true");
      setIsLocalBannerDismissed(sessionStorage.getItem("devvault-dismiss-local-banner") === "true");
    } catch { }

    const handleOnline = () => {
      setIsOnline(true);
      setSyncError(false);
      if (authUser) {
        offlineSyncService.synchronize(authUser.id).catch(() => {});
      }
    };
    const handleOffline = () => setIsOnline(false);

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [authUser]);

  // Offline Synchronization Queue Subscription
  React.useEffect(() => {
    storageReliability.setActiveUser(authUser?.id ?? null, authEpochRef.current);

    if (!authUser) {
      setPendingSyncCount(0);
      setIsSyncEngineActive(false);
      return;
    }

    offlineSyncService.getPendingCount(authUser.id).then(setPendingSyncCount).catch(() => {});

    const unsubscribe = offlineSyncService.subscribe((event) => {
      if (event.userId === authUser.id) {
        setPendingSyncCount(event.pendingCount);
        setIsSyncEngineActive(event.isSyncing);
        if (event.lastError || event.failedPermanentCount > 0 || event.storageDegraded) {
          setSyncError(true);
        } else if (!event.isSyncing && event.failedPermanentCount === 0 && !event.storageDegraded) {
          setSyncError(false);
        }

        if (!event.isSyncing && (event.syncedCount > 0 || event.failedCount > 0)) {
          if (isMountedRef.current && activeUserIdRef.current === authUser.id) {
            setResources(partitionedStorage.getUserResources(authUser.id));
            setCollections(partitionedStorage.getUserCollections(authUser.id));
            triggerSearchRefresh();
          }
        }
      }
    });

    if (navigator.onLine) {
      offlineSyncService.synchronize(authUser.id).catch(() => {});
    }

    return () => {
      unsubscribe();
    };
  }, [authUser, triggerSearchRefresh, showToast]);

  const syncStatus: SyncStatus = React.useMemo(() => {
    if (!isOnline) return "offline";
    if (isMigrating || isSyncEngineActive) return "syncing";
    if (syncError) return "error";
    if (pendingSyncCount > 0) return "syncing";
    if (authUser) {
      return migrationAvailable ? "local" : "synced";
    }
    return "local";
  }, [isOnline, isMigrating, isSyncEngineActive, syncError, pendingSyncCount, authUser, migrationAvailable]);

  React.useEffect(() => {
    let active = true;
    const controller =
      typeof AbortController !== "undefined" ? new AbortController() : null;

    setBetaEligibility(null);
    setIsFeedbackOpen(false);

    const userId = authUser?.id;
    if (!userId) {
      return;
    }

    fetchBetaEligibility(fetch, controller?.signal).then((result) => {
      if (active) {
        setBetaEligibility(result);
      }
    });

    return () => {
      active = false;
      controller?.abort();
    };
  }, [authUser?.id]);

  const handleOpenAuth = React.useCallback((mode: AuthModalMode = "sign-in") => {
    setAuthNotice(null);
    setAuthModalMode(mode);
    setIsAuthModalOpen(true);
  }, []);

  React.useEffect(() => {
    if (!authUser) {
      setVerifiedLinkedProviders(null);
      return;
    }
    let active = true;
    void authService.getEnabledProviders().then((enabled) => {
      if (active && enabled) setEnabledProviders(enabled);
    });
    void authService.getLinkedIdentities().then((identities) => {
      if (!active) return;
      const linked = identities
        .map((id) => id.provider)
        .filter((p): p is AuthProvider => p === "github" || p === "google");
      setVerifiedLinkedProviders(linked);
    }).catch(() => {});
    return () => {
      active = false;
    };
  }, [authUser]);

  const linkedProviders = React.useMemo<AuthProvider[]>(() => {
    if (!authUser) return [];
    if (verifiedLinkedProviders) return verifiedLinkedProviders;
    const fromIdentities = (authUser.identities ?? [])
      .map((id) => id.provider)
      .filter((p): p is AuthProvider => p === "github" || p === "google");
    if (fromIdentities.length > 0) return fromIdentities;
    const fromMeta = Array.isArray(authUser.app_metadata?.providers)
      ? authUser.app_metadata.providers.filter((p): p is AuthProvider => p === "github" || p === "google")
      : [];
    return fromMeta;
  }, [authUser, verifiedLinkedProviders]);

  const handleLinkProvider = React.useCallback(async (provider: AuthProvider) => {
    if (!authUser) {
      showToast("Sign in to DevVault before you link another account.", "info");
      return;
    }
    setLinkingProvider(provider);
    try {
      await authService.linkIdentityWithProvider(provider);
    } catch (err) {
      setLinkingProvider(null);
      showToast(plainError(err, `link ${PROVIDER_NAMES[provider]}`), "error");
    }
  }, [authUser, showToast]);

  const handleSignOut = React.useCallback(async () => {
    try {
      const prevUser = activeUserIdRef.current;
      authEpochRef.current += 1;
      const signOutEpoch = authEpochRef.current;
      activeUserIdRef.current = null;
      offlineSyncService.cancel();
      setPendingSyncCount(0);
      setIsSyncEngineActive(false);
      if (prevUser) {
        crossTabSync.publish("AUTH_SIGNED_OUT", prevUser, signOutEpoch);
      }
      await authService.signOut();
      setAuthUser(null);
      setAuthSession(null);
      setAuthStatus("guest");
      setMigrationAvailable(false);

      // Invalidate in-memory query cache on sign out
      resourceService.invalidateCache();

      // Restore guest data without resurrecting demo fixtures if guest cleared vault (AUTH-02)
      const guestRes = partitionedStorage.getUserResources(null);
      setResources(guestRes);

      const guestCols = partitionedStorage.getUserCollections(null);
      setCollections(guestCols);

      const guestProfile = partitionedStorage.getUserProfile(null);
      setUserProfile({
        name: guestProfile?.name || DEFAULT_GUEST_PROFILE.name,
        email: guestProfile?.email || DEFAULT_GUEST_PROFILE.email,
        role: guestProfile?.role || DEFAULT_GUEST_PROFILE.role,
        avatar_url: guestProfile?.avatar_url ?? null,
        avatar_path: guestProfile?.avatar_path ?? null,
      });

      showToast("You’re signed out");
    } catch (err) {
      console.warn("Sign out error:", err);
    }
  }, [showToast]);

  const handleConfirmWithProvider = React.useCallback(async (provider: AuthProvider) => {
    if (!authUser) return;
    await authService.signInWithProvider(provider, { deleteAccountOf: authUser.id });
  }, [authUser]);

  const handleDeleteAccount = React.useCallback(async (input: DeleteAccountInput) => {
    const userId = authUser?.id;
    if (!userId) throw new UserMessage("Sign in again to delete your account.");
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      throw new UserMessage("You’re offline. Connect to the internet to delete your account.");
    }

    const response = await fetch("/api/account/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      body: JSON.stringify(input),
    });
    if (!response.ok) {
      const problem = (await response.json().catch(() => null)) as { message?: string } | null;
      throw problem?.message ? new UserMessage(problem.message) : new Error(`HTTP ${response.status}`);
    }

    // The account is gone now. What follows only tidies this browser.
    offlineSyncService.cancel();
    await authService.forgetSession();
    await handleSignOut();
    await offlineQueueDB.clearAllForUser(userId).catch(() => undefined);
    partitionedStorage.forgetDeletedUser(userId);
    setPage("home");
    window.scrollTo({ top: 0 });
    showToast("Your account and everything in it is deleted");
  }, [authUser, handleSignOut, showToast]);

  const clearStartAccountDelete = React.useCallback(() => setStartAccountDelete(false), []);

  // Cross-tab synchronization subscription (LS-05)
  React.useEffect(() => {
    return crossTabSync.subscribe({
      getActiveUserId: () => activeUserIdRef.current ?? null,
      getAuthEpoch: () => authEpochRef.current,
      onEvent: (event) => {
        if (!isMountedRef.current) return;
        const targetUserId = activeUserIdRef.current ?? null;
        if (event.ownerUserId !== targetUserId) return;

        if (event.type === "RESOURCES_MUTATED") {
          setResources(partitionedStorage.getUserResources(targetUserId));
          triggerSearchRefresh();
        } else if (event.type === "COLLECTIONS_MUTATED") {
          setCollections(partitionedStorage.getUserCollections(targetUserId));
        } else if (event.type === "QUEUE_UPDATED" && targetUserId) {
          offlineSyncService
            .getPendingCount(targetUserId)
            .then((count) => {
              if (isMountedRef.current && activeUserIdRef.current === targetUserId) {
                setPendingSyncCount(count);
              }
            })
            .catch(() => {});
        } else if (event.type === "CACHE_INVALIDATED" && targetUserId) {
          resourceCache.invalidateUser(targetUserId, { suppressBroadcast: true });
          triggerSearchRefresh();
        } else if (event.type === "AUTH_SIGNED_OUT" && targetUserId !== null) {
          void handleSignOut();
        }
      },
    });
  }, [authUser, triggerSearchRefresh, handleSignOut]);

  // Local ?resource=<id> deep-link resolution without offline redirect loops (NET-04)
  const resolvedUrlResourceRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!urlResourceId) {
      resolvedUrlResourceRef.current = null;
      return;
    }
    if (authStatus === "initializing" || resolvedUrlResourceRef.current === urlResourceId) {
      return;
    }

    const activeUid = authUser?.id ?? null;
    const found =
      resources.find((r) => r.id === urlResourceId) ||
      partitionedStorage.getUserResources(activeUid).find((r) => r.id === urlResourceId);

    if (found) {
      resolvedUrlResourceRef.current = urlResourceId;
      setSelectedResource(found);
      return;
    }

    if (resources.length > 0 || authStatus === "guest" || (typeof navigator !== "undefined" && !navigator.onLine)) {
      resolvedUrlResourceRef.current = urlResourceId;
      showToast("That link isn’t in your vault", "error");
    }
  }, [urlResourceId, authStatus, authUser, resources, showToast]);

  const handleRunMigration = React.useCallback(async () => {
    if (!authUser) return;
    setIsMigrating(true);
    setSyncError(false);
    const migrationEpoch = authEpochRef.current;
    try {
      const detection = migrationService.detectLocalData(authUser.id);
      const res = await migrationService.migrateLocalToCloud(
        authUser.id,
        detection.resources.length > 0 ? detection.resources : resources,
        collections,
        {
          authEpoch: migrationEpoch,
          getAuthEpoch: () => authEpochRef.current,
          onProgress: (cur, tot) => setMigrationProgress({ current: cur, total: tot }),
        }
      );

      if (!isMountedRef.current || authEpochRef.current !== migrationEpoch) {
        return;
      }

      if (!res.isComplete || res.errors.length > 0) {
        console.warn("Migration incomplete or encountered errors:", res.errors);
        setSyncError(true);
        showToast(
          "Some links couldn’t be added to your account. They’re still on this device, so you can try again.",
          "error"
        );
      } else {
        setMigrationAvailable(false);
        setSyncError(false);
        showToast(`${res.migratedCount} link${res.migratedCount === 1 ? "" : "s"} added to your account`);
      }

      // Reload fresh data from PostgreSQL
      const refreshedResources = await resourceService.fetchResources(authUser.id);
      if (isMountedRef.current && authEpochRef.current === migrationEpoch && refreshedResources.length > 0) {
        setResources(refreshedResources);
      }
      const refreshedCols = await collectionService.fetchCollections(authUser.id);
      if (isMountedRef.current && authEpochRef.current === migrationEpoch && refreshedCols.length > 0) {
        setCollections(refreshedCols);
      }
    } catch (err) {
      console.warn("Migration failed:", err);
      if (isMountedRef.current && authEpochRef.current === migrationEpoch) {
        setSyncError(true);
        showToast("Your links couldn’t be added to your account. Check your connection and try again.", "error");
      }
    } finally {
      if (isMountedRef.current && authEpochRef.current === migrationEpoch) {
        setIsMigrating(false);
      }
    }
  }, [authUser, resources, collections, showToast]);

  const isThemeTransitioningRef = React.useRef(false);

  const handleToggleTheme = React.useCallback(
    (event?: React.MouseEvent<HTMLElement> | MouseEvent) => {
      if (isThemeTransitioningRef.current) return;
      isThemeTransitioningRef.current = true;

      const next = theme === "light" ? "dark" : "light";
      executeThemeTransition({
        nextTheme: next,
        event,
        applyTheme: () => {
          setTheme(next);
          try {
            localStorage.setItem("devvault-theme", next);
            const url = new URL(window.location.href);
            if (url.searchParams.has("theme")) {
              url.searchParams.delete("theme");
              window.history.replaceState(null, "", url.pathname + url.search + url.hash);
            }
            if (next === "dark") {
              document.documentElement.classList.add("dark");
              document.documentElement.classList.remove("light");
            } else {
              document.documentElement.classList.remove("dark");
              document.documentElement.classList.add("light");
            }
          } catch {}
        },
        onEnd: () => {
          isThemeTransitioningRef.current = false;
        },
      });
    },
    [theme]
  );

  // The welcome steps change the theme behind a closed door, so no page-wide reveal is needed
  const handleChooseTheme = React.useCallback((next: "light" | "dark") => {
    setTheme(next);
    document.documentElement.classList.toggle("dark", next === "dark");
    document.documentElement.classList.toggle("light", next === "light");
    try {
      localStorage.setItem("devvault-theme", next);
      const url = new URL(window.location.href);
      if (url.searchParams.has("theme")) {
        url.searchParams.delete("theme");
        window.history.replaceState(null, "", url.pathname + url.search + url.hash);
      }
    } catch {}
  }, []);

  const dismissedWelcomeUserIdRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (dismissedWelcomeUserIdRef.current && dismissedWelcomeUserIdRef.current !== (authUser?.id ?? null)) {
      dismissedWelcomeUserIdRef.current = null;
    }
  }, [authUser?.id]);

  // A new account that signed in outside the form: GitHub, Google or an email confirmation link
  React.useEffect(() => {
    if (
      authStatus !== "authenticated" ||
      isAuthModalOpen ||
      shouldSuppressWelcomeForRecovery(recoveryStateRef.current, authUser?.id ?? null)
    ) return;
    if (!authUser || !needsWelcome(authUser)) return;
    if (dismissedWelcomeUserIdRef.current === authUser.id) return;

    const capturedEpoch = authEpochRef.current;
    const capturedUserId = authUser.id;
    let cancelled = false;

    void (async () => {
      const freshUser = await authService.getUser();
      if (cancelled || !isSameAuthSession(capturedEpoch, capturedUserId)) return;
      if (dismissedWelcomeUserIdRef.current === capturedUserId) return;

      const resolvedUser = freshUser && freshUser.id === capturedUserId ? freshUser : authUser;
      if (!needsWelcome(resolvedUser)) {
        markWelcomed(resolvedUser.id);
        return;
      }

      const { full_name: fullName, name } = resolvedUser.user_metadata ?? {};
      setAuthNotice(null);
      setAuthWelcome({ id: resolvedUser.id, name: String(fullName ?? name ?? "") });
      setIsAuthModalOpen(true);
    })();

    return () => {
      cancelled = true;
    };
  }, [authStatus, authUser, isAuthModalOpen, isSameAuthSession]);

  const handleUpdateProfile = React.useCallback(async (updated: UserProfile) => {
    setUserProfile(updated);
    try {
      const activeId = authUser?.id || null;
      partitionedStorage.setUserProfile(activeId, {
        name: updated.name,
        email: updated.email,
        role: updated.role,
        avatar_url: updated.avatar_url ?? null,
        avatar_path: updated.avatar_path ?? null,
      });
    } catch { }

    // Persist to Supabase if authenticated
    if (authUser) {
      try {
        await authService.updateProfile(authUser.id, {
          ...(updated.name ? { full_name: updated.name } : {}),
          role_title: updated.role,
          avatar_url: updated.avatar_url ?? null,
          avatar_path: updated.avatar_path ?? null,
        });
      } catch (err) {
        console.warn("Error persisting profile update to Supabase:", err);
        showToast("Your profile changed on this device only. We couldn’t update your account, so try again later.", "error");
        return;
      }
    }

    showToast("Profile updated");
  }, [authUser, showToast]);

  React.useEffect(() => {
    if (isModalParam) {
      setIsCaptureOpen(true);
    }
  }, [isModalParam]);

  React.useEffect(() => {
    if (urlTab) {
      setPage(urlTab);
    }
  }, [urlTab]);

  const handleNavigate = React.useCallback((next: NavPage) => {
    setPage(next);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  const handleOpenSearch = React.useCallback(() => {
    setPage("library");
    window.setTimeout(() => {
      document.querySelector<HTMLInputElement>(".library-search input")?.focus();
    }, 60);
  }, []);

  const handleSelectCollection = React.useCallback((name: string) => {
    setSelectedCollection(name);
    setSearchQuery("");
    setPage("library");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  const saveResourceInternal = async (newRes: Partial<FigmaResource>): Promise<FigmaResource | void> => {
    const capturedEpoch = authEpochRef.current;
    const capturedUserId = authUser?.id || null;

    // Duplicate URL detection
    if (newRes.url && capturedUserId && isOnline) {
      const isDupe = await resourceService.checkDuplicateUrl(capturedUserId, newRes.url);
      if (!isSameAuthSession(capturedEpoch, capturedUserId)) return;
      if (isDupe) {
        showToast("This link is already in your vault", "info");
      }
    }

    let created: FigmaResource;
    try {
      created = await resourceService.createResource(capturedUserId, newRes, {
        skipLocalCache: true,
      });
    } catch (err) {
      if (!isSameAuthSession(capturedEpoch, capturedUserId)) return;
      showToast(plainError(err, "save this link"), "error");
      throw err;
    }

    // Always keep the originating user's partition updated, but abort React UI updates if session switched
    const existingForOwner = partitionedStorage.getUserResources(capturedUserId);
    const updatedForOwner = [created, ...existingForOwner.filter((r) => r.id !== created.id)];
    const writeRes = partitionedStorage.setUserResources(capturedUserId, updatedForOwner);

    if (!isSameAuthSession(capturedEpoch, capturedUserId)) {
      return;
    }

    const updatedResources = [created, ...resources.filter((r) => r.id !== created.id)];
    setResources(updatedResources);
    triggerSearchRefresh();

    if (!writeRes.ok) {
      showToast(
        capturedUserId && !created.isPendingSync
          ? "Link saved to your account. This browser’s storage is full, so it may not open offline."
          : "This browser’s storage is full, so this link could be lost if you close the page.",
        "error",
      );
    } else if (!isOnline || created.isPendingSync) {
      if (!offlineQueueDB.isDurable()) {
        showToast("This link isn’t fully saved yet. Keep this page open until you’re back online.", "error");
      } else {
        showToast("Saved on this device. It will sync when the connection is back.", "info");
      }
      if (capturedUserId) {
        setPendingSyncCount((c) => c + 1);
      }
    } else {
      // Guest vaults stay in this browser, so the cloud journey would not be true for them
      if (capturedUserId) rememberReplayLink(created);
      if (capturedUserId && shouldOfferReplay()) {
        countReplayHint();
        setToastMessage(null);
        setShowReplayHint(true);
      } else {
        showToast("Link saved to your vault");
      }
    }

    // Refresh collection counts if assigned to a shelf
    if (capturedUserId && created.collection && isOnline) {
      try {
        const colRes = await collectionService.fetchCollectionsWithStatus(capturedUserId);
        if (!isSameAuthSession(capturedEpoch, capturedUserId)) return;
        if (colRes.fromRemote) {
          setCollections(colRes.items);
        }
      } catch {}
    }

    return created;
  };

  const handleSaveFirstLink = async (url: URL): Promise<FirstLinkSaveResult> => {
    const capturedEpoch = authEpochRef.current;
    const capturedUserId = authUser?.id || null;
    if (!capturedUserId) {
      return {
        status: "aborted",
        message: "Please sign in again to save your first link.",
      };
    }

    let created: FigmaResource | void;
    try {
      const described = await describeLink(url, authSession?.access_token);
      if (!isSameAuthSession(capturedEpoch, capturedUserId)) {
        return {
          status: "aborted",
          message: "Your signed-in account changed. Please sign in again to continue.",
        };
      }
      created = await saveResourceInternal(described);
    } catch (err) {
      return {
        status: "failed",
        message: plainError(err, "save your link"),
      };
    }

    if (!created || !isSameAuthSession(capturedEpoch, capturedUserId)) {
      return {
        status: "aborted",
        message: "Your signed-in account changed. Please try again.",
      };
    }

    if (created.isMemoryOnlyPending || (created.isPendingSync && !offlineQueueDB.isDurable())) {
      return {
        status: "memory_only",
        message:
          "Your link isn’t fully saved yet. Check your connection and try again, or open your vault.",
      };
    }

    if (created.isPendingSync) {
      return { status: "durably_queued" };
    }

    return { status: "cloud_saved" };
  };

  const handleSaveResource = async (newRes: Partial<FigmaResource>): Promise<void> => {
    try {
      await saveResourceInternal(newRes);
    } catch (err) {
      throw err;
    }
  };

  const handleUpdateResource = React.useCallback(
    async (id: string, updates: Partial<FigmaResource>, remoteId?: string) => {
      const capturedEpoch = authEpochRef.current;
      const capturedUserId = authUser?.id || null;
      const previous = resources;

      // Optimistic update for currently active session
      const updatedResources = resources.map((r) =>
        r.id === id || (remoteId && r.remoteId === remoteId)
          ? { ...r, ...updates }
          : r
      );
      setResources(updatedResources);
      partitionedStorage.setUserResources(capturedUserId, updatedResources);
      triggerSearchRefresh();

      if (
        selectedResource &&
        (selectedResource.id === id || (remoteId && selectedResource.remoteId === remoteId))
      ) {
        setSelectedResource((prev) => (prev ? { ...prev, ...updates } : null));
      }

      try {
        await resourceService.updateResource(
          capturedUserId,
          id,
          updates,
          remoteId
        );
      } catch (err) {
        console.warn("Failed to persist update, rolling back:", err);
        partitionedStorage.setUserResources(capturedUserId, previous);
        if (!isSameAuthSession(capturedEpoch, capturedUserId)) return;
        setResources(previous);
        triggerSearchRefresh();
        showToast(plainError(err, "save your changes"), "error");
      }
    },
    [authUser, resources, selectedResource, showToast, triggerSearchRefresh, isSameAuthSession]
  );

  const handleDeleteResource = React.useCallback(
    async (id: string, url?: string, remoteId?: string) => {
      const capturedEpoch = authEpochRef.current;
      const capturedUserId = authUser?.id || null;
      const previous = resources;

      // Optimistic delete
      const updatedResources = resources.filter((r) =>
        remoteId ? r.remoteId !== remoteId : r.id !== id
      );
      setResources(updatedResources);
      partitionedStorage.setUserResources(capturedUserId, updatedResources);
      triggerSearchRefresh();

      if (
        selectedResource &&
        (selectedResource.id === id || (remoteId && selectedResource.remoteId === remoteId))
      ) {
        setSelectedResource(null);
      }

      try {
        await resourceService.deleteResource(
          capturedUserId,
          id,
          url,
          remoteId
        );
        // Refresh collection count
        if (capturedUserId) {
          const colRes = await collectionService.fetchCollectionsWithStatus(capturedUserId);
          if (!isSameAuthSession(capturedEpoch, capturedUserId)) return;
          if (colRes.fromRemote) {
            setCollections(colRes.items);
          }
        }
      } catch (err) {
        console.warn("Failed to delete resource, rolling back:", err);
        partitionedStorage.setUserResources(capturedUserId, previous);
        if (!isSameAuthSession(capturedEpoch, capturedUserId)) return;
        setResources(previous);
        triggerSearchRefresh();
        showToast(plainError(err, "delete this link"), "error");
      }
    },
    [authUser, resources, selectedResource, showToast, triggerSearchRefresh, isSameAuthSession]
  );

  const handleCreateCollection = React.useCallback(
    async (newCol: CollectionItem) => {
      const capturedEpoch = authEpochRef.current;
      const capturedUserId = authUser?.id || null;
      try {
        const created = await collectionService.createCollection(capturedUserId, newCol);
        if (!isSameAuthSession(capturedEpoch, capturedUserId)) return;
        const updatedCollections = [...collections.filter((c) => c.name !== created.name), created];
        setCollections(updatedCollections);
        partitionedStorage.setUserCollections(capturedUserId, updatedCollections);
        triggerSearchRefresh();
        showToast(`Shelf "${created.name}" created`);
      } catch (err) {
        if (!isSameAuthSession(capturedEpoch, capturedUserId)) return;
        console.warn("Failed to create collection:", err);
        showToast(plainError(err, "create the shelf"), "error");
      }
    },
    [authUser, collections, showToast, triggerSearchRefresh, isSameAuthSession]
  );

  const handleUpdateCollection = React.useCallback(
    async (oldName: string, updates: Partial<CollectionItem>) => {
      const capturedEpoch = authEpochRef.current;
      const capturedUserId = authUser?.id || null;
      try {
        if (updates.name && updates.name !== oldName) {
          await collectionService.renameCollection(capturedUserId, oldName, updates.name);
        }
        if (updates.note !== undefined || updates.tone !== undefined) {
          await collectionService.updateCollection(capturedUserId, updates.name || oldName, {
            note: updates.note,
            tone: updates.tone,
          });
        }
        if (!isSameAuthSession(capturedEpoch, capturedUserId)) return;

        const updatedCollections = collections.map((c) =>
          c.name === oldName ? { ...c, ...updates } : c
        );
        setCollections(updatedCollections);
        partitionedStorage.setUserCollections(capturedUserId, updatedCollections);

        // Rename collection reference in resources and partitioned storage
        if (updates.name && updates.name !== oldName) {
          const newName = updates.name;
          const updatedResources = resources.map((r) =>
            r.collection === oldName ? { ...r, collection: newName } : r
          );
          setResources(updatedResources);
          partitionedStorage.setUserResources(capturedUserId, updatedResources);

          if (selectedCollection === oldName) {
            setSelectedCollection(newName);
          }
        }
        resourceService.invalidateCache(capturedUserId || undefined);
        triggerSearchRefresh();
        showToast("Shelf updated");
      } catch (err) {
        if (!isSameAuthSession(capturedEpoch, capturedUserId)) return;
        console.warn("Failed to update collection:", err);
        showToast(plainError(err, "update the shelf"), "error");
      }
    },
    [authUser, collections, resources, selectedCollection, showToast, triggerSearchRefresh, isSameAuthSession]
  );

  const handleDeleteCollection = React.useCallback(
    async (name: string, id?: string) => {
      const capturedEpoch = authEpochRef.current;
      const capturedUserId = authUser?.id || null;
      try {
        await collectionService.deleteCollection(capturedUserId, name, id);
        if (!isSameAuthSession(capturedEpoch, capturedUserId)) return;

        const updatedCollections = collections.filter((c) =>
          id ? c.id !== id : c.name !== name
        );
        setCollections(updatedCollections);
        partitionedStorage.setUserCollections(capturedUserId, updatedCollections);

        const updatedResources = resources.map((r) =>
          r.collection === name ? { ...r, collection: undefined } : r
        );
        setResources(updatedResources);
        partitionedStorage.setUserResources(capturedUserId, updatedResources);

        if (selectedCollection === name) {
          setSelectedCollection("All");
        }

        resourceService.invalidateCache(capturedUserId || undefined);
        triggerSearchRefresh();
        showToast(`Shelf "${name}" deleted`);
      } catch (err) {
        if (!isSameAuthSession(capturedEpoch, capturedUserId)) return;
        console.warn("Failed to delete collection:", err);
        showToast(plainError(err, "delete the shelf"), "error");
      }
    },
    [authUser, collections, resources, selectedCollection, showToast, triggerSearchRefresh, isSameAuthSession]
  );

  const handleToggleStatus = async (id: string) => {
    const capturedEpoch = authEpochRef.current;
    const capturedUserId = authUser?.id || null;
    const target = resources.find((r) => r.id === id);
    const previous = resources;
    const prevSelected = selectedResource;
    const nextStatus = target?.status === "Completed" ? "Exploring" : "Completed";
    const nextProgress = target?.status === "Completed" ? 30 : 100;

    const updatedResources = resources.map((r) => {
      if (r.id === id) {
        const updated = {
          ...r,
          status: nextStatus as FigmaResource["status"],
          progress: nextProgress,
        };
        if (selectedResource?.id === id) {
          setSelectedResource(updated);
        }
        return updated;
      }
      return r;
    });

    setResources(updatedResources);
    partitionedStorage.setUserResources(capturedUserId, updatedResources);
    triggerSearchRefresh();

    try {
      await resourceService.updateResource(
        capturedUserId,
        id,
        {
          status: nextStatus as FigmaResource["status"],
          progress: nextProgress,
          url: target?.url,
          title: target?.title,
        },
        target?.remoteId
      );
    } catch (err) {
      console.warn("Failed to persist status toggle, rolling back:", err);
      partitionedStorage.setUserResources(capturedUserId, previous);
      if (!isSameAuthSession(capturedEpoch, capturedUserId)) return;
      setResources(previous);
      setSelectedResource(prevSelected);
      triggerSearchRefresh();
      showToast(plainError(err, "update the status"), "error");
    }
  };

  const handleToggleBookmark = async (id: string) => {
    const capturedEpoch = authEpochRef.current;
    const capturedUserId = authUser?.id || null;
    const target = resources.find((r) => r.id === id);
    const previous = resources;
    const prevSelected = selectedResource;
    const isCurrentlyBookmarked = Boolean(target?.pinned || target?.favorite);
    const next = !isCurrentlyBookmarked;

    const updatedResources = resources.map((r) => {
      if (r.id === id) {
        const updated = { ...r, pinned: next, favorite: next };
        if (selectedResource?.id === id) {
          setSelectedResource(updated);
        }
        return updated;
      }
      return r;
    });

    setResources(updatedResources);
    partitionedStorage.setUserResources(capturedUserId, updatedResources);
    triggerSearchRefresh();

    try {
      await resourceService.updateResource(
        capturedUserId,
        id,
        {
          pinned: next,
          favorite: next,
          url: target?.url,
          title: target?.title,
        },
        target?.remoteId
      );
    } catch (err) {
      console.warn("Failed to persist bookmark toggle, rolling back:", err);
      partitionedStorage.setUserResources(capturedUserId, previous);
      if (!isSameAuthSession(capturedEpoch, capturedUserId)) return;
      setResources(previous);
      setSelectedResource(prevSelected);
      triggerSearchRefresh();
      showToast(plainError(err, "update the bookmark"), "error");
    }
  };

  const handleUpdateNotes = async (id: string, notes: string) => {
    const capturedEpoch = authEpochRef.current;
    const capturedUserId = authUser?.id || null;
    const target = resources.find((r) => r.id === id);
    const previous = resources;
    const prevSelected = selectedResource;

    const updatedResources = resources.map((r) => {
      if (r.id === id) {
        const updated = { ...r, notes };
        if (selectedResource?.id === id) {
          setSelectedResource(updated);
        }
        return updated;
      }
      return r;
    });

    setResources(updatedResources);
    partitionedStorage.setUserResources(capturedUserId, updatedResources);
    triggerSearchRefresh();

    try {
      await resourceService.updateResource(
        capturedUserId,
        id,
        {
          notes,
          url: target?.url,
          title: target?.title,
        },
        target?.remoteId
      );
    } catch (err) {
      console.warn("Failed to persist notes update, rolling back:", err);
      partitionedStorage.setUserResources(capturedUserId, previous);
      if (!isSameAuthSession(capturedEpoch, capturedUserId)) return;
      setResources(previous);
      setSelectedResource(prevSelected);
      triggerSearchRefresh();
      showToast(plainError(err, "save your notes"), "error");
    }
  };

  const handleRemoveFromQueue = React.useCallback(async (id: string) => {
    const target = resources.find((r) => r.id === id);
    if (!target) return;

    const capturedEpoch = authEpochRef.current;
    const capturedUserId = authUser?.id || null;
    const prevResources = resources;

    // Optimistically update React state
    const updatedResources = resources.map((r) =>
      r.id === id ? { ...r, status: "Completed" as const, progress: 100 } : r
    );
    setResources(updatedResources);

    // Persist to partitioned storage immediately
    partitionedStorage.setUserResources(capturedUserId, updatedResources);
    triggerSearchRefresh();

    try {
      await resourceService.updateResource(
        capturedUserId,
        id,
        {
          status: "Completed",
          progress: 100,
          url: target.url,
          title: target.title,
        },
        target.remoteId
      );
      if (!isSameAuthSession(capturedEpoch, capturedUserId)) return;
      showToast("Marked as explored");
    } catch (err) {
      console.warn("[ExploreQueue] Failed to persist queue removal:", err);
      partitionedStorage.setUserResources(capturedUserId, prevResources);
      if (!isSameAuthSession(capturedEpoch, capturedUserId)) return;
      setResources(prevResources);
      triggerSearchRefresh();
      showToast(plainError(err, "mark this as explored"), "error");
    }
  }, [authUser, resources, showToast, triggerSearchRefresh, isSameAuthSession]);

  const handleExportData = () => {
    const payload = createVaultBackupPayload({
      resources,
      collections,
      userProfile,
    });
    const dataStr =
      "data:text/json;charset=utf-8," +
      encodeURIComponent(JSON.stringify(payload, null, 2));
    const downloadAnchor = document.createElement("a");
    downloadAnchor.setAttribute("href", dataStr);
    downloadAnchor.setAttribute("download", `devvault-backup-${new Date().toISOString().split("T")[0]}.json`);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
  };

  const handleImportData = React.useCallback((file: File) => {
    if (!file) return;

    if (!file.name.endsWith(".json") && file.type && file.type !== "application/json") {
      showToast("That isn’t a DevVault backup. Choose a file you downloaded from Settings.", "error");
      return;
    }

    const capturedEpoch = authEpochRef.current;
    const capturedUserId = authUser?.id || null;
    const baseResources = resources;
    const baseCollections = collections;

    const reader = new FileReader();
    reader.onload = async (e) => {
      try {
        const text = e.target?.result as string;
        let parsedBackup;
        try {
          parsedBackup = parseAndNormalizeVaultBackup(text, baseResources, baseCollections);
        } catch (parseErr) {
          if (!isSameAuthSession(capturedEpoch, capturedUserId)) return;
          console.warn("[ImportData] Unreadable backup:", parseErr);
          showToast("This file isn’t a DevVault backup we can read. Choose one you downloaded from Settings.", "error");
          return;
        }

        const {
          resources: validImportedResources,
          collections: validImportedCollections,
          userProfile: importedProfile,
          skippedDuplicateCount,
          skippedInvalidCount,
        } = parsedBackup;

        if (validImportedResources.length === 0 && validImportedCollections.length === 0) {
          if (!isSameAuthSession(capturedEpoch, capturedUserId)) return;
          if (skippedDuplicateCount > 0) {
            showToast("Everything in this backup is already in your vault", "info");
          } else if (skippedInvalidCount > 0) {
            showToast("Nothing was imported. The links in this file couldn’t be read.", "error");
          } else {
            showToast("This backup is empty, so nothing was imported", "info");
          }
          return;
        }

        // Guest import: single local write with quota verification
        if (!capturedUserId) {
          const mergedResources = [...baseResources, ...validImportedResources];
          const mergedCollections = [...baseCollections, ...validImportedCollections];
          const resWrite = partitionedStorage.setUserResources(null, mergedResources);
          const colWrite = partitionedStorage.setUserCollections(null, mergedCollections);

          if (!isSameAuthSession(capturedEpoch, capturedUserId)) return;
          setResources(mergedResources);
          setCollections(mergedCollections);
          triggerSearchRefresh();

          if (importedProfile?.name) {
            handleUpdateProfile({
              name: importedProfile.name,
              email: importedProfile.email || userProfile.email,
              role: importedProfile.role || userProfile.role,
              avatar_url: importedProfile.avatar_url ?? null,
              avatar_path: importedProfile.avatar_path ?? null,
            });
          }

          if (!resWrite.ok || !colWrite.ok) {
            showToast("This browser’s storage is full, so the imported links could be lost if you close the page.", "error");
            return;
          }

          const resSummary = `${validImportedResources.length} link${validImportedResources.length === 1 ? "" : "s"}`;
          const skipSummary = skippedDuplicateCount > 0 ? ` (${skippedDuplicateCount} already in your vault)` : "";
          showToast(`Imported ${resSummary}${skipSummary}`);
          return;
        }

        // Authenticated import (LS-03 & DM-03): await cloud persistence FIRST (skipping inner
        // createResource cache writes to prevent double localStorage writes), then write once.
        let failedCollectionsCount = 0;
        const persistedCollections: CollectionItem[] = [];
        for (const col of validImportedCollections) {
          try {
            const createdCol = await collectionService.createCollection(capturedUserId, col);
            persistedCollections.push(createdCol);
          } catch (colErr) {
            failedCollectionsCount++;
            console.warn("[ImportData] Cloud collection persist error:", col.name, colErr);
            persistedCollections.push(col);
          }
        }

        let failedCloudCount = 0;
        let queuedPendingCount = 0;
        const finalizedResources: FigmaResource[] = [];

        for (const res of validImportedResources) {
          try {
            const created = await resourceService.createResource(
              capturedUserId,
              {
                ...res,
                id: res.id,
                remoteId: res.remoteId,
              },
              { skipLocalCache: true }
            );
            if (created.isPendingSync) {
              queuedPendingCount++;
            }
            finalizedResources.push(created);
          } catch (cloudErr) {
            failedCloudCount++;
            console.warn("[ImportData] Cloud persist error for resource:", res.title, cloudErr);
            // Preserve locally with explicit pending/unsynced status
            finalizedResources.push({ ...res, isPendingSync: true });
          }
        }

        // Persist once to capturedUserId's own partition (never cross-contaminates active session)
        const existingForOwner = partitionedStorage.getUserResources(capturedUserId);
        const existingOwnerIds = new Set(existingForOwner.map((r) => r.id));
        const mergedOwnerResources = [
          ...existingForOwner,
          ...finalizedResources.filter((r) => !existingOwnerIds.has(r.id)),
        ];
        const resWrite = partitionedStorage.setUserResources(capturedUserId, mergedOwnerResources);

        const existingColsForOwner = partitionedStorage.getUserCollections(capturedUserId);
        const existingColNames = new Set(existingColsForOwner.map((c) => c.name.toLowerCase()));
        const mergedOwnerCollections = [
          ...existingColsForOwner,
          ...persistedCollections.filter((c) => !existingColNames.has(c.name.toLowerCase())),
        ];
        const colWrite = partitionedStorage.setUserCollections(capturedUserId, mergedOwnerCollections);

        // AUTH-01: Do not mutate React UI or show toasts if user signed out/switched mid-import
        if (!isSameAuthSession(capturedEpoch, capturedUserId)) {
          return;
        }

        setResources(mergedOwnerResources);
        setCollections(mergedOwnerCollections);
        if (queuedPendingCount > 0) {
          setPendingSyncCount((c) => c + queuedPendingCount);
        }
        triggerSearchRefresh();

        if (importedProfile?.name) {
          handleUpdateProfile({
            name: importedProfile.name,
            email: importedProfile.email || userProfile.email,
            role: importedProfile.role || userProfile.role,
            avatar_url: importedProfile.avatar_url ?? null,
            avatar_path: importedProfile.avatar_path ?? null,
          });
        }

        if (!resWrite.ok || !colWrite.ok) {
          showToast("Import finished, but this browser’s storage is full. Some links may not open offline.", "error");
          return;
        }

        if (failedCloudCount > 0 || failedCollectionsCount > 0) {
          showToast(
            "Your backup is on this device, but some of it couldn’t be added to your account.",
            "error"
          );
        } else if (queuedPendingCount > 0) {
          showToast(
            "Your backup is on this device. It will sync when the connection is back.",
            "info"
          );
        } else {
          const resSummary = `${finalizedResources.length} link${finalizedResources.length === 1 ? "" : "s"}`;
          const skipSummary = skippedDuplicateCount > 0 ? ` (${skippedDuplicateCount} already in your vault)` : "";
          showToast(`Imported ${resSummary}${skipSummary}`);
        }
      } catch (err) {
        if (!isSameAuthSession(capturedEpoch, capturedUserId)) return;
        console.error("[ImportData] Unexpected import error:", err);
        showToast("The backup couldn’t be imported. Please try again.", "error");
      }
    };

    reader.onerror = () => {
      if (!isSameAuthSession(capturedEpoch, capturedUserId)) return;
      showToast("The file couldn’t be opened. Please try again.", "error");
    };

    reader.readAsText(file);
  }, [authUser, resources, collections, userProfile, handleUpdateProfile, showToast, triggerSearchRefresh, isSameAuthSession]);

  const handleClearData = React.useCallback(async () => {
    const capturedEpoch = authEpochRef.current;
    const activeUserId = authUser?.id || null;
    const isOnline = typeof navigator !== "undefined" ? navigator.onLine !== false : true;

    await executeClearVault({
      userId: activeUserId,
      supabase: activeUserId ? getBrowserSupabase() : null,
      isOnline,
      onClearLocal: async () => {
        partitionedStorage.clearUserData(activeUserId);

        try {
          await offlineQueueDB.clearAllForUser(activeUserId);
        } catch (err) {
          console.warn("[ClearData] Error clearing offline queue:", err);
        }

        resourceService.invalidateCache(activeUserId || undefined);
        if (!isSameAuthSession(capturedEpoch, activeUserId)) return;

        setResources([]);
        setCollections([]);
        triggerSearchRefresh();
      },
    });
  }, [authUser, triggerSearchRefresh, isSameAuthSession]);

  const exploreCount = resources.filter((r) => r.status !== "Completed").length;
  const exploredCount = resources.filter((r) => r.status === "Completed").length;
  const vaultSizeKb = Math.max(12, Math.round(JSON.stringify({ resources, collections }).length / 1024));

  return (
    <AppShell
      page={page}
      onPage={handleNavigate}
      onCapture={() => setIsCaptureOpen(true)}
      onSearch={handleOpenSearch}
      exploreCount={exploreCount}
      onSelectCollection={handleSelectCollection}
      userProfile={userProfile}
      theme={theme}
      onTheme={handleToggleTheme}
      isAuthenticated={Boolean(authUser)}
      onOpenAuth={handleOpenAuth}
      onSignOut={handleSignOut}
      syncStatus={syncStatus}
      canSubmitBetaFeedback={canUserAccessBetaFeedback(betaEligibility)}
      onOpenFeedback={() => setIsFeedbackOpen(true)}
    >
      {page === "home" && (
        <HomeView
          resources={resources}
          collections={collections}
            onCapture={() => setIsCaptureOpen(true)}
            onOpenResource={setSelectedResource}
            onNavigate={handleNavigate}
            onToggleBookmark={handleToggleBookmark}
            userProfile={userProfile}
          />
      )}

      {page === "library" && (
        <LibraryView
          resources={resources}
          collections={collections}
          query={searchQuery}
          onQueryChange={setSearchQuery}
          selectedCollection={selectedCollection}
          onSelectCollection={setSelectedCollection}
          searchRefreshTrigger={searchRefreshTrigger}
          onCapture={() => setIsCaptureOpen(true)}
          onOpenResource={setSelectedResource}
          onToggleBookmark={handleToggleBookmark}
          onToast={showToast}
          userId={authUser?.id || null}
        />
      )}

      {page === "explore" && (
        <ExploreView
          resources={resources}
          onOpenResource={setSelectedResource}
          onRemoveFromQueue={handleRemoveFromQueue}
        />
      )}

      {page === "collections" && (
        <CollectionsView
          collections={collections}
          onOpenCollection={(col) => handleSelectCollection(col.name)}
          onCreateCollection={handleCreateCollection}
          onUpdateCollection={handleUpdateCollection}
          onDeleteCollection={handleDeleteCollection}
        />
      )}

      {page === "activity" && (
        <ActivityView
          resources={resources}
          collections={collections}
          userId={authUser?.id}
        />
      )}

      {page === "settings" && (
        <SettingsView
          theme={theme}
          onTheme={handleToggleTheme}
          onExportData={handleExportData}
          onImportData={handleImportData}
          onClearData={handleClearData}
          onDeleteAccount={handleDeleteAccount}
          onConfirmWithProvider={handleConfirmWithProvider}
          hasPassword={
            authUser?.identities?.length
              ? authUser.identities.some((identity) => identity.provider === "email")
              : Boolean(authUser?.app_metadata?.providers?.includes("email"))
          }
          isConfirmedByProvider={Boolean(
            authUser && hasFreshProviderSignIn(authSession?.access_token, authUser.id)
          )}
          startWithAccountDelete={startAccountDelete}
          onAccountDeleteStarted={clearStartAccountDelete}
          onToast={showToast}
          userProfile={userProfile}
          onUpdateProfile={handleUpdateProfile}
          resourcesCount={resources.length}
          collectionsCount={collections.length}
          exploredCount={exploredCount}
          vaultSizeKb={vaultSizeKb}
          isAuthenticated={Boolean(authUser)}
          authUserId={authUser?.id || null}
          authEmail={authUser?.email || null}
          accountCreatedAt={authUser?.created_at || null}
          syncStatus={syncStatus}
          onOpenAuth={handleOpenAuth}
          onSignOut={handleSignOut}
          enabledProviders={enabledProviders}
          linkedProviders={linkedProviders}
          linkingProvider={linkingProvider}
          onLinkProvider={handleLinkProvider}
          onMigrateLocal={handleRunMigration}
          migrationAvailable={migrationAvailable}
          isMigrating={isMigrating}
          migrationProgress={migrationProgress}
        />
      )}

      {/* Authentication Modal */}
      {isAuthModalOpen && (
        <AuthModal
          isOpen={isAuthModalOpen}
          onClose={() => {
            if (authModalMode === "update-password") setPasswordResetPending(null);
            setIsAuthModalOpen(false);
            setAuthNotice(null);
            setAuthWelcome(null);
          }}
          initialMode={authModalMode}
          notice={authNotice}
          welcome={authWelcome}
          currentUserId={authUser?.id ?? null}
          onDismissWelcome={(userId) => {
            if (userId) dismissedWelcomeUserIdRef.current = userId;
          }}
          theme={theme}
          onThemeChange={handleChooseTheme}
          onFirstLink={handleSaveFirstLink}
          onSuccess={() => {
            if (authModalMode === "update-password") {
              showToast("Your new password is saved");
            } else {
              showToast("You’re signed in");
            }
          }}
        />
      )}

      {/* Resource Detail Drawer */}
      {selectedResource && (
        <ResourceDetailDrawer
          resource={selectedResource}
          onClose={() => setSelectedResource(null)}
          onToggleStatus={handleToggleStatus}
          onToggleBookmark={handleToggleBookmark}
          onUpdateNotes={handleUpdateNotes}
          onUpdateResource={handleUpdateResource}
          onDeleteResource={handleDeleteResource}
          onToast={showToast}
        />
      )}

      {/* Quick Capture Modal */}
      {isCaptureOpen && (
        <QuickCaptureModal
          isOpen={isCaptureOpen}
          onClose={() => setIsCaptureOpen(false)}
          onSaveResource={handleSaveResource}
          existingResources={resources}
          collections={collections}
          session={authSession}
        />
      )}

      {/* Beta Feedback Modal */}
      {canUserAccessBetaFeedback(betaEligibility) && isFeedbackOpen && (
        <BetaFeedbackModal
          isOpen={isFeedbackOpen}
          onClose={() => setIsFeedbackOpen(false)}
          appVersion="1.0.0"
          routeContext={`/${page}`}
          syncStatus={syncStatus}
          userId={authUser?.id ?? null}
          onToast={showToast}
        />
      )}

      {/* Cloud Migration Toast (Modern UI/UX Toast for Phone and Desktop) */}
      {authUser && migrationAvailable && !isSyncBannerDismissed && (
        <div className="vault-sync-toast" role="status" aria-live="polite">
          <div className="vault-sync-toast-content">
            <div className="vault-sync-toast-icon">
              <Icon name="upload" size={17} />
            </div>
            <div className="vault-sync-toast-body">
              <div className="vault-sync-toast-header">
                <span className="vault-sync-toast-title">Add your links to your account</span>
                <button
                  type="button"
                  className="vault-sync-toast-close"
                  onClick={() => {
                    setIsSyncBannerDismissed(true);
                    try {
                      sessionStorage.setItem("devvault-dismiss-sync-banner", "true");
                    } catch { }
                  }}
                  aria-label="Dismiss toast"
                  title="Dismiss"
                >
                  <Icon name="x" size={14} />
                </button>
              </div>
              <p className="vault-sync-toast-text">
                Some links are saved only on this device. Add them to your account to use them everywhere.
              </p>
              {isMigrating && (
                <div className="vault-sync-toast-progress">
                  <div
                    className="vault-sync-toast-progress-bar"
                    style={{
                      width: `${(migrationProgress.current / Math.max(migrationProgress.total, 1)) * 100}%`,
                    }}
                  />
                </div>
              )}
              <div className="vault-sync-toast-actions">
                <button
                  type="button"
                  className="vault-sync-btn-primary"
                  disabled={isMigrating}
                  onClick={handleRunMigration}
                >
                  {isMigrating
                    ? `Adding ${migrationProgress.current} of ${migrationProgress.total}…`
                    : "Add links"}
                </button>
                <button
                  type="button"
                  className="vault-sync-btn-secondary"
                  disabled={isMigrating}
                  onClick={() => {
                    setIsSyncBannerDismissed(true);
                    try {
                      sessionStorage.setItem("devvault-dismiss-sync-banner", "true");
                    } catch { }
                  }}
                >
                  Later
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Local Mode Invitation Toast */}
      {!authUser && !isLocalBannerDismissed && (
        <div className="vault-sync-toast local-mode-toast" role="status" aria-live="polite">
          <div className="vault-sync-toast-content">
            <div className="vault-sync-toast-icon">
              <Icon name="log-in" size={17} />
            </div>
            <div className="vault-sync-toast-body">
              <div className="vault-sync-toast-header">
                <span className="vault-sync-toast-title">You’re not signed in</span>
                <button
                  type="button"
                  className="vault-sync-toast-close"
                  onClick={() => {
                    setIsLocalBannerDismissed(true);
                    try {
                      sessionStorage.setItem("devvault-dismiss-local-banner", "true");
                    } catch { }
                  }}
                  aria-label="Dismiss notice"
                  title="Dismiss"
                >
                  <Icon name="x" size={14} />
                </button>
              </div>
              <p className="vault-sync-toast-text">
                Your links are saved on this device only. Sign in or create an account to back them up and use them everywhere.
              </p>
              <div className="vault-sync-toast-actions">
                <button
                  type="button"
                  className="vault-sync-btn-primary"
                  onClick={() => handleOpenAuth("sign-in")}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  className="vault-sync-btn-secondary"
                  onClick={() => handleOpenAuth("sign-up")}
                >
                  Create Account
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Save Resource Toast */}
      {toast && (
        <div className="save-toast" role="status" aria-live="polite">
          <span>
            <Icon name="check" />
          </span>
          <div>
            <b>Saved to your vault</b>
            <small>Ready whenever you are.</small>
          </div>
          <button
            onClick={() => {
              setToast(false);
              handleNavigate("library");
            }}
          >
            View
          </button>
        </div>
      )}

      {/* After-save link to /how-it-works, shown for the first few saves only */}
      {showReplayHint && <SavedLinkHint onClose={() => setShowReplayHint(false)} />}

      {/* Generic Feedback Toast */}
      {toastMessage && (
        <div
          className="save-toast"
          data-tone={toastMessage.tone}
          role={toastMessage.tone === "error" ? "alert" : "status"}
          aria-live={toastMessage.tone === "error" ? "assertive" : "polite"}
        >
          <span>
            <Icon name={toastMessage.tone === "success" ? "check" : toastMessage.tone === "error" ? "alert-circle" : "info"} />
          </span>
          <div>
            <b>{toastMessage.text}</b>
          </div>
          <button onClick={() => setToastMessage(null)}>Dismiss</button>
        </div>
      )}

      {/* PWA Mobile Contextual Install Banner */}
      <MobileInstallBanner />

      {/* iOS Safari Manual Installation Guidance Modal */}
      <IOSInstallModal />
    </AppShell>
  );
}

export default function DashboardPage() {
  return (
    <Suspense fallback={null}>
      <DashboardContent />
    </Suspense>
  );
}
