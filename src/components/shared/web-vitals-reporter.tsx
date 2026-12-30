"use client";

import { useEffect } from "react";
import { onCLS, onFCP, onINP, onLCP, type Metric } from "web-vitals";

const ALLOWED_ROUTES = new Set([
  "/",
  "/library",
  "/collections",
  "/explore",
  "/settings",
  "/how-it-works",
]);

const CLS_COALESCE_MS = 2500;
const MAX_CLS_RETRIES = 3;

function createPageLoadId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function WebVitalsReporter() {
  useEffect(() => {
    if (typeof window === "undefined") return;
    // Attribute document-level vitals strictly to the initial navigation route
    const initialRoute = window.location.pathname;
    if (!ALLOWED_ROUTES.has(initialRoute)) return;

    let active = true;
    const pageLoadId = createPageLoadId();
    const device: "phone" | "desktop" = window.innerWidth < 768 ? "phone" : "desktop";
    const sent = new Set<string>();

    let pendingCls: number | null = null;
    let lastAcceptedCls: number | null = null;
    let clsTimer: ReturnType<typeof setTimeout> | null = null;
    let clsInFlight = false;
    let clsRetryCount = 0;

    const postMetric = async (name: "FCP" | "LCP" | "CLS" | "INP", value: number): Promise<boolean> => {
      const payload = JSON.stringify({
        route: initialRoute,
        device,
        metric: name,
        value,
        sampleKey: `${pageLoadId}:${name}`,
      });
      try {
        const res = await fetch("/api/ops/vitals", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: payload,
          keepalive: true,
        });
        return res.ok;
      } catch {
        return false;
      }
    };

    const scheduleClsFlush = (delayMs: number) => {
      if (!active || clsTimer !== null) return;
      clsTimer = setTimeout(() => {
        clsTimer = null;
        void flushPendingCls();
      }, delayMs);
    };

    const flushPendingCls = async () => {
      if (!active || clsInFlight || pendingCls === null) return;
      const targetValue = pendingCls;
      if (lastAcceptedCls !== null && targetValue <= lastAcceptedCls) {
        pendingCls = null;
        return;
      }

      clsInFlight = true;
      const accepted = await postMetric("CLS", targetValue);
      clsInFlight = false;

      if (!active) return;
      if (accepted) {
        clsRetryCount = 0;
        lastAcceptedCls =
          lastAcceptedCls === null ? targetValue : Math.max(lastAcceptedCls, targetValue);
        if (pendingCls !== null && pendingCls <= lastAcceptedCls) {
          pendingCls = null;
        } else if (pendingCls !== null) {
          scheduleClsFlush(CLS_COALESCE_MS);
        }
      } else if (clsRetryCount < MAX_CLS_RETRIES) {
        clsRetryCount += 1;
        scheduleClsFlush(CLS_COALESCE_MS * Math.pow(2, clsRetryCount - 1));
      } else {
        // Drop retry loop after bounded attempts to avoid exhausting request budgets
        pendingCls = null;
      }
    };

    const sendMetric = (metric: Metric) => {
      if (!active) return;
      const name = metric.name;
      if (name !== "FCP" && name !== "LCP" && name !== "CLS" && name !== "INP") return;
      if (!Number.isFinite(metric.value) || metric.value < 0) return;
      if (name === "CLS" && metric.value > 25) return;
      if (name !== "CLS" && metric.value > 60000) return;

      const normalizedValue =
        name === "CLS" ? Number(metric.value.toFixed(4)) : Math.round(metric.value);

      if (name === "CLS") {
        if (lastAcceptedCls !== null && normalizedValue <= lastAcceptedCls) return;
        if (pendingCls === null || normalizedValue > pendingCls) {
          pendingCls = normalizedValue;
        }
        scheduleClsFlush(CLS_COALESCE_MS);
        return;
      }

      if (sent.has(name)) return;
      sent.add(name);
      void postMetric(name, normalizedValue);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        if (clsTimer !== null) {
          clearTimeout(clsTimer);
          clsTimer = null;
        }
        void flushPendingCls();
      }
    };

    const onPageHide = () => {
      if (clsTimer !== null) {
        clearTimeout(clsTimer);
        clsTimer = null;
      }
      void flushPendingCls();
    };

    onFCP(sendMetric);
    onLCP(sendMetric);
    onCLS(sendMetric, { reportAllChanges: true });
    onINP(sendMetric);

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);

    return () => {
      if (clsTimer !== null) {
        clearTimeout(clsTimer);
        clsTimer = null;
      }
      void flushPendingCls();
      active = false;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, []);

  return null;
}