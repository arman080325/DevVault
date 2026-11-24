"use client";

import React, { useState, useEffect, useCallback, ReactNode } from "react";
import {
  PWAInstallContext,
  PWAInstallContextType,
  InstallOutcome,
} from "@/hooks/use-pwa-install";

interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{
    outcome: "accepted" | "dismissed";
    platform: string;
  }>;
  prompt(): Promise<void>;
}

const DISMISSAL_STORAGE_KEY = "devvault-dismiss-install-banner";
const INSTALLED_STORAGE_KEY = "devvault-pwa-installed";

function checkStandalone(): boolean {
  if (typeof window === "undefined") return false;
  const isMediaStandalone = window.matchMedia("(display-mode: standalone)").matches;
  const isIOSStandalone = (window.navigator as unknown as { standalone?: boolean }).standalone === true;
  return Boolean(isMediaStandalone || isIOSStandalone);
}

function checkIsIOS(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  const isIOSDevice = /iPad|iPhone|iPod/.test(ua);
  const isIPadOS = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  return isIOSDevice || isIPadOS;
}

function checkIsSafari(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  return /Safari/i.test(ua) && !/Chrome|CriOS|FxiOS|EdgiOS|Android/i.test(ua);
}

export function PWAInstallProvider({ children }: { children: ReactNode }) {
  const [mounted, setMounted] = useState(false);
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState(false);
  const [canInstall, setCanInstall] = useState(false);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);
  const [isSafari, setIsSafari] = useState(false);
  const [isDismissed, setIsDismissed] = useState(true); // default true before hydration
  const [isIOSGuideOpen, setIsIOSGuideOpen] = useState(false);

  useEffect(() => {
    setMounted(true);

    const standalone = checkStandalone();
    setIsStandalone(standalone);

    const ios = checkIsIOS();
    setIsIOS(ios);

    const safari = checkIsSafari();
    setIsSafari(safari);

    // Check stored installed flag or standalone
    try {
      const previouslyInstalled = localStorage.getItem(INSTALLED_STORAGE_KEY) === "true";
      setIsInstalled(standalone || previouslyInstalled);
    } catch {
      setIsInstalled(standalone);
    }

    // Check persistent dismissal preference
    try {
      const dismissed = localStorage.getItem(DISMISSAL_STORAGE_KEY) === "true";
      setIsDismissed(dismissed);
    } catch {
      setIsDismissed(false);
    }

    // Native install prompt listener
    const handleBeforeInstallPrompt = (e: Event) => {
      // Prevent browser default mini-infobar on mobile
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
      setCanInstall(true);
    };

    // Native app installed confirmation listener
    const handleAppInstalled = () => {
      setDeferredPrompt(null);
      setCanInstall(false);
      setIsInstalled(true);
      try {
        localStorage.setItem(INSTALLED_STORAGE_KEY, "true");
      } catch {}
    };

    // React to dynamic display-mode changes (e.g. user opens in standalone)
    const mediaQuery = window.matchMedia("(display-mode: standalone)");
    const handleDisplayModeChange = (e: MediaQueryListEvent) => {
      setIsStandalone(e.matches);
      if (e.matches) {
        setIsInstalled(true);
        setCanInstall(false);
      }
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("appinstalled", handleAppInstalled);

    if (mediaQuery.addEventListener) {
      mediaQuery.addEventListener("change", handleDisplayModeChange);
    } else {
      mediaQuery.addListener(handleDisplayModeChange);
    }

    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
      window.removeEventListener("appinstalled", handleAppInstalled);
      if (mediaQuery.removeEventListener) {
        mediaQuery.removeEventListener("change", handleDisplayModeChange);
      } else {
        mediaQuery.removeListener(handleDisplayModeChange);
      }
    };
  }, []);

  const promptInstall = useCallback(async (): Promise<InstallOutcome> => {
    if (deferredPrompt) {
      try {
        await deferredPrompt.prompt();
        const { outcome } = await deferredPrompt.userChoice;
        if (outcome === "accepted") {
          setDeferredPrompt(null);
          setCanInstall(false);
          setIsInstalled(true);
          try {
            localStorage.setItem(INSTALLED_STORAGE_KEY, "true");
          } catch {}
        }
        return outcome;
      } catch (err) {
        console.warn("[PWA Install] Native prompt failed:", err);
        return "unavailable";
      }
    }

    // iOS Safari does not support beforeinstallprompt; open dedicated iOS guidance
    if (isIOS) {
      setIsIOSGuideOpen(true);
      return "unavailable";
    }

    return "unavailable";
  }, [deferredPrompt, isIOS]);

  const dismissBanner = useCallback(() => {
    setIsDismissed(true);
    try {
      localStorage.setItem(DISMISSAL_STORAGE_KEY, "true");
    } catch {}
  }, []);

  const resetDismissal = useCallback(() => {
    setIsDismissed(false);
    try {
      localStorage.removeItem(DISMISSAL_STORAGE_KEY);
    } catch {}
  }, []);

  const openIOSGuide = useCallback(() => {
    setIsIOSGuideOpen(true);
  }, []);

  const closeIOSGuide = useCallback(() => {
    setIsIOSGuideOpen(false);
  }, []);

  const contextValue: PWAInstallContextType = {
    isStandalone,
    canInstall,
    isInstalled,
    isIOS,
    isSafari,
    isDismissed,
    isIOSGuideOpen,
    mounted,
    promptInstall,
    dismissBanner,
    resetDismissal,
    openIOSGuide,
    closeIOSGuide,
  };

  return (
    <PWAInstallContext.Provider value={contextValue}>
      {children}
    </PWAInstallContext.Provider>
  );
}
