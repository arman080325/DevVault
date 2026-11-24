"use client";

import { createContext, useContext } from "react";

export type InstallOutcome = "accepted" | "dismissed" | "unavailable";

export interface PWAInstallContextType {
  /** Whether the app is currently running in standalone display mode */
  isStandalone: boolean;
  /** Whether the native beforeinstallprompt event is available */
  canInstall: boolean;
  /** Whether the app has been installed (standalone or appinstalled received) */
  isInstalled: boolean;
  /** Whether the client is running on an iOS device (iPhone/iPad/iPod) */
  isIOS: boolean;
  /** Whether the client is on Apple Safari */
  isSafari: boolean;
  /** Whether the mobile install banner was dismissed by the user */
  isDismissed: boolean;
  /** Whether the iOS step-by-step guidance modal is open */
  isIOSGuideOpen: boolean;
  /** Whether client-side hydration has completed */
  mounted: boolean;
  /** Invokes the native install prompt or opens platform guidance */
  promptInstall: () => Promise<InstallOutcome>;
  /** Dismisses the contextual install banner with persistent preference */
  dismissBanner: () => void;
  /** Resets dismissal preference so banner can be displayed again */
  resetDismissal: () => void;
  /** Opens the iOS manual installation guidance modal */
  openIOSGuide: () => void;
  /** Closes the iOS manual installation guidance modal */
  closeIOSGuide: () => void;
}

export const PWAInstallContext = createContext<PWAInstallContextType | null>(null);

/**
 * Hook to access PWA installation state and actions across any component.
 */
export function usePwaInstall(): PWAInstallContextType {
  const context = useContext(PWAInstallContext);
  if (!context) {
    // Graceful fallback for tests or components rendered outside provider
    return {
      isStandalone: false,
      canInstall: false,
      isInstalled: false,
      isIOS: false,
      isSafari: false,
      isDismissed: true,
      isIOSGuideOpen: false,
      mounted: false,
      promptInstall: async () => "unavailable",
      dismissBanner: () => {},
      resetDismissal: () => {},
      openIOSGuide: () => {},
      closeIOSGuide: () => {},
    };
  }
  return context;
}
