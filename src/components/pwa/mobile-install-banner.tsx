"use client";

import React from "react";
import { Icon } from "@/components/shared/icon";
import { usePwaInstall } from "@/hooks/use-pwa-install";

export function MobileInstallBanner() {
  const {
    mounted,
    isStandalone,
    isInstalled,
    isDismissed,
    canInstall,
    isIOS,
    promptInstall,
    dismissBanner,
  } = usePwaInstall();

  // Guard: Do not display if not mounted, already standalone/installed, dismissed, or unsupported
  if (!mounted || isStandalone || isInstalled || isDismissed) {
    return null;
  }

  // Only show if browser supports native prompt OR iOS manual installation
  if (!canInstall && !isIOS) {
    return null;
  }

  const handleAction = async () => {
    await promptInstall();
  };

  return (
    <aside
      className="mobile-install-banner"
      role="region"
      aria-label="Install DevVault application"
    >
      <div className="mobile-install-banner-content">
        <div className="mobile-install-badge" aria-hidden="true">
          <span>DV</span>
        </div>

        <div className="mobile-install-info">
          <strong className="mobile-install-title">Install DevVault</strong>
          <span className="mobile-install-subtitle">
            {isIOS ? "Add to Home Screen for fast access" : "Install for instant offline reading"}
          </span>
        </div>

        <div className="mobile-install-actions">
          <button
            type="button"
            className="mobile-install-btn"
            onClick={handleAction}
            aria-label={isIOS ? "How to add DevVault to home screen" : "Install DevVault application"}
          >
            <Icon name={isIOS ? "share" : "download"} size={13} />
            <span>{isIOS ? "Add" : "Install"}</span>
          </button>

          <button
            type="button"
            className="mobile-install-close-btn"
            onClick={dismissBanner}
            aria-label="Dismiss install banner"
            title="Dismiss"
          >
            <Icon name="x" size={14} />
          </button>
        </div>
      </div>
    </aside>
  );
}
