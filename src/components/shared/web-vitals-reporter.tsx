"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

const ALLOWED_ROUTES = new Set([
  "/",
  "/library",
  "/collections",
  "/explore",
  "/settings",
  "/how-it-works",
]);

export function WebVitalsReporter() {
  const pathname = usePathname();

  useEffect(() => {
    if (!pathname || !ALLOWED_ROUTES.has(pathname)) return;
    if (typeof window === "undefined" || typeof PerformanceObserver === "undefined") return;

    const device: "phone" | "desktop" = window.innerWidth < 768 ? "phone" : "desktop";
    const metrics: Partial<Record<"FCP" | "LCP" | "CLS" | "INP", number>> = {};
    const sent = new Set<string>();
    const observers: PerformanceObserver[] = [];

    const sendMetric = (metric: "FCP" | "LCP" | "CLS" | "INP", value: number) => {
      if (sent.has(metric) || !Number.isFinite(value) || value < 0) return;
      if (metric === "CLS" && value > 25) return;
      if (value > 60000) return;
      sent.add(metric);
      const payload = JSON.stringify({
        route: pathname,
        device,
        metric,
        value: metric === "CLS" ? Number(value.toFixed(4)) : Math.round(value),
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

    const flushAll = () => {
      if (typeof metrics.FCP === "number") sendMetric("FCP", metrics.FCP);
      if (typeof metrics.LCP === "number") sendMetric("LCP", metrics.LCP);
      if (typeof metrics.CLS === "number") sendMetric("CLS", metrics.CLS);
      if (typeof metrics.INP === "number") sendMetric("INP", metrics.INP);
    };

    try {
      const fcpObs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.name === "first-contentful-paint") {
            metrics.FCP = entry.startTime;
          }
        }
      });
      fcpObs.observe({ type: "paint", buffered: true });
      observers.push(fcpObs);
    } catch {}

    try {
      const lcpObs = new PerformanceObserver((list) => {
        const entries = list.getEntries();
        const last = entries[entries.length - 1];
        if (last) metrics.LCP = last.startTime;
      });
      lcpObs.observe({ type: "largest-contentful-paint", buffered: true });
      observers.push(lcpObs);
    } catch {}

    try {
      let clsTotal = 0;
      const clsObs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as Array<PerformanceEntry & { value?: number; hadRecentInput?: boolean }>) {
          if (!entry.hadRecentInput && typeof entry.value === "number") {
            clsTotal += entry.value;
            metrics.CLS = clsTotal;
          }
        }
      });
      clsObs.observe({ type: "layout-shift", buffered: true });
      observers.push(clsObs);
    } catch {}

    try {
      let maxInp = 0;
      const inpObs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as Array<PerformanceEntry & { duration?: number }>) {
          if (typeof entry.duration === "number" && entry.duration > maxInp) {
            maxInp = entry.duration;
            metrics.INP = maxInp;
          }
        }
      });
      inpObs.observe({ type: "event", buffered: true });
      observers.push(inpObs);
    } catch {}

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") flushAll();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", flushAll);

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", flushAll);
      flushAll();
      for (const obs of observers) obs.disconnect();
    };
  }, [pathname]);

  return null;
}
