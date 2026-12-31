"use client";

import { useEffect, useSyncExternalStore } from "react";
import type { AppFlagId } from "@/lib/ops/app-flags";

export interface LiveAnnouncement {
  id: string;
  title: string;
  body: string;
  kind: "update" | "issue";
}

interface RuntimeConfig {
  flags: Record<string, boolean>;
  announcements: LiveAnnouncement[];
}

const EMPTY: RuntimeConfig = { flags: {}, announcements: [] };
const REFRESH_MS = 5 * 60 * 1000;

let config = EMPTY;
let loadedAt = 0;
let request = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Keeps the last answer when the request fails: the app never waits for or depends on it. */
async function refresh() {
  const id = ++request;
  loadedAt = Date.now();
  try {
    const res = await fetch("/api/ops/config", { cache: "no-store", credentials: "same-origin" });
    if (!res.ok || id !== request) return;
    const json = (await res.json()) as Partial<RuntimeConfig>;
    if (id !== request) return;
    config = {
      flags: json.flags && typeof json.flags === "object" ? json.flags : {},
      announcements: Array.isArray(json.announcements) ? json.announcements : [],
    };
    listeners.forEach((listener) => listener());
  } catch {
    // Offline or blocked.
  }
}

/** Loads flags and announcements now, for each new user, and when the tab is opened again later. */
export function useRuntimeConfigLoader(userKey: string | undefined) {
  useEffect(() => {
    void refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - loadedAt > REFRESH_MS) {
        void refresh();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [userKey]);
}

/** On unless an administrator switched it off for this person. */
export function useFeatureFlag(id: AppFlagId): boolean {
  return useSyncExternalStore(
    subscribe,
    () => config.flags[id] !== false,
    () => true
  );
}

export function useLiveAnnouncements(): LiveAnnouncement[] {
  return useSyncExternalStore(
    subscribe,
    () => config.announcements,
    () => EMPTY.announcements
  );
}
