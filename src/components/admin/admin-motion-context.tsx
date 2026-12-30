"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useReducedMotion } from "motion/react";

interface AdminMotionContextValue {
  stillMotion: boolean;
  prefersReduced: boolean;
  shouldPause: boolean;
  toggleMotion: () => void;
}

const AdminMotionContext = createContext<AdminMotionContextValue>({
  stillMotion: false,
  prefersReduced: false,
  shouldPause: false,
  toggleMotion: () => {},
});

const STORAGE_KEY = "devvault-admin-still";

export function AdminMotionProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const motionReduced = Boolean(useReducedMotion());
  const [mounted, setMounted] = useState(false);
  const [stillMotion, setStillMotion] = useState(false);

  useEffect(() => {
    setMounted(true);
    try {
      setStillMotion(localStorage.getItem(STORAGE_KEY) === "1");
    } catch {
      // Ignore storage access errors
    }
  }, []);

  const prefersReduced = mounted && motionReduced;

  const toggleMotion = useCallback(() => {
    setStillMotion((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(STORAGE_KEY, next ? "1" : "0");
      } catch {
        // Ignore storage access errors
      }
      return next;
    });
  }, []);

  const value = useMemo(
    () => ({
      stillMotion,
      prefersReduced,
      shouldPause: stillMotion || prefersReduced,
      toggleMotion,
    }),
    [stillMotion, prefersReduced, toggleMotion]
  );

  return (
    <AdminMotionContext.Provider value={value}>
      {children}
    </AdminMotionContext.Provider>
  );
}

export function useAdminMotion() {
  return useContext(AdminMotionContext);
}
