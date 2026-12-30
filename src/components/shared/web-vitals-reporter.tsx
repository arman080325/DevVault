"use client";

import { useEffect } from "react";
import { onCLS, onFCP, onINP, onLCP, type Metric } from "web-vitals";
import { createClsCoalescer } from "@/components/shared/web-vitals-coalescer";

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

    const clsCoalescer = createClsCoalescer({
      send: (value) => postMetric("CLS", value),
    });

    const sendMetric = (metric: Metric) => {
      if (!active) return;
      const name = metric.name;
      if (name !== "FCP" && name !== "LCP" && name !== "CLS" && name !== "INP") return;
      if (!Number.isFinite(metric.value) || metric.value < 0) return;
      if (name === "CLS") {
        clsCoalescer.record(metric.value);
        return;
      }
      if (metric.value > 60000) return;
      if (sent.has(name)) return;
      sent.add(name);
      void postMetric(name, Math.round(metric.value));
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        void clsCoalescer.flushFinal();
      }
    };

    const onPageHide = () => {
      void clsCoalescer.flushFinal();
    };

    onFCP(sendMetric);
    onLCP(sendMetric);
    onCLS(sendMetric, { reportAllChanges: true });
    onINP(sendMetric);

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);

    return () => {
      active = false;
      clsCoalescer.destroy();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, []);

  return null;
}
