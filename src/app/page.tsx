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
import { AuthModal, type AuthModalMode } from "@/components/auth/auth-modal";
import { Icon } from "@/components/shared/icon";
import { authService } from "@/services/auth-service";
import { avatarService } from "@/services/avatar-service";
import { resourceService } from "@/services/resource-service";
import { collectionService } from "@/services/collection-service";
import { migrationService } from "@/services/migration-service";
import { offlineSyncService } from "@/services/offline-sync-service";
import { offlineQueueDB } from "@/lib/offline/offline-queue-db";
import { partitionedStorage, DEFAULT_GUEST_PROFILE } from "@/lib/storage/partitioned-storage";
import { getBrowserSupabase } from "@/lib/supabase/client";
import { MobileInstallBanner } from "@/components/pwa/mobile-install-banner";
import { IOSInstallModal } from "@/components/pwa/ios-install-modal";
import { executeThemeTransition } from "@/lib/theme-transition";
import { type User, type Session } from "@supabase/supabase-js";
import {
  INITIAL_FIGMA_RESOURCES,
  INITIAL_COLLECTIONS,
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
  const email = remoteProfile?.email || user?.email || "alex@devvault.app";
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
    name: nameCandidate || remoteProfile?.full_name || "Alex Lin",
    email,
    role: remoteProfile?.role_title || cachedProfile?.role || "Personal vault",
    avatar_url: avatarUrl,
    avatar_path: avatarPath,
  };
}

function DashboardContent() {
  const searchParams = useSearchParams();
  const urlTab = searchParams.get("tab") as NavPage | null;
  const urlTheme = searchParams.get("theme") as "light" | "dark" | null;
  const isModalParam = searchParams.get("modal") === "capture";

  const [page, setPage] = React.useState<NavPage>(urlTab || "home");
  const [theme, setTheme] = React.useState<"light" | "dark">(urlTheme || "light");
  const [resources, setResources] = React.useState<FigmaResource[]>(INITIAL_FIGMA_RESOURCES);
  const [collections, setCollections] = React.useState<CollectionItem[]>(INITIAL_COLLECTIONS);
  const [selectedResource, setSelectedResource] = React.useState<FigmaResource | null>(null);
  const [isCaptureOpen, setIsCaptureOpen] = React.useState(isModalParam);
  const [searchQuery, setSearchQuery] = React.useState("");
  const [selectedCollection, setSelectedCollection] = React.useState<string>("All");
  const [searchRefreshTrigger, setSearchRefreshTrigger] = React.useState<number>(0);

  const triggerSearchRefresh = React.useCallback(() => {
    setSearchRefreshTrigger((prev) => prev + 1);
  }, []);
  const [toast, setToast] = React.useState(false);
  const [toastMessage, setToastMessage] = React.useState<string | null>(null);

  // Authentication & Session State (Phase 02 & Phase 06)
  const [authUser, setAuthUser] = React.useState<User | null>(null);
  const [authSession, setAuthSession] = React.useState<Session | null>(null);
  const [authStatus, setAuthStatus] = React.useState<"initializing" | "authenticated" | "guest" | "signing_out">(
    authService.isConfigured() ? "initializing" : "guest"
  );
  const [isAuthModalOpen, setIsAuthModalOpen] = React.useState(false);
  const [authModalMode, setAuthModalMode] = React.useState<AuthModalMode>("sign-in");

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

  // Authentication Lifecycle & Epoch Guards (AUTH-01, DATA-01)
  const authEpochRef = React.useRef(0);
  const activeUserIdRef = React.useRef<string | null | undefined>(undefined);
  const initialResolutionDoneRef = React.useRef(false);
  const isMountedRef = React.useRef(true);
  const isPasswordRecoveryActiveRef = React.useRef(false);

  // User Profile State
  const [userProfile, setUserProfile] = React.useState<UserProfile>({
    name: "Alex Lin",
    email: "alex@devvault.app",
    role: "Personal vault",
  });

  // Synchronize profile & theme from localStorage and Supabase session
  React.useEffect(() => {
    isMountedRef.current = true;

    try {
      const savedTheme = localStorage.getItem("devvault-theme") as "light" | "dark" | null;
      const activeTheme = urlTheme || savedTheme;
      if (activeTheme) {
        setTheme(activeTheme);
        if (activeTheme === "dark") {
          document.documentElement.classList.add("dark");
          document.documentElement.classList.remove("light");
        } else {
          document.documentElement.classList.remove("dark");
          document.documentElement.classList.add("light");
        }
      }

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
      const guestRes = partitionedStorage.getUserResources(null);
      setResources(guestRes.length > 0 ? guestRes : INITIAL_FIGMA_RESOURCES);

      const guestCols = partitionedStorage.getUserCollections(null);
      setCollections(guestCols.length > 0 ? guestCols : INITIAL_COLLECTIONS);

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

      // Fast mount: load partitioned offline cache for this user immediately without flashing guest data
      const cachedRes = partitionedStorage.getUserResources(userId);
      const cachedCols = partitionedStorage.getUserCollections(userId);
      const cachedProfile = partitionedStorage.getUserProfile(userId);
      if (isMountedRef.current && authEpochRef.current === epoch) {
        setResources(cachedRes);
        setCollections(cachedCols.length > 0 ? cachedCols : INITIAL_COLLECTIONS);
        if (cachedProfile) {
          setUserProfile(cachedProfile);
        }
      }

      // Fetch cloud profile, resources, and collections in parallel
      try {
        const [remoteProfile, cloudResources, cloudCollections] = await Promise.all([
          authService.getProfile(userId),
          resourceService.fetchResources(userId),
          collectionService.fetchCollections(userId),
        ]);

        // Stale asynchronous response discarded if user or session transitioned
        if (!isMountedRef.current || authEpochRef.current !== epoch) {
          return;
        }

        const resolvedProfile = resolveProfileDisplayName(remoteProfile, session.user);
        setUserProfile(resolvedProfile);
        partitionedStorage.setUserProfile(userId, resolvedProfile);
        if (cloudResources.length > 0) {
          setResources(cloudResources);
        }
        if (cloudCollections.length > 0) {
          setCollections(cloudCollections);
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
            isPasswordRecoveryActiveRef.current = true;
            authService.clearRecoveryUrlParams();
            setAuthModalMode("update-password");
            setIsAuthModalOpen(true);
          } else {
            await loadAccountData(user.id, session, epoch);
          }
        } else {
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
          if (isPasswordRecoveryActiveRef.current && session) {
            isPasswordRecoveryActiveRef.current = false;
            authEpochRef.current += 1;
            const epoch = authEpochRef.current;
            await loadAccountData(user.id, session, epoch);
          }
        }
        return;
      }

      // 4. Password Recovery Flow (AUTH-RECOVERY-01)
      if (event === "PASSWORD_RECOVERY") {
        initialResolutionDoneRef.current = true;
        activeUserIdRef.current = currentUserId;
        authEpochRef.current += 1;
        isPasswordRecoveryActiveRef.current = true;

        setAuthSession(session);
        setAuthUser(user);

        if (user && session) {
          setAuthStatus("authenticated");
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
            isPasswordRecoveryActiveRef.current = true;
            authService.clearRecoveryUrlParams();
            setAuthModalMode("update-password");
            setIsAuthModalOpen(true);
          } else {
            await loadAccountData(user.id, session, epoch);
          }
        }
        return;
      }

      // 6. Signed Out (explicit sign-out or cross-tab sign-out)
      if (event === "SIGNED_OUT" || !user) {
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

    // Check for recovery link errors (e.g. expired or invalid recovery token)
    const recoveryParams = authService.parseRecoveryUrlParams();
    if (recoveryParams.error || recoveryParams.errorDescription) {
      const errorMsg = recoveryParams.errorDescription || "Password recovery link has expired or is invalid. Please request a new one.";
      setToastMessage(errorMsg);
      setToast(true);
      authService.clearRecoveryUrlParams();
      setAuthModalMode("reset");
      setIsAuthModalOpen(true);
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
  }, [urlTheme]);

  const showToast = React.useCallback((message: string) => {
    setToastMessage(message);
    window.setTimeout(() => setToastMessage(null), 3000);
  }, []);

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
        if (event.lastError) {
          setSyncError(true);
        }
      }
    });

    if (navigator.onLine) {
      offlineSyncService.synchronize(authUser.id).catch(() => {});
    }

    return () => {
      unsubscribe();
    };
  }, [authUser]);

  const syncStatus: "synced" | "local" | "syncing" | "error" | "offline" = React.useMemo(() => {
    if (!isOnline) return "offline";
    if (isMigrating || isSyncEngineActive) return "syncing";
    if (syncError) return "error";
    if (pendingSyncCount > 0) return "syncing";
    if (authUser) {
      return migrationAvailable ? "local" : "synced";
    }
    return "local";
  }, [isOnline, isMigrating, isSyncEngineActive, syncError, pendingSyncCount, authUser, migrationAvailable]);

  const handleOpenAuth = React.useCallback((mode: AuthModalMode = "sign-in") => {
    setAuthModalMode(mode);
    setIsAuthModalOpen(true);
  }, []);

  const handleSignOut = React.useCallback(async () => {
    try {
      authEpochRef.current += 1;
      activeUserIdRef.current = null;
      offlineSyncService.cancel();
      setPendingSyncCount(0);
      setIsSyncEngineActive(false);
      await authService.signOut();
      setAuthUser(null);
      setAuthSession(null);
      setAuthStatus("guest");
      setMigrationAvailable(false);

      // Invalidate in-memory query cache on sign out
      resourceService.invalidateCache();

      // Restore guest data so unauthenticated view does not leak cloud data
      const guestRes = partitionedStorage.getUserResources(null);
      setResources(guestRes.length > 0 ? guestRes : INITIAL_FIGMA_RESOURCES);

      const guestCols = partitionedStorage.getUserCollections(null);
      setCollections(guestCols.length > 0 ? guestCols : INITIAL_COLLECTIONS);

      const guestProfile = partitionedStorage.getUserProfile(null);
      setUserProfile({
        name: guestProfile?.name || DEFAULT_GUEST_PROFILE.name,
        email: guestProfile?.email || DEFAULT_GUEST_PROFILE.email,
        role: guestProfile?.role || DEFAULT_GUEST_PROFILE.role,
        avatar_url: guestProfile?.avatar_url ?? null,
        avatar_path: guestProfile?.avatar_path ?? null,
      });

      showToast("Signed out of vault");
    } catch (err) {
      console.warn("Sign out error:", err);
    }
  }, [showToast]);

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
          `Migration incomplete: ${res.unresolvedCount} unresolved, ${res.errors.length} error(s).`
        );
      } else {
        setMigrationAvailable(false);
        setSyncError(false);
        showToast(`Migrated ${res.migratedCount} resources to cloud vault`);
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
        showToast("Migration failed. Please check network.");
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
          full_name: updated.name,
          role_title: updated.role,
          avatar_url: updated.avatar_url ?? null,
          avatar_path: updated.avatar_path ?? null,
        });
      } catch (err) {
        console.warn("Error persisting profile update to Supabase:", err);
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

  const handleSaveResource = async (newRes: Partial<FigmaResource>) => {
    const activeUserId = authUser?.id || null;

    // Duplicate URL detection
    if (newRes.url && authUser && isOnline) {
      const isDupe = await resourceService.checkDuplicateUrl(authUser.id, newRes.url);
      if (isDupe) {
        showToast("Notice: URL already in your vault");
      }
    }

    let created: FigmaResource;
    try {
      created = await resourceService.createResource(activeUserId, newRes);
    } catch (err) {
      console.warn("Failed to capture resource:", err);
      const message = err instanceof Error ? err.message : "Failed to capture resource";
      showToast(message);
      throw err;
    }

    const updatedResources = [created, ...resources];
    setResources(updatedResources);
    partitionedStorage.setUserResources(activeUserId, updatedResources);
    triggerSearchRefresh();

    if (!isOnline || created.isPendingSync) {
      if (!offlineQueueDB.isDurable()) {
        showToast("Saved in-memory only (will not survive refresh). Reconnect to sync.");
      } else {
        showToast("Saved locally (pending cloud sync)");
      }
      if (authUser) {
        setPendingSyncCount((c) => c + 1);
      }
    } else {
      showToast("Resource captured to vault");
    }

    // Refresh collection counts if assigned to a shelf
    if (authUser && created.collection && isOnline) {
      try {
        const refreshedCols = await collectionService.fetchCollections(authUser.id);
        if (refreshedCols.length > 0) {
          setCollections(refreshedCols);
          partitionedStorage.setUserCollections(authUser.id, refreshedCols);
        }
      } catch {}
    }
  };

  const handleUpdateResource = React.useCallback(
    async (id: string, updates: Partial<FigmaResource>, remoteId?: string) => {
      const previous = resources;
      const activeUserId = authUser?.id || null;
      // Optimistic update
      const updatedResources = resources.map((r) =>
        r.id === id || (remoteId && r.remoteId === remoteId)
          ? { ...r, ...updates }
          : r
      );
      setResources(updatedResources);
      partitionedStorage.setUserResources(activeUserId, updatedResources);
      triggerSearchRefresh();

      if (
        selectedResource &&
        (selectedResource.id === id || (remoteId && selectedResource.remoteId === remoteId))
      ) {
        setSelectedResource((prev) => (prev ? { ...prev, ...updates } : null));
      }

      try {
        await resourceService.updateResource(
          activeUserId,
          id,
          updates,
          remoteId
        );
      } catch (err) {
        console.warn("Failed to persist update, rolling back:", err);
        setResources(previous);
        partitionedStorage.setUserResources(activeUserId, previous);
        triggerSearchRefresh();
        showToast("Update failed. Reverting changes.");
      }
    },
    [authUser, resources, selectedResource, showToast, triggerSearchRefresh]
  );

  const handleDeleteResource = React.useCallback(
    async (id: string, url?: string, remoteId?: string) => {
      const previous = resources;
      const activeUserId = authUser?.id || null;
      // Optimistic delete
      const updatedResources = resources.filter((r) =>
        remoteId ? r.remoteId !== remoteId : r.id !== id
      );
      setResources(updatedResources);
      partitionedStorage.setUserResources(activeUserId, updatedResources);
      triggerSearchRefresh();

      if (
        selectedResource &&
        (selectedResource.id === id || (remoteId && selectedResource.remoteId === remoteId))
      ) {
        setSelectedResource(null);
      }

      try {
        await resourceService.deleteResource(
          activeUserId,
          id,
          url,
          remoteId
        );
        // Refresh collection count
        if (authUser) {
          const refreshedCols = await collectionService.fetchCollections(authUser.id);
          if (refreshedCols.length > 0) {
            setCollections(refreshedCols);
            partitionedStorage.setUserCollections(authUser.id, refreshedCols);
          }
        }
      } catch (err) {
        console.warn("Failed to delete resource, rolling back:", err);
        setResources(previous);
        partitionedStorage.setUserResources(activeUserId, previous);
        triggerSearchRefresh();
        showToast("Delete failed. Reverting.");
      }
    },
    [authUser, resources, selectedResource, showToast, triggerSearchRefresh]
  );

  const handleCreateCollection = React.useCallback(
    async (newCol: CollectionItem) => {
      const activeUserId = authUser?.id || null;
      try {
        const created = await collectionService.createCollection(activeUserId, newCol);
        const updatedCollections = [...collections.filter((c) => c.name !== created.name), created];
        setCollections(updatedCollections);
        partitionedStorage.setUserCollections(activeUserId, updatedCollections);
        triggerSearchRefresh();
        showToast(`Shelf "${created.name}" created`);
      } catch (err) {
        console.warn("Failed to create collection:", err);
        showToast("Failed to create shelf.");
      }
    },
    [authUser, collections, showToast, triggerSearchRefresh]
  );

  const handleUpdateCollection = React.useCallback(
    async (oldName: string, updates: Partial<CollectionItem>) => {
      const activeUserId = authUser?.id || null;
      try {
        if (updates.name && updates.name !== oldName) {
          await collectionService.renameCollection(activeUserId, oldName, updates.name);
        }
        if (updates.note !== undefined || updates.tone !== undefined) {
          await collectionService.updateCollection(activeUserId, updates.name || oldName, {
            note: updates.note,
            tone: updates.tone,
          });
        }
        const updatedCollections = collections.map((c) =>
          c.name === oldName ? { ...c, ...updates } : c
        );
        setCollections(updatedCollections);
        partitionedStorage.setUserCollections(activeUserId, updatedCollections);

        // Rename collection reference in resources and partitioned storage
        if (updates.name && updates.name !== oldName) {
          const newName = updates.name;
          const updatedResources = resources.map((r) =>
            r.collection === oldName ? { ...r, collection: newName } : r
          );
          setResources(updatedResources);
          partitionedStorage.setUserResources(activeUserId, updatedResources);

          if (selectedCollection === oldName) {
            setSelectedCollection(newName);
          }
        }
        resourceService.invalidateCache(activeUserId || undefined);
        triggerSearchRefresh();
        showToast("Shelf updated");
      } catch (err) {
        console.warn("Failed to update collection:", err);
        showToast("Failed to update shelf.");
      }
    },
    [authUser, collections, resources, selectedCollection, showToast, triggerSearchRefresh]
  );

  const handleDeleteCollection = React.useCallback(
    async (name: string, id?: string) => {
      const activeUserId = authUser?.id || null;
      try {
        await collectionService.deleteCollection(activeUserId, name, id);
        const updatedCollections = collections.filter((c) =>
          id ? c.id !== id : c.name !== name
        );
        setCollections(updatedCollections);
        partitionedStorage.setUserCollections(activeUserId, updatedCollections);

        const updatedResources = resources.map((r) =>
          r.collection === name ? { ...r, collection: undefined } : r
        );
        setResources(updatedResources);
        partitionedStorage.setUserResources(activeUserId, updatedResources);

        if (selectedCollection === name) {
          setSelectedCollection("All");
        }

        resourceService.invalidateCache(activeUserId || undefined);
        triggerSearchRefresh();
        showToast(`Shelf "${name}" deleted`);
      } catch (err) {
        console.warn("Failed to delete collection:", err);
        showToast("Failed to delete shelf.");
      }
    },
    [authUser, collections, resources, selectedCollection, showToast, triggerSearchRefresh]
  );

  const handleToggleStatus = async (id: string) => {
    const target = resources.find((r) => r.id === id);
    const previous = resources;
    const prevSelected = selectedResource;
    const nextStatus = target?.status === "Completed" ? "Exploring" : "Completed";
    const nextProgress = target?.status === "Completed" ? 30 : 100;
    const activeUserId = authUser?.id || null;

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
    partitionedStorage.setUserResources(activeUserId, updatedResources);
    triggerSearchRefresh();

    try {
      await resourceService.updateResource(
        activeUserId,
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
      setResources(previous);
      setSelectedResource(prevSelected);
      partitionedStorage.setUserResources(activeUserId, previous);
      triggerSearchRefresh();
      showToast("Status update failed. Reverting changes.");
    }
  };

  const handleToggleBookmark = async (id: string) => {
    const target = resources.find((r) => r.id === id);
    const previous = resources;
    const prevSelected = selectedResource;
    const isCurrentlyBookmarked = Boolean(target?.pinned || target?.favorite);
    const next = !isCurrentlyBookmarked;
    const activeUserId = authUser?.id || null;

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
    partitionedStorage.setUserResources(activeUserId, updatedResources);
    triggerSearchRefresh();

    try {
      await resourceService.updateResource(
        activeUserId,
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
      setResources(previous);
      setSelectedResource(prevSelected);
      partitionedStorage.setUserResources(activeUserId, previous);
      triggerSearchRefresh();
      showToast("Bookmark update failed. Reverting changes.");
    }
  };

  const handleUpdateNotes = async (id: string, notes: string) => {
    const target = resources.find((r) => r.id === id);
    const previous = resources;
    const prevSelected = selectedResource;
    const activeUserId = authUser?.id || null;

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
    partitionedStorage.setUserResources(activeUserId, updatedResources);
    triggerSearchRefresh();

    try {
      await resourceService.updateResource(
        activeUserId,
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
      setResources(previous);
      setSelectedResource(prevSelected);
      partitionedStorage.setUserResources(activeUserId, previous);
      triggerSearchRefresh();
      showToast("Notes update failed. Reverting changes.");
    }
  };

  const handleRemoveFromQueue = React.useCallback(async (id: string) => {
    const target = resources.find((r) => r.id === id);
    if (!target) return;

    // Snapshot previous resources for optimistic rollback
    const prevResources = resources;

    // Optimistically update React state
    const updatedResources = resources.map((r) =>
      r.id === id ? { ...r, status: "Completed" as const, progress: 100 } : r
    );
    setResources(updatedResources);

    // Persist to partitioned storage immediately
    const activeUserId = authUser?.id || null;
    partitionedStorage.setUserResources(activeUserId, updatedResources);
    triggerSearchRefresh();

    try {
      await resourceService.updateResource(
        activeUserId,
        id,
        {
          status: "Completed",
          progress: 100,
          url: target.url,
          title: target.title,
        },
        target.remoteId
      );
      showToast("Marked as explored");
    } catch (err) {
      console.warn("[ExploreQueue] Failed to persist queue removal:", err);
      // Rollback on failure
      setResources(prevResources);
      partitionedStorage.setUserResources(activeUserId, prevResources);
      triggerSearchRefresh();
      showToast("Failed to update resource");
    }
  }, [authUser, resources, showToast, triggerSearchRefresh]);

  const handleExportData = () => {
    const dataStr =
      "data:text/json;charset=utf-8," +
      encodeURIComponent(JSON.stringify({ resources, collections, userProfile }, null, 2));
    const downloadAnchor = document.createElement("a");
    downloadAnchor.setAttribute("href", dataStr);
    downloadAnchor.setAttribute("download", `devvault-backup-${new Date().toISOString().split("T")[0]}.json`);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
  };

  const handleImportData = React.useCallback((file: File) => {
    if (!file) return;

    // Check file type or extension
    if (!file.name.endsWith(".json") && file.type && file.type !== "application/json") {
      showToast("Please select a valid JSON backup file");
      return;
    }

    const reader = new FileReader();
    reader.onload = async (e) => {
      try {
        const text = e.target?.result as string;
        if (!text || typeof text !== "string") {
          showToast("Backup file is empty");
          return;
        }

        let parsed: any;
        try {
          parsed = JSON.parse(text);
        } catch {
          showToast("Failed to parse backup JSON: invalid syntax");
          return;
        }

        if (!parsed || typeof parsed !== "object") {
          showToast("Invalid backup format: expected JSON object");
          return;
        }

        const rawResources = Array.isArray(parsed.resources) ? parsed.resources : [];
        const rawCollections = Array.isArray(parsed.collections) ? parsed.collections : [];

        if (rawResources.length === 0 && rawCollections.length === 0) {
          showToast("Backup file contains no resources or collections to import");
          return;
        }

        const activeUserId = authUser?.id || null;

        // 1. Sanitize & normalize incoming resources
        const existingUrlSet = new Set(
          resources
            .map((r) => (r.url ? r.url.trim().toLowerCase().replace(/\/$/, "") : ""))
            .filter(Boolean)
        );
        const existingIdSet = new Set(resources.map((r) => r.id));

        const validImportedResources: FigmaResource[] = [];
        let skippedDuplicateCount = 0;

        const validKinds: Record<string, FigmaResource["kind"]> = {
          motion: "motion",
          github: "github",
          video: "video",
          youtube: "video",
          article: "article",
          docs: "docs",
          documentation: "docs",
          instagram: "instagram",
        };

        for (const item of rawResources) {
          if (!item || typeof item !== "object") continue;
          const title = typeof item.title === "string" ? item.title.trim() : "";
          const url = typeof item.url === "string" ? item.url.trim() : "";
          if (!title || !url) continue;

          const normalizedUrl = url.toLowerCase().replace(/\/$/, "");
          if (existingUrlSet.has(normalizedUrl)) {
            skippedDuplicateCount++;
            continue;
          }

          // Generate or validate canonical UUID
          const candidateId =
            typeof item.id === "string" && partitionedStorage.isValidUuid(item.id)
              ? item.id.trim()
              : typeof item.remoteId === "string" && partitionedStorage.isValidUuid(item.remoteId)
              ? item.remoteId.trim()
              : typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
              ? crypto.randomUUID()
              : `res_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

          if (existingIdSet.has(candidateId)) {
            skippedDuplicateCount++;
            continue;
          }

          let domain = typeof item.domain === "string" ? item.domain : "";
          if (!domain && url) {
            try {
              domain = new URL(url).hostname.replace(/^www\./, "");
            } catch {
              domain = "web";
            }
          }

          const rawKind = typeof item.kind === "string" ? item.kind.toLowerCase() : "";
          const kind: FigmaResource["kind"] = validKinds[rawKind] || "article";
          const source = typeof item.source === "string" && item.source ? item.source : domain || "Web";

          const status: "To explore" | "Exploring" | "Completed" =
            item.status === "Completed"
              ? "Completed"
              : item.status === "Exploring" || item.status === "In progress"
              ? "Exploring"
              : "To explore";

          const progress =
            typeof item.progress === "number"
              ? Math.min(100, Math.max(0, item.progress))
              : status === "Completed"
              ? 100
              : 0;

          const collection =
            typeof item.collection === "string"
              ? item.collection
              : Array.isArray(item.collections) && typeof item.collections[0] === "string"
              ? item.collections[0]
              : undefined;

          const resource: FigmaResource = {
            id: candidateId,
            remoteId: partitionedStorage.isValidUuid(candidateId) ? candidateId : undefined,
            title,
            url,
            kind,
            source,
            domain,
            description: typeof item.description === "string" ? item.description : "",
            length: typeof item.length === "string" ? item.length : "5 min read",
            category: typeof item.category === "string" ? item.category : "Design",
            status,
            progress,
            tags: Array.isArray(item.tags) ? item.tags.filter((t: any) => typeof t === "string") : [],
            collection,
            notes: typeof item.notes === "string" ? item.notes : "",
            saved: typeof item.saved === "string" ? item.saved : "Just now",
            pinned: Boolean(item.pinned),
            favorite: Boolean(item.favorite),
            createdAt: typeof item.createdAt === "string" ? item.createdAt : new Date().toISOString(),
            updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : new Date().toISOString(),
          };

          existingUrlSet.add(normalizedUrl);
          existingIdSet.add(candidateId);
          validImportedResources.push(resource);
        }

        // 2. Sanitize & normalize incoming collections
        const existingColNames = new Set(collections.map((c) => c.name.trim().toLowerCase()));
        const validImportedCollections: CollectionItem[] = [];
        const validTones: CollectionItem["tone"][] = ["rust", "ink", "sage", "sand", "paper"];

        for (const col of rawCollections) {
          if (!col || typeof col !== "object") continue;
          const name = typeof col.name === "string" ? col.name.trim() : "";
          if (!name) continue;

          if (existingColNames.has(name.toLowerCase())) {
            continue; // Collection shelf already exists
          }

          const colId =
            typeof col.id === "string" && partitionedStorage.isValidUuid(col.id)
              ? col.id.trim()
              : typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
              ? crypto.randomUUID()
              : `col_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

          const tone: CollectionItem["tone"] = validTones.includes(col.tone) ? col.tone : "paper";
          const note =
            typeof col.note === "string"
              ? col.note
              : typeof col.description === "string"
              ? col.description
              : "";

          validImportedCollections.push({
            id: colId,
            name,
            count: typeof col.count === "number" ? col.count : 0,
            note,
            tone,
          });
          existingColNames.add(name.toLowerCase());
        }

        // 3. Merge and update state
        const mergedResources = [...resources, ...validImportedResources];
        const mergedCollections = [...collections, ...validImportedCollections];

        setResources(mergedResources);
        setCollections(mergedCollections);

        // 4. Persist to partitioned storage
        partitionedStorage.setUserResources(activeUserId, mergedResources);
        partitionedStorage.setUserCollections(activeUserId, mergedCollections);
        triggerSearchRefresh();

        // 5. If authenticated, persist imported resources to Supabase
        if (authUser && validImportedResources.length > 0) {
          (async () => {
            for (const res of validImportedResources) {
              try {
                await resourceService.createResource(authUser.id, {
                  title: res.title,
                  url: res.url,
                  category: res.category,
                  kind: res.kind,
                  source: res.source,
                  domain: res.domain,
                  description: res.description,
                  status: res.status,
                  progress: res.progress,
                  notes: res.notes,
                  tags: res.tags,
                  collection: res.collection,
                  saved: res.saved,
                  pinned: res.pinned,
                  favorite: res.favorite,
                });
              } catch (cloudErr) {
                console.warn("[ImportData] Cloud persist error for resource:", res.title, cloudErr);
              }
            }
          })();
        }

        // 6. Optional profile restore
        if (parsed.userProfile && typeof parsed.userProfile === "object" && parsed.userProfile.name) {
          handleUpdateProfile({
            name: String(parsed.userProfile.name),
            email: String(parsed.userProfile.email || userProfile.email),
            role: String(parsed.userProfile.role || userProfile.role),
            avatar_url: parsed.userProfile.avatar_url || null,
            avatar_path: parsed.userProfile.avatar_path || null,
          });
        }

        // 7. Toast feedback
        if (validImportedResources.length === 0 && validImportedCollections.length === 0) {
          if (skippedDuplicateCount > 0) {
            showToast(`All ${skippedDuplicateCount} resources already exist in your vault`);
          } else {
            showToast("No valid records found in backup");
          }
        } else {
          const resSummary = `${validImportedResources.length} resource${validImportedResources.length === 1 ? "" : "s"}`;
          const skipSummary = skippedDuplicateCount > 0 ? ` (${skippedDuplicateCount} duplicates skipped)` : "";
          showToast(`Imported ${resSummary}${skipSummary}`);
        }
      } catch (err) {
        console.error("[ImportData] Unexpected import error:", err);
        showToast("Failed to process backup file");
      }
    };

    reader.onerror = () => {
      showToast("Error reading backup file");
    };

    reader.readAsText(file);
  }, [authUser, resources, collections, userProfile, handleUpdateProfile, showToast, triggerSearchRefresh]);

  const handleClearData = React.useCallback(async () => {
    const activeUserId = authUser?.id || null;

    // 1. Delete cloud records FIRST and inspect PostgREST { error } responses (DB-03)
    if (authUser) {
      const supabase = getBrowserSupabase();
      if (supabase) {
        const results = await Promise.all([
          (supabase.from("resources") as any).delete().eq("user_id", authUser.id),
          (supabase.from("collections") as any).delete().eq("user_id", authUser.id),
          (supabase.from("saved_searches") as any).delete().eq("user_id", authUser.id),
        ]);
        const failedRes = results.find((r: any) => r?.error);
        if (failedRes?.error) {
          throw failedRes.error;
        }
      }
    }

    // 2. Reset local state, partitioned storage, offline queue, and query cache
    setResources([]);
    setCollections([]);
    partitionedStorage.clearUserData(activeUserId);

    try {
      await offlineQueueDB.clearAllForUser(activeUserId);
    } catch (err) {
      console.warn("[ClearData] Error clearing offline queue:", err);
    }

    resourceService.invalidateCache(activeUserId || undefined);
    triggerSearchRefresh();
  }, [authUser, triggerSearchRefresh]);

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
          onOpenAuth={handleOpenAuth}
          onSignOut={handleSignOut}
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
          onClose={() => setIsAuthModalOpen(false)}
          initialMode={authModalMode}
          onSuccess={() => {
            if (authModalMode === "update-password") {
              showToast("Password updated successfully. Vault synchronized!");
            } else {
              showToast("Vault synchronized");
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

      {/* Cloud Migration Toast (Modern UI/UX Toast for Phone and Desktop) */}
      {authUser && migrationAvailable && !isSyncBannerDismissed && (
        <div className="vault-sync-toast" role="status" aria-live="polite">
          <div className="vault-sync-toast-content">
            <div className="vault-sync-toast-icon">
              <Icon name="upload" size={17} />
            </div>
            <div className="vault-sync-toast-body">
              <div className="vault-sync-toast-header">
                <span className="vault-sync-toast-title">Local resources waiting to sync</span>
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
                You have resources saved in this browser that aren&apos;t in your cloud vault yet.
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
                    ? `Syncing (${migrationProgress.current}/${migrationProgress.total})...`
                    : "Sync now"}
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
                <span className="vault-sync-toast-title">Local Vault Active</span>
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
                Your resources are saved in this browser. Sign in or create an account for persistent cloud sync.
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

      {/* Generic Feedback Toast */}
      {toastMessage && (
        <div className="save-toast" role="status" aria-live="polite">
          <span>
            <Icon name="check" />
          </span>
          <div>
            <b>{toastMessage}</b>
            <small>DevVault index updated</small>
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
