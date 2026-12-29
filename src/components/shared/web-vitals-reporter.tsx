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
    let lastClsSent: number | null = null;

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
        // Allow later CLS updates when the session window grows (e.g. background/foreground)
        if (lastClsSent !== null && normalizedValue <= lastClsSent) return;
        lastClsSent = normalizedValue;
      } else {
        if (sent.has(name)) return;
        sent.add(name);
      }

      const payload = JSON.stringify({
        route: initialRoute,
        device,
        metric: name,
        value: normalizedValue,
        sampleKey: `${pageLoadId}:${name}`,
      });

      try {
        if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
          const blob = new Blob([payload], { type: "application/json" });
          if (navigator.sendBeacon("/api/ops/vitals", blob)) return;
        }
        void fetch("/api/ops/vitals", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: payload,
          keepalive: true,
        }).catch(() => {});
      } catch {
        // Never disrupt user navigation
      }
    };

    onFCP(sendMetric);
    onLCP(sendMetric);
    onCLS(sendMetric, { reportAllChanges: true });
    onINP(sendMetric);

    return () => {
      active = false;
    };
  }, []);

  return null;
}