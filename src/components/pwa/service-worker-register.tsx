"use client";

import React, { useEffect, useRef, useState } from "react";
import { emitTelemetry } from "@/lib/observability/telemetry";

export function ServiceWorkerRegister() {
  const [hasUpdate, setHasUpdate] = useState(false);
  const [waitingWorker, setWaitingWorker] = useState<ServiceWorker | null>(null);
  const updateRequested = useRef(false);

  useEffect(() => {
    // 1. Strictly production-only registration (do not register in development to preserve hot reload)
    if (process.env.NODE_ENV !== "production") {
      return;
    }

    // 2. Browser feature detection
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
      return;
    }

    let refreshing = false;
    let hadController = Boolean(navigator.serviceWorker.controller);

    // Handle controller change safely without reload loops
    const handleControllerChange = () => {
      // The first worker taking over isn't an update, and reloading would lose what's on screen.
      // After a forced refresh there's no controller either, so an update they asked for still reloads
      if (!hadController && !updateRequested.current) {
        hadController = true;
        return;
      }
      if (refreshing) return;
      refreshing = true;
      window.location.reload();
    };

    navigator.serviceWorker.addEventListener("controllerchange", handleControllerChange);

    // Register service worker after window loads to avoid competing with critical page resources
    const registerWorker = async () => {
      try {
        const registration = await navigator.serviceWorker.register("/sw.js", {
          scope: "/",
        });

        // Check if there is already a waiting worker from a previous visit
        if (registration.waiting) {
          setWaitingWorker(registration.waiting);
          setHasUpdate(true);
        }

        // Listen for updates found during this session
        registration.addEventListener("updatefound", () => {
          const installing = registration.installing;
          if (!installing) return;

          installing.addEventListener("statechange", () => {
            // New worker installed and waiting to activate
            if (installing.state === "installed" && navigator.serviceWorker.controller) {
              setWaitingWorker(installing);
              setHasUpdate(true);
            }
          });
        });
      } catch (err) {
        // Silently log registration error without interrupting user experience
        console.warn("[PWA] Service worker registration failed:", err);
        emitTelemetry({
          event: "pwa.sw.registration_failed",
          level: "warning",
          operation: "registerServiceWorker",
          errorCode: err instanceof Error ? err.name : "SW_REGISTER_ERROR",
        });
      }
    };

    if (document.readyState === "complete") {
      registerWorker();
    } else {
      window.addEventListener("load", registerWorker);
    }

    return () => {
      navigator.serviceWorker.removeEventListener("controllerchange", handleControllerChange);
      window.removeEventListener("load", registerWorker);
    };
  }, []);

  const handleApplyUpdate = () => {
    if (waitingWorker) {
      updateRequested.current = true;
      waitingWorker.postMessage({ type: "SKIP_WAITING" });
    }
  };

  if (!hasUpdate) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="pwa-update-toast"
      style={{
        position: "fixed",
        bottom: "calc(20px + env(safe-area-inset-bottom, 0px))",
        right: "20px",
        zIndex: 9999,
        background: "var(--surface, #FFFCF6)",
        color: "var(--fg, #29241F)",
        border: "1px solid var(--rule, #D8CFC1)",
        boxShadow: "0 8px 30px rgba(0, 0, 0, 0.12)",
        borderRadius: "12px",
        padding: "14px 18px",
        display: "flex",
        alignItems: "center",
        gap: "14px",
        maxWidth: "360px",
        boxSizing: "border-box",
      }}
    >
      <div style={{ flex: 1, fontSize: "13px", lineHeight: "1.4" }}>
        <strong style={{ display: "block", marginBottom: "2px" }}>Update Available</strong>
        <span style={{ color: "var(--muted, #71685D)" }}>
          A newer version of DevVault is ready.
        </span>
      </div>
      <button
        type="button"
        onClick={handleApplyUpdate}
        style={{
          background: "var(--rust, #B94F37)",
          color: "#ffffff",
          border: "none",
          borderRadius: "6px",
          padding: "6px 12px",
          fontSize: "12px",
          fontWeight: 600,
          cursor: "pointer",
          whiteSpace: "nowrap",
        }}
      >
        Update Now
      </button>
      <button
        type="button"
        onClick={() => setHasUpdate(false)}
        aria-label="Dismiss update"
        style={{
          background: "transparent",
          border: "none",
          color: "var(--muted, #71685D)",
          cursor: "pointer",
          padding: "4px",
          fontSize: "14px",
          display: "flex",
          alignItems: "center",
        }}
      >
        ✕
      </button>
    </div>
  );
}
