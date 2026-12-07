"use client";

import * as React from "react";
import { AlertTriangle, CheckCircle2, RefreshCw, X } from "lucide-react";
import {
  storageReliability,
  type StorageReliabilitySnapshot,
} from "@/lib/storage/storage-reliability";
import { offlineSyncService } from "@/services/offline-sync-service";

export function DegradedStorageBanner() {
  const [snapshot, setSnapshot] = React.useState<StorageReliabilitySnapshot>(() =>
    storageReliability.getSnapshot()
  );
  const [retrying, setRetrying] = React.useState(false);

  React.useEffect(() => {
    return storageReliability.subscribe(setSnapshot);
  }, []);

  if (snapshot.status === "healthy") {
    return null;
  }

  const isCritical =
    snapshot.status === "quota_exceeded" || snapshot.status === "memory_fallback";
  const isRecovering = snapshot.status === "recovery_pending";
  const isRecovered = snapshot.status === "recovered";

  const handleRetry = async () => {
    if (retrying || isRecovering) return;
    setRetrying(true);
    try {
      const targetUser = snapshot.userId === "guest" ? null : snapshot.userId;
      await offlineSyncService.attemptStorageRecovery(targetUser);
    } finally {
      setRetrying(false);
    }
  };

  const handleDismissRecovered = () => {
    storageReliability.acknowledgeRecovery(snapshot.userId);
  };

  let title = "Temporary memory storage active";
  let description =
    "Some changes are currently stored only in this browser's temporary memory. Keep this tab open until storage recovers and synchronization completes.";

  if (snapshot.status === "quota_exceeded") {
    title = "Browser storage is full";
    description =
      "Browser storage is full. Some changes may not be safely stored. Free up browser storage before relying on offline access.";
  } else if (isRecovering) {
    title = "Restoring offline storage";
    description =
      "Promoting pending changes to durable browser storage and verifying synchronization…";
  } else if (isRecovered) {
    title = "Offline storage recovered";
    description =
      "Durable browser storage is restored and pending changes are safely persisted.";
  }

  return (
    <div
      role={isCritical ? "alert" : "status"}
      aria-live={isCritical ? "assertive" : "polite"}
      data-testid="degraded-storage-banner"
      data-storage-status={snapshot.status}
      className="mx-3 mt-2 mb-1 flex flex-col gap-2 rounded-lg border px-3.5 py-2.5 text-sm shadow-sm sm:mx-6 sm:flex-row sm:items-center sm:justify-between"
      style={{
        background: isRecovered
          ? "color-mix(in srgb, var(--sage, #4f6f52) 12%, var(--surface, #FFFCF6))"
          : "color-mix(in srgb, var(--rust, #B94F37) 10%, var(--surface, #FFFCF6))",
        borderColor: isRecovered
          ? "var(--sage, #4f6f52)"
          : "var(--rust, #B94F37)",
        color: "var(--fg, #29241F)",
      }}
    >
      <div className="flex items-start gap-2.5 sm:items-center">
        {isRecovered ? (
          <CheckCircle2
            className="mt-0.5 h-4 w-4 shrink-0 sm:mt-0"
            aria-hidden="true"
            style={{ color: "var(--sage, #4f6f52)" }}
          />
        ) : (
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0 sm:mt-0"
            aria-hidden="true"
            style={{ color: "var(--rust, #B94F37)" }}
          />
        )}
        <div className="min-w-0 leading-snug">
          <span className="font-semibold">{title}: </span>
          <span className="opacity-90">{description}</span>
          {snapshot.memoryOnlyCount > 0 && isCritical && (
            <span className="ml-1.5 inline-block text-xs font-medium opacity-80">
              ({snapshot.memoryOnlyCount} pending in memory)
            </span>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2 self-end sm:self-center">
        {(isCritical || isRecovering) && (
          <button
            type="button"
            onClick={handleRetry}
            disabled={retrying || isRecovering}
            className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 disabled:opacity-60"
            style={{
              borderColor: "var(--rust, #B94F37)",
              background: "var(--rust, #B94F37)",
              color: "#ffffff",
            }}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${retrying || isRecovering ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            {retrying || isRecovering ? "Recovering…" : "Retry recovery"}
          </button>
        )}

        {isRecovered && (
          <button
            type="button"
            onClick={handleDismissRecovered}
            aria-label="Dismiss storage recovery notice"
            className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2"
            style={{
              borderColor: "var(--rule, #D8CFC1)",
            }}
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
            Dismiss
          </button>
        )}
      </div>
    </div>
  );
}

