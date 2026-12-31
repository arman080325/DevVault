"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Play, Pause, RotateCcw, AlertTriangle, Megaphone } from "lucide-react";
import type { AdminHistoryData } from "@/lib/admin/queries";
import { useAdminMotion } from "@/components/admin/admin-motion-context";

interface OverviewReplayProps {
  range: 7 | 30 | 90;
  onRangeChange: (next: 7 | 30 | 90) => void;
  historyStatus: "ready" | "migration_pending" | "error";
  history: AdminHistoryData | null;
}

interface BookParticle {
  dayIndex: number;
  platformIdx: number;
  categoryIdx: number;
  status: string;
  slot: number;
  heightRatio: number;
  lag: number;
}

interface StageBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface StageGeometry {
  w: number;
  h: number;
  dpr: number;
  tall: boolean;
  src: StageBox[];
  door: { x: number; y: number; r: number };
  shelf: StageBox[];
  colors: {
    toExplore: string;
    exploring: string;
    completed: string;
    hot: string;
    line: string;
  };
}

const DAY_MS = 300; // 30 days * 300ms = 9.0 seconds at 1x
const FLY_DAYS = 2.8;
const SEEN_KEY = "devvault-admin-replay-seen";
const AUTOPLAY_DELAY_MS = 400;

/** True once per browser session, so the replay starts by itself only on the first visit. */
function claimFirstVisit(): boolean {
  try {
    if (sessionStorage.getItem(SEEN_KEY)) return false;
    sessionStorage.setItem(SEEN_KEY, "1");
    return true;
  } catch {
    return false;
  }
}

function easeInOutQuad(k: number): number {
  if (k <= 0) return 0;
  if (k >= 1) return 1;
  return k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
}

function cubicBezier(a: number, b: number, c: number, d: number, k: number): number {
  const u = 1 - k;
  return u * u * u * a + 3 * u * u * k * b + 3 * u * k * k * c + k * k * k * d;
}

function flightPosition(
  g: StageGeometry,
  pIdx: number,
  tx: number,
  ty: number,
  k: number
): [number, number] {
  const s = g.src[pIdx] || g.src[0];
  const o = g.door;
  if (!s) return [o.x, o.y];
  if (g.tall) {
    const sx = s.x + s.w / 2;
    const sy = s.y + s.h;
    if (k < 0.45) {
      const q = easeInOutQuad(k / 0.45);
      return [
        cubicBezier(sx, sx, o.x, o.x, q),
        cubicBezier(sy, (sy + o.y) / 2, (sy + o.y) / 2, o.y - o.r * 0.5, q),
      ];
    }
    const q = easeInOutQuad((k - 0.45) / 0.55);
    return [
      cubicBezier(o.x, o.x, tx, tx, q),
      cubicBezier(o.y + o.r * 0.7, o.y + o.r * 1.2, ty - 60, ty, q),
    ];
  }
  const sx = s.x + s.w + 4;
  const sy = s.y + s.h / 2;
  if (k < 0.45) {
    const q = easeInOutQuad(k / 0.45);
    const m = (sx + o.x - o.r) / 2;
    return [
      cubicBezier(sx, m, m, o.x - o.r * 0.8, q),
      cubicBezier(sy, sy, o.y, o.y, q),
    ];
  }
  const q = easeInOutQuad((k - 0.45) / 0.55);
  const x0 = o.x + o.r * 0.8;
  return [
    cubicBezier(x0, x0 + 70, tx, tx, q),
    cubicBezier(o.y, o.y, ty - 90, ty, q),
  ];
}

function formatShortDate(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  if (!y || !m || !d) return isoDate;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function OverviewReplay({
  range,
  onRangeChange,
  historyStatus,
  history,
}: OverviewReplayProps) {
  const { shouldPause } = useAdminMotion();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const doorRef = useRef<HTMLDivElement | null>(null);
  const srcListRef = useRef<HTMLUListElement | null>(null);
  const shelfListRef = useRef<HTMLOListElement | null>(null);
  const handRef = useRef<SVGGElement | null>(null);
  const headRef = useRef<HTMLSpanElement | null>(null);
  const barsRef = useRef<HTMLDivElement | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState<1 | 2>(1);
  const [activeDay, setActiveDay] = useState(0);

  const clockRef = useRef(0);
  const playingRef = useRef(false);
  const speedRef = useRef<1 | 2>(1);
  const flyRef = useRef(0.001);
  const lastFrameRef = useRef(0);
  const rafRef = useRef<number>(0);
  const offscreenRef = useRef(false);
  const geomRef = useRef<StageGeometry | null>(null);
  const shownDayRef = useRef(-1);

  const compiled = useMemo(() => {
    if (!history || history.days.length === 0) return null;
    const days = history.days;
    const n = days.length;

    const basePlatforms =
      history.platforms.length > 0
        ? history.platforms.slice(0, 6).map((p) => p.label)
        : ["WEBSITE", "GITHUB", "YOUTUBE"];
    const baseCategories =
      history.categories.length > 0
        ? history.categories.slice(0, 6).map((c) => c.label)
        : ["General"];

    const basePlatSet = new Set(basePlatforms);
    const baseCatSet = new Set(baseCategories);
    let hasOtherPlatform = false;
    let hasOtherCategory = false;
    for (const d of days) {
      for (const s of d.slices) {
        if (!basePlatSet.has(s.platform)) hasOtherPlatform = true;
        if (!baseCatSet.has(s.category)) hasOtherCategory = true;
      }
    }

    const platforms =
      hasOtherPlatform && !basePlatSet.has("Other") ? [...basePlatforms, "Other"] : basePlatforms;
    const categories =
      hasOtherCategory && !baseCatSet.has("Other") ? [...baseCategories, "Other"] : baseCategories;

    const platIdx = new Map(platforms.map((p, idx) => [p, idx]));
    const catIdx = new Map(categories.map((c, idx) => [c, idx]));

    const platCum: number[][] = platforms.map(() => Array<number>(n).fill(0));
    const catCum: number[][] = categories.map(() => Array<number>(n).fill(0));
    const catTotals = new Map<string, number>();

    for (const d of days) {
      for (const s of d.slices) {
        const mappedCat = catIdx.has(s.category) ? s.category : "Other";
        catTotals.set(mappedCat, (catTotals.get(mappedCat) || 0) + s.count);
      }
    }
    const maxCatTotal = Math.max(1, ...Array.from(catTotals.values()));
    const scaleK = [1, 2, 5, 10, 15, 20, 25, 30, 40, 50, 75, 100].find(
      (k) => maxCatTotal / k <= 40
    ) || 150;

    const runningCat = Array<number>(categories.length).fill(0);
    const books: BookParticle[] = [];

    days.forEach((d, dayIdx) => {
      for (const s of d.slices) {
        const mappedPlat = platIdx.has(s.platform) ? s.platform : "Other";
        const mappedCat = catIdx.has(s.category) ? s.category : "Other";
        const p = platIdx.get(mappedPlat) ?? platIdx.get("Other") ?? 0;
        const c = catIdx.get(mappedCat) ?? catIdx.get("Other") ?? 0;
        platCum[p][dayIdx] += s.count;
        catCum[c][dayIdx] += s.count;

        for (let unit = 0; unit < s.count; unit++) {
          runningCat[c]++;
          if (runningCat[c] % scaleK === 0) {
            const slot = runningCat[c] / scaleK - 1;
            books.push({
              dayIndex: dayIdx,
              platformIdx: p,
              categoryIdx: c,
              status: s.status,
              slot,
              heightRatio: 0.62 + ((books.length * 37) % 38) / 100,
              lag: (books.length * 0.618) % 1,
            });
          }
        }
      }
    });

    for (let i = 1; i < n; i++) {
      for (let p = 0; p < platforms.length; p++) platCum[p][i] += platCum[p][i - 1];
      for (let c = 0; c < categories.length; c++) catCum[c][i] += catCum[c][i - 1];
    }

    const cumLinks: number[] = [];
    const cumJoined: number[] = [];
    let totL = 0;
    let totJ = 0;
    for (const d of days) {
      totL += d.links;
      totJ += d.joined;
      cumLinks.push(totL);
      cumJoined.push(totJ);
    }

    const maxDailyLinks = Math.max(1, ...days.map((d) => d.links));
    const eventByDay = new Map<number, (typeof history.events)[number]>();
    for (const ev of history.events) {
      const idx = days.findIndex((d) => d.date === ev.date);
      if (idx >= 0) {
        const prev = eventByDay.get(idx);
        if (!prev || ev.weight > prev.weight) {
          eventByDay.set(idx, ev);
        }
      }
    }

    return {
      days,
      n,
      platforms,
      categories,
      platCum,
      catCum,
      books,
      scaleK,
      cumLinks,
      cumJoined,
      maxDailyLinks,
      eventByDay,
    };
  }, [history]);

  const measureStage = useCallback(() => {
    const st = stageRef.current;
    const cv = canvasRef.current;
    const doorEl = doorRef.current;
    const srcEl = srcListRef.current;
    const shelfEl = shelfListRef.current;
    if (!st || !cv || !doorEl || !srcEl || !shelfEl) return;

    const b = st.getBoundingClientRect();
    if (b.width === 0 || b.height === 0) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = Math.round(b.width * dpr);
    cv.height = Math.round(b.height * dpr);

    const toBox = (el: Element): StageBox => {
      const r = el.getBoundingClientRect();
      return { x: r.left - b.left, y: r.top - b.top, w: r.width, h: r.height };
    };

    const readCssColor = (token: string, fallback: string): string => {
      const probe = document.createElement("i");
      probe.style.color = `var(${token})`;
      st.appendChild(probe);
      const val = getComputedStyle(probe).color || fallback;
      probe.remove();
      return val;
    };

    const doorBox = toBox(doorEl);
    const srcBox = toBox(srcEl);
    geomRef.current = {
      w: b.width,
      h: b.height,
      dpr,
      tall: doorBox.y > srcBox.h,
      src: Array.from(srcEl.querySelectorAll("li")).map(toBox),
      door: { x: doorBox.x + doorBox.w / 2, y: doorBox.y + doorBox.h / 2, r: doorBox.w / 2 },
      shelf: Array.from(shelfEl.querySelectorAll(".shelf")).map(toBox),
      colors: {
        toExplore: readCssColor("--book", "#a99c8a"),
        exploring: readCssColor("--s2", "#007fa0"),
        completed: readCssColor("--s3", "#be8408"),
        hot: readCssColor("--accent", "#b94f37"),
        line: readCssColor("--rule", "#d8d0c4"),
      },
    };
  }, []);

  const drawFrame = useCallback(() => {
    const cv = canvasRef.current;
    const g = geomRef.current;
    if (!cv || !g || !compiled) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;

    ctx.setTransform(g.dpr, 0, 0, g.dpr, 0, 0);
    ctx.clearRect(0, 0, g.w, g.h);

    const n = compiled.n;
    const i0 = Math.max(0, Math.min(n - 1, Math.floor(clockRef.current)));
    const mostPlat = Math.max(1, ...compiled.platCum.map((p) => p[n - 1] || 0));
    const o = g.door;

    ctx.strokeStyle = g.colors.line;
    ctx.lineCap = "round";
    g.src.forEach((s, p) => {
      const ratio = (compiled.platCum[p]?.[i0] || 0) / mostPlat;
      ctx.lineWidth = 1 + 9 * Math.sqrt(ratio) * (g.tall ? 0.6 : 1);
      ctx.globalAlpha = 0.55;
      ctx.beginPath();
      if (g.tall) {
        const a = s.x + s.w / 2;
        const b = s.y + s.h + 6;
        const y = o.y - o.r * 0.95;
        ctx.moveTo(a, b);
        ctx.bezierCurveTo(a, (b + y) / 2, o.x, (b + y) / 2, o.x, y);
      } else {
        const a = s.x + s.w + 14;
        const b = s.y + s.h / 2;
        const e = o.x - o.r * 1.02;
        const m = (a + e) / 2;
        ctx.moveTo(a, b);
        ctx.bezierCurveTo(m, b, m, o.y, e, o.y);
      }
      ctx.stroke();
    });
    ctx.globalAlpha = 1;

    const fly = Math.max(0.001, flyRef.current);
    const t = clockRef.current;

    for (const b of compiled.books) {
      const start = b.dayIndex + b.lag * 0.9;
      const k = (t - start) / fly;
      if (k <= 0) continue;
      const shelf = g.shelf[b.categoryIdx];
      if (!shelf) continue;
      const step = shelf.w / 40;
      const bw = Math.max(2, step - 1.2);
      const bx = shelf.x + b.slot * step;
      const bh = shelf.h * b.heightRatio;
      const by = shelf.y + shelf.h - bh;

      if (k >= 1) {
        const age = t - start - fly;
        ctx.fillStyle =
          b.status === "Completed"
            ? g.colors.completed
            : b.status === "Exploring"
              ? g.colors.exploring
              : g.colors.toExplore;
        ctx.fillRect(bx, by, bw, bh);
        if (flyRef.current > 0.5 && age < 2.2) {
          ctx.globalAlpha = Math.max(0, 1 - age / 2.2);
          ctx.fillStyle = g.colors.hot;
          ctx.fillRect(bx, by, bw, bh);
          ctx.globalAlpha = 1;
        }
      } else {
        const [px, py] = flightPosition(g, b.platformIdx, bx + bw / 2, by + bh / 2, k);
        if (k > 0.4 && k < 0.5) continue;
        const q = Math.max(0, (k - 0.5) / 0.5);
        const w = 13 + (bw - 13) * q;
        const h = 9 + (bh - 9) * q;
        ctx.fillStyle = g.colors.hot;
        ctx.fillRect(px - w / 2, py - h / 2, w, h);
      }
    }
  }, [compiled]);

  const syncDomToClock = useCallback(() => {
    if (!compiled) return;
    const n = compiled.n;
    const dayIdx = Math.max(0, Math.min(n - 1, Math.floor(clockRef.current)));

    if (handRef.current) {
      const last = dayIdx === n - 1;
      const deg = ((dayIdx + (last ? 0 : 0.5)) / n) * 360 + (last ? 360 / n : 0);
      handRef.current.style.transform = `rotate(${deg}deg)`;
    }
    if (headRef.current) {
      headRef.current.style.left = `${((dayIdx + 0.5) / n) * 100}%`;
    }
    if (barsRef.current) {
      const bars = barsRef.current.children;
      for (let i = 0; i < bars.length; i++) {
        const el = bars[i] as HTMLElement;
        el.classList.toggle("on", i <= dayIdx);
        el.classList.toggle("here", i === dayIdx);
      }
    }
    if (shownDayRef.current !== dayIdx) {
      shownDayRef.current = dayIdx;
      setActiveDay(dayIdx);
    }
  }, [compiled]);

  const stopLoop = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    lastFrameRef.current = 0;
  }, []);

  const tick = useCallback(
    (now: number) => {
      rafRef.current = 0;
      if (!compiled) return;
      if (document.hidden || offscreenRef.current || shouldPause) {
        playingRef.current = false;
        setIsPlaying(false);
        drawFrame();
        syncDomToClock();
        return;
      }
      const dt = Math.min(60, now - (lastFrameRef.current || now));
      lastFrameRef.current = now;

      let keepGoing = false;
      if (playingRef.current) {
        const rangeFactor = compiled.n > 60 ? 2.2 : compiled.n < 10 ? 0.42 : 1;
        clockRef.current += (dt / DAY_MS) * speedRef.current * rangeFactor;
        keepGoing = true;
        if (clockRef.current >= compiled.n + FLY_DAYS) {
          clockRef.current = compiled.n + FLY_DAYS;
          playingRef.current = false;
          setIsPlaying(false);
        }
      }
      if (playingRef.current ? flyRef.current < FLY_DAYS : flyRef.current > 0.001) {
        flyRef.current = playingRef.current
          ? FLY_DAYS
          : Math.max(0.001, flyRef.current - dt / 160);
        keepGoing = true;
      }

      drawFrame();
      syncDomToClock();

      if (keepGoing) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        lastFrameRef.current = 0;
      }
    },
    [compiled, drawFrame, shouldPause, syncDomToClock]
  );

  const startLoop = useCallback(() => {
    if (!rafRef.current && !document.hidden && !offscreenRef.current) {
      rafRef.current = requestAnimationFrame(tick);
    }
  }, [tick]);

  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);

  useEffect(() => {
    if (!compiled) return;
    measureStage();
    if (shouldPause) {
      playingRef.current = false;
      setIsPlaying(false);
      clockRef.current = compiled.n - 1 + 0.95;
      flyRef.current = 0.001;
      drawFrame();
      syncDomToClock();
      return;
    }
    clockRef.current = compiled.n - 1 + 0.95;
    flyRef.current = 0.001;
    shownDayRef.current = -1;
    drawFrame();
    syncDomToClock();
    return () => stopLoop();
  }, [compiled, drawFrame, measureStage, shouldPause, stopLoop, syncDomToClock]);

  // Resize, theme mutation, visibility, and intersection observers
  useEffect(() => {
    const st = stageRef.current;
    if (!st) return;

    const ro = new ResizeObserver(() => {
      measureStage();
      drawFrame();
    });
    ro.observe(st);

    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries.some((e) => e.isIntersecting);
        offscreenRef.current = !visible;
        if (!visible) {
          stopLoop();
        } else {
          drawFrame();
          if (playingRef.current) startLoop();
        }
      },
      { threshold: 0.05 }
    );
    io.observe(st);

    const mo = new MutationObserver(() => {
      measureStage();
      drawFrame();
    });
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    });

    const onVisibility = () => {
      if (document.hidden) {
        stopLoop();
      } else {
        drawFrame();
        if (playingRef.current) startLoop();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      ro.disconnect();
      io.disconnect();
      mo.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      stopLoop();
    };
  }, [drawFrame, measureStage, startLoop, stopLoop]);

  const togglePlay = useCallback(() => {
    if (!compiled || shouldPause) return;
    if (playingRef.current) {
      playingRef.current = false;
      setIsPlaying(false);
      return;
    }
    if (clockRef.current >= compiled.n - 1) {
      clockRef.current = 0;
    }
    playingRef.current = true;
    flyRef.current = FLY_DAYS;
    setIsPlaying(true);
    startLoop();
  }, [compiled, shouldPause, startLoop]);

  // Starts by itself once per session, when there is something to show.
  useEffect(() => {
    if (!compiled || shouldPause || compiled.cumLinks[compiled.n - 1] === 0) return;
    const timer = setTimeout(() => {
      if (!playingRef.current && claimFirstVisit()) togglePlay();
    }, AUTOPLAY_DELAY_MS);
    return () => clearTimeout(timer);
  }, [compiled, shouldPause, togglePlay]);

  // Space plays or pauses while the replay is on screen and no control has focus.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== " " || e.repeat || offscreenRef.current) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("button, a, input, select, textarea, dialog, [contenteditable]")) return;
      if (document.querySelector("dialog[open], [aria-modal='true']")) return;
      e.preventDefault();
      togglePlay();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [togglePlay]);

  // A shelf's count lifts when links land on it during playback.
  useEffect(() => {
    if (!compiled || !playingRef.current) return;
    compiled.catCum.forEach((totals, i) => {
      if ((totals[activeDay] ?? 0) <= (totals[activeDay - 1] ?? 0)) return;
      shelfListRef.current?.children[i]?.querySelector("b")?.animate(
        [{ color: "var(--accent)", transform: "translateY(-5px)" }, {}],
        { duration: 1000, easing: "ease-out" }
      );
    });
  }, [activeDay, compiled]);

  const scrubToDay = (dayIdx: number) => {
    if (!compiled) return;
    const clamped = Math.max(0, Math.min(compiled.n - 1, dayIdx));
    playingRef.current = false;
    setIsPlaying(false);
    clockRef.current = clamped + 0.95;
    flyRef.current = 0.001;
    drawFrame();
    syncDomToClock();
  };

  if (historyStatus !== "ready" || !compiled) {
    return (
      <section className="v2-replay" aria-label="Vault history replay">
        <div className="v2-rp-h">
          <div>
            <h2>How the vault filled up</h2>
            <p className="mt-1 text-xs text-[var(--muted)]">
              Daily UTC replay powered by <code className="font-mono">public.admin_history(p_days)</code>.
            </p>
          </div>
          <div className="v2-seg" role="group" aria-label="Replay range">
            {([7, 30, 90] as const).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => onRangeChange(d)}
                aria-pressed={range === d}
              >
                {d}d
              </button>
            ))}
          </div>
        </div>
        {historyStatus === "error" ? (
          <div
            role="alert"
            className="rounded-xl border border-[color:color-mix(in_srgb,var(--bad)_35%,transparent)] bg-[var(--bad-bg)] p-4 text-xs text-[var(--bad)]"
          >
            <p className="font-semibold">Unable to load replay history</p>
            <p className="mt-1">
              The <code className="font-mono">public.admin_history(p_days)</code> RPC returned an error or invalid payload. Check database logs and permissions.
            </p>
          </div>
        ) : (
          <div className="rounded-xl border border-[color:color-mix(in_srgb,var(--warn)_35%,transparent)] bg-[color:color-mix(in_srgb,var(--warn-bg)_60%,transparent)] p-4 text-xs text-[var(--ink)]">
            <p className="font-semibold">
              History RPC migration pending (<code className="font-mono">20261227000000_create_admin_history_rpc.sql</code>)
            </p>
            <p className="mt-1 text-[var(--muted)]">
              Apply the approved <code className="font-mono">admin_history(p_days)</code> migration to stream bounded UTC daily history without 1,000-row truncation. No synthetic or demo replay data is substituted.
            </p>
          </div>
        )}
      </section>
    );
  }

  const day = compiled.days[activeDay] || compiled.days[compiled.n - 1];
  const isToday = activeDay === compiled.n - 1;
  const activeEvent = compiled.eventByDay.get(activeDay) ?? null;

  return (
    <section className="v2-replay" aria-label={`Replay of the last ${compiled.n} days`}>
      <div className="v2-rp-h">
        <div>
          <h2>How the vault filled up</h2>
          <p className="mt-0.5 text-xs text-[var(--muted)]">
            UTC daily activity across platforms and categories ({history?.startDate} → {history?.endDate})
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={togglePlay}
            disabled={shouldPause}
            className="v2-btn solid"
          >
            {isPlaying ? (
              <>
                <Pause className="h-3.5 w-3.5" />
                Pause
              </>
            ) : clockRef.current >= compiled.n - 1 ? (
              <>
                <RotateCcw className="h-3.5 w-3.5" />
                Play again
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5" />
                Play
              </>
            )}
          </button>
          <div className="v2-seg" role="group" aria-label="Playback speed">
            {([1, 2] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setSpeed(s)}
                aria-pressed={speed === s}
              >
                {s}×
              </button>
            ))}
          </div>
          <div className="v2-seg" role="group" aria-label="Replay range">
            {([7, 30, 90] as const).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => onRangeChange(d)}
                aria-pressed={range === d}
              >
                {d}d
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="v2-rp-stage" ref={stageRef}>
        <ul className="v2-rp-src" ref={srcListRef}>
          {compiled.platforms.map((p, i) => (
            <li key={p}>
              <span>{p}</span>
              <b>{compiled.platCum[i]?.[activeDay] ?? 0}</b>
            </li>
          ))}
        </ul>

        <div className="v2-rp-door" ref={doorRef}>
          <svg viewBox="0 0 200 200" aria-hidden="true">
            <path className="plate" d="M62 24h76l38 38v76l-38 38H62l-38-38V62z" />
            <path className="rim" d="M66.5 35h67l31.5 31.5v67L133.5 165h-67L35 133.5v-67z" />
            <g className="bolts">
              {[
                [62, 24],
                [138, 24],
                [176, 62],
                [176, 138],
                [138, 176],
                [62, 176],
                [24, 138],
                [24, 62],
              ].map(([a, b], idx) => (
                <circle
                  key={idx}
                  cx={100 + (a - 100) * 0.925}
                  cy={100 + (b - 100) * 0.925}
                  r="2.6"
                />
              ))}
            </g>
            <g>
              {compiled.days.map((d, idx) => (
                <path
                  key={d.date}
                  className={`tk ${idx <= activeDay ? "on" : ""}`}
                  d={`M100 6V${compiled.n > 45 ? 15 : 18}`}
                  transform={`rotate(${(idx / compiled.n) * 360} 100 100)`}
                />
              ))}
            </g>
            <g className="hand" ref={handRef}>
              <path d="M100 1l5 9h-10z" />
            </g>
          </svg>
          <p>
            <strong>{isToday ? "Today" : formatShortDate(day.date)}</strong>
            <span>
              {day.links} {day.links === 1 ? "link" : "links"}
            </span>
          </p>
        </div>

        <ol className="v2-rp-case" ref={shelfListRef}>
          {compiled.categories.map((c, i) => (
            <li key={c}>
              <div className="shelf" />
              <p>
                <span>{c}</span>
                <b>{compiled.catCum[i]?.[activeDay] ?? 0}</b>
              </p>
            </li>
          ))}
        </ol>

        <canvas ref={canvasRef} className="v2-rp-cv" aria-hidden="true" />
      </div>

      <div className="v2-legend mt-3 justify-end">
        <span>
          <i style={{ background: "var(--book)" }} />
          To explore
        </span>
        <span>
          <i style={{ background: "var(--s2)" }} />
          Exploring
        </span>
        <span>
          <i style={{ background: "var(--s3)" }} />
          Completed
        </span>
        <span className="font-mono text-[11px]">
          1 book = {compiled.scaleK === 1 ? "1 link" : `${compiled.scaleK} links`}
        </span>
      </div>

      <div className="v2-rp-line">
        <div className="v2-rp-bars" ref={barsRef} aria-hidden="true">
          {compiled.days.map((d, idx) => (
            <i
              key={d.date}
              style={{
                height: `${Math.max(4, (d.links / compiled.maxDailyLinks) * 100)}%`,
              }}
              className={idx === activeDay ? "here" : idx < activeDay ? "on" : undefined}
            />
          ))}
        </div>

        <div>
          {Array.from(compiled.eventByDay.entries()).map(([idx, ev]) => (
            <button
              key={`${ev.date}-${ev.title}`}
              type="button"
              onClick={() => scrubToDay(idx)}
              style={{ left: `${((idx + 0.5) / compiled.n) * 100}%` }}
              className={`v2-rf ${ev.kind === "incident" ? "alarm" : ""} ${
                idx === activeDay ? "at" : ""
              }`}
              title={`${formatShortDate(ev.date)}: ${ev.title}`}
              aria-label={`${formatShortDate(ev.date)}: ${ev.title}`}
            >
              {ev.kind === "incident" ? (
                <AlertTriangle className="h-3 w-3" />
              ) : (
                <Megaphone className="h-3 w-3" />
              )}
            </button>
          ))}
        </div>

        <input
          type="range"
          min={0}
          max={compiled.n - 1}
          step={1}
          value={activeDay}
          onChange={(e) => scrubToDay(Number(e.target.value))}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") {
              e.preventDefault();
              scrubToDay(activeDay - 1);
            } else if (e.key === "ArrowRight") {
              e.preventDefault();
              scrubToDay(activeDay + 1);
            }
          }}
          aria-label="Replay day"
          aria-valuetext={`${formatShortDate(day.date)}, ${day.links} links saved`}
        />
        <span
          ref={headRef}
          className="v2-rp-head"
          style={{ left: `${((activeDay + 0.5) / compiled.n) * 100}%` }}
          aria-hidden="true"
        />
      </div>

      <div className="v2-rp-story">
        {activeEvent ? (
          <p>
            <b>{formatShortDate(activeEvent.date)}.</b> {activeEvent.title}{" "}
            <Link
              href={activeEvent.href}
              className="ml-1 font-medium text-[var(--accent-ink)] hover:underline"
            >
              Open →
            </Link>
          </p>
        ) : (
          <p>
            <b>{formatShortDate(day.date)}.</b> {day.links} links saved by{" "}
            {day.activeSavers} {day.activeSavers === 1 ? "person" : "people"},{" "}
            {day.joined} new {day.joined === 1 ? "account" : "accounts"},{" "}
            {day.reports} {day.reports === 1 ? "report" : "reports"}.
          </p>
        )}
      </div>

      <dl className="v2-rp-figs">
        <div>
          <dt>Links saved (cumulative)</dt>
          <dd>{compiled.cumLinks[activeDay] ?? 0}</dd>
          <small>{day.links} that day</small>
        </div>
        <div>
          <dt>Active savers</dt>
          <dd>{day.activeSavers}</dd>
          <small>UTC day</small>
        </div>
        <div>
          <dt>New accounts (cumulative)</dt>
          <dd>{compiled.cumJoined[activeDay] ?? 0}</dd>
          <small>{day.joined} that day</small>
        </div>
        <div>
          <dt>Open reports</dt>
          <dd>{day.openReports}</dd>
          <small>{day.reports} opened that day</small>
        </div>
      </dl>

      {history?.openReportsPartial && (
        <p role="status" className="mt-3 text-[11px] text-[var(--muted)]">
          Open-report history uses transition logs starting{" "}
          {history.openReportsCoverageStart
            ? formatShortDate(history.openReportsCoverageStart.slice(0, 10))
            : "migration"}
          ; earlier dates are approximated from <code className="font-mono">resolved_at</code>.
        </p>
      )}
    </section>
  );
}
