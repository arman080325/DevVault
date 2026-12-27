"use client";

import React, { useEffect, useRef } from "react";
import { Icon } from "@/components/shared/icon";
import { usePwaInstall } from "@/hooks/use-pwa-install";

export function IOSInstallModal() {
  const { isIOSGuideOpen, closeIOSGuide } = usePwaInstall();
  const modalRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  // Focus management
  useEffect(() => {
    if (isIOSGuideOpen) {
      closeButtonRef.current?.focus();
    }
  }, [isIOSGuideOpen]);

  // Handle Escape key
  useEffect(() => {
    if (!isIOSGuideOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeIOSGuide();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isIOSGuideOpen, closeIOSGuide]);

  if (!isIOSGuideOpen) return null;

  return (
    <div
      className="modal-backdrop ios-install-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeIOSGuide();
      }}
      role="presentation"
    >
      <div
        className="modal-box ios-install-modal"
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ios-install-title"
      >
        <div className="ios-install-header">
          {/* The same picture iOS will put on the Home Screen */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icons/apple-touch-icon.png" alt="" width={44} height={44} className="ios-install-app-badge" />
          <div>
            <h3 id="ios-install-title" className="ios-install-title">
              Install DevVault on iOS
            </h3>
            <p className="ios-install-subtitle">
              Add DevVault to your Home Screen for full-screen distraction-free access.
            </p>
          </div>
          <button
            type="button"
            className="modal-close-btn"
            onClick={closeIOSGuide}
            aria-label="Close installation guide"
          >
            <Icon name="x" size={18} />
          </button>
        </div>

        <div className="ios-install-body">
          <ol className="ios-steps-list">
            <li className="ios-step-item">
              <span className="ios-step-number" aria-hidden="true">1</span>
              <div className="ios-step-content">
                <b>Open in Safari</b>
                <p>Apple requires Safari for Home Screen web applications.</p>
              </div>
            </li>

            <li className="ios-step-item">
              <span className="ios-step-number" aria-hidden="true">2</span>
              <div className="ios-step-content">
                <b>Tap the Share button</b>
                <p>
                  Tap the <span className="ios-ui-pill"><Icon name="share" size={13} /> Share</span> button in Safari&apos;s navigation bar at the bottom of your screen.
                </p>
              </div>
            </li>

            <li className="ios-step-item">
              <span className="ios-step-number" aria-hidden="true">3</span>
              <div className="ios-step-content">
                <b>Select &ldquo;Add to Home Screen&rdquo;</b>
                <p>
                  Scroll down the share sheet and tap <span className="ios-ui-pill"><Icon name="plus" size={13} /> Add to Home Screen</span>.
                </p>
              </div>
            </li>

            <li className="ios-step-item">
              <span className="ios-step-number" aria-hidden="true">4</span>
              <div className="ios-step-content">
                <b>Confirm installation</b>
                <p>Tap <strong>Add</strong> in the top-right corner. DevVault will appear on your Home Screen.</p>
              </div>
            </li>
          </ol>

          <div className="ios-install-note">
            <Icon name="bookmark" size={15} />
            <span>Using Chrome or Firefox on iOS? Copy this page&apos;s link and open it in Safari to add to your Home Screen.</span>
          </div>
        </div>

        <div className="ios-install-footer">
          <button
            type="button"
            className="settings-primary-btn w-full"
            ref={closeButtonRef}
            onClick={closeIOSGuide}
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}
