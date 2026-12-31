"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Code2,
  Database,
  FileCode2,
  Globe,
  HardDrive,
  Home,
  Inbox,
  Library,
  Lock,
  Mail,
  Play,
  Plus,
  RotateCcw,
  Settings,
  Shield,
  Sliders,
} from "lucide-react";
import type {
  ProjectMapNode,
  ProjectMapTask,
  ProjectRepoFacts,
} from "@/lib/admin/project-map";
import { CountUp } from "@/components/admin/admin-effects";
import { useAdminMotion } from "@/components/admin/admin-motion-context";

interface ProjectMapViewProps {
  cols: readonly string[];
  nodes: ProjectMapNode[];
  tasks: ProjectMapTask[];
  facts: ProjectRepoFacts;
  ciChecks: string[];
}

function NodeIcon({ icon }: { icon: ProjectMapNode["icon"] }) {
  const cls = "h-3.5 w-3.5 shrink-0";
  switch (icon) {
    case "plus":
      return <Plus className={cls} />;
    case "library":
      return <Library className={cls} />;
    case "lock":
      return <Lock className={cls} />;
    case "gear":
      return <Settings className={cls} />;
    case "inbox":
      return <Inbox className={cls} />;
    case "shield":
      return <Shield className={cls} />;
    case "home":
      return <Home className={cls} />;
    case "code":
      return <Code2 className={cls} />;
    case "route":
      return <FileCode2 className={cls} />;
    case "db":
      return <Database className={cls} />;
    case "auth":
      return <Sliders className={cls} />;
    case "storage":
      return <HardDrive className={cls} />;
    case "mail":
      return <Mail className={cls} />;
    default:
      return <Globe className={cls} />;
  }
}

const easeInOut = (t: number) =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

export function ProjectMapView({
  cols,
  nodes,
  tasks,
  facts,
  ciChecks,
}: ProjectMapViewProps) {
  const { shouldPause } = useAdminMotion();
  const [taskIndex, setTaskIndex] = useState(0);
  const [activeStep, setActiveStep] = useState(0);
  const [isPlaying, setIsPlaying] = useState(true);
  // Raised to run the current step again, even when the step itself did not change.
  const [run, setRun] = useState(0);
  const [ciRun, setCiRun] = useState(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const dotRef = useRef<SVGRectElement>(null);
  const pathRefs = useRef<Record<string, SVGPathElement | null>>({});
  const nodeRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [stageWidth, setStageWidth] = useState(1100);

  const currentTask = tasks[taskIndex] ?? tasks[0];

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      if (el.clientWidth > 0) setStageWidth(el.clientWidth);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const layout = useMemo(() => {
    const H = 500;
    const top = 34;
    const w = Math.max(640, stageWidth);
    const bw = Math.min(232, (w - 3 * 48) / 4);
    const pos: Record<string, [number, number]> = {};
    for (let c = 0; c < 4; c++) {
      const colNodes = nodes.filter((n) => n.col === c);
      const gap = (H - top) / Math.max(1, colNodes.length);
      colNodes.forEach((n, r) => {
        pos[n.id] = [(c / 3) * (w - bw), top + gap * (r + 0.5)];
      });
    }
    const edgeSet = new Map<string, [string, string]>();
    for (const t of tasks) {
      for (const s of t.steps) {
        edgeSet.set(`${s.from}>${s.to}`, [s.from, s.to]);
      }
    }
    return { w, H, bw, pos, edges: Array.from(edgeSet.values()) };
  }, [nodes, tasks, stageWidth]);

  // Animate dot along the active step SVG path with 900ms --ease-in-out
  useEffect(() => {
    const steps = currentTask.steps;
    if (activeStep < 0 || activeStep >= steps.length) {
      dotRef.current?.setAttribute("visibility", "hidden");
      return;
    }

    const step = steps[activeStep];
    const key = `${step.from}>${step.to}`;
    const pathEl = pathRefs.current[key];

    if (shouldPause || !pathEl || typeof pathEl.getTotalLength !== "function") {
      dotRef.current?.setAttribute("visibility", "hidden");
      if (isPlaying && !shouldPause && activeStep + 1 < steps.length) {
        const timer = window.setTimeout(() => setActiveStep((s) => s + 1), 900);
        return () => window.clearTimeout(timer);
      }
      return;
    }

    const len = pathEl.getTotalLength();
    // The line draws itself behind the card that travels along it.
    const line = pathEl.animate(
      [
        { strokeDasharray: `${len}`, strokeDashoffset: len },
        { strokeDasharray: `${len}`, strokeDashoffset: 0 },
      ],
      { duration: 900, easing: "cubic-bezier(0.65, 0, 0.35, 1)" }
    );
    const start = performance.now();
    let raf = 0;
    let nextTimer = 0;
    dotRef.current?.setAttribute("visibility", "visible");

    const tick = (now: number) => {
      if (document.hidden) {
        raf = requestAnimationFrame(tick);
        return;
      }
      const k = Math.min(1, (now - start) / 900);
      const pt = pathEl.getPointAtLength(easeInOut(k) * len);
      dotRef.current?.setAttribute("transform", `translate(${pt.x} ${pt.y})`);
      if (k < 1) {
        raf = requestAnimationFrame(tick);
        return;
      }
      nodeRefs.current[step.to]?.animate(
        [{ transform: "none" }, { transform: "scale(1.05)", offset: 0.35 }, { transform: "none" }],
        { duration: 500, easing: "ease-out" }
      );
      if (isPlaying && activeStep + 1 < steps.length) {
        nextTimer = window.setTimeout(() => setActiveStep((s) => s + 1), 850);
      }
    };

    raf = requestAnimationFrame(tick);
    return () => {
      line.cancel();
      cancelAnimationFrame(raf);
      window.clearTimeout(nextTimer);
    };
  }, [activeStep, currentTask, isPlaying, run, shouldPause]);

  const activeNodeSet = useMemo(() => {
    const set = new Set<string>();
    for (const s of currentTask.steps) {
      set.add(s.from);
      set.add(s.to);
    }
    return set;
  }, [currentTask]);

  const litNodeSet = useMemo(() => {
    const set = new Set<string>();
    const maxIdx = shouldPause ? currentTask.steps.length - 1 : activeStep;
    currentTask.steps.slice(0, maxIdx + 1).forEach((s) => {
      set.add(s.from);
      set.add(s.to);
    });
    return set;
  }, [currentTask, activeStep, shouldPause]);

  const selectTask = (idx: number) => {
    setTaskIndex(idx);
    setActiveStep(0);
    setIsPlaying(true);
    setRun((n) => n + 1);
  };

  return (
    <div className="space-y-8">
      <div className="v2-head">
        <div className="flex-1">
          <h1>Project map</h1>
          <p>
            Every part of DevVault, counted from the code at{" "}
            <code className="font-mono text-xs">{facts.commit}</code>.
          </p>
        </div>
      </div>

      <section className="v2-glass-card">
        <div className="v2-sec-h">
          <h2>Follow what people do</h2>
          <p>Pick a flow and watch it move through the real routes and tables</p>
          <button
            type="button"
            className="v2-btn ml-auto"
            onClick={() => {
              setActiveStep(0);
              setIsPlaying(true);
              setRun((n) => n + 1);
            }}
          >
            <RotateCcw className="h-4 w-4" />
            Play again
          </button>
        </div>

        <div className="mb-4 flex flex-wrap gap-1.5" role="group" aria-label="User flows">
          {tasks.map((t, i) => (
            <button
              key={t.id}
              type="button"
              onClick={() => selectTask(i)}
              aria-pressed={i === taskIndex}
              className={`inline-flex min-h-[36px] items-center gap-2 rounded-lg border px-3 text-sm font-medium transition-colors ${
                i === taskIndex
                  ? "border-[var(--ink)] bg-[var(--ink)] text-[var(--canvas)]"
                  : "border-[var(--rule)] bg-[var(--surface)] text-[var(--ink)] hover:border-[var(--rule-strong)]"
              }`}
            >
              {t.title}
            </button>
          ))}
        </div>

        {/* Desktop interactive SVG + node stage */}
        <div
          ref={stageRef}
          tabIndex={0}
          className="hidden overflow-x-auto md:block focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          role="region"
          aria-label="Architecture diagram showing how DevVault routes, services, and tables connect"
        >
          <div className="relative" style={{ width: layout.w, height: layout.H }}>
          <svg
            className="v2-mp-lines pointer-events-none absolute inset-0"
            width={layout.w}
            height={layout.H}
            aria-hidden="true"
          >
            {layout.edges.map(([a, b]) => {
              const p1 = layout.pos[a];
              const p2 = layout.pos[b];
              if (!p1 || !p2) return null;
              const x1 = p1[0] + layout.bw;
              const y1 = p1[1];
              const x2 = p2[0];
              const y2 = p2[1];
              const m = (x1 + x2) / 2;
              const key = `${a}>${b}`;
              const stepIdx = currentTask.steps.findIndex(
                (s) => s.from === a && s.to === b
              );
              const inTask = stepIdx >= 0;
              const lit =
                inTask &&
                (shouldPause || stepIdx <= activeStep);
              return (
                <path
                  key={key}
                  ref={(el) => {
                    pathRefs.current[key] = el;
                  }}
                  d={`M${x1},${y1}C${m},${y1} ${m},${y2} ${x2},${y2}`}
                  className={lit ? "lit" : inTask ? "in" : ""}
                />
              );
            })}
            <rect
              ref={dotRef}
              width="16"
              height="12"
              x="-8"
              y="-6"
              rx="2"
              fill="var(--accent)"
              stroke="var(--canvas)"
              strokeWidth="2"
              visibility="hidden"
            />
          </svg>

          {cols.map((colTitle, c) => (
            <b
              key={colTitle}
              className="absolute top-0 text-sm font-semibold text-[var(--ink)]"
              style={{
                left: `${(c / 3) * (layout.w - layout.bw)}px`,
                width: `${layout.bw}px`,
              }}
            >
              {colTitle}
            </b>
          ))}

          {nodes.map((node) => {
            const p = layout.pos[node.id];
            if (!p) return null;
            const inTask = activeNodeSet.has(node.id);
            const lit = litNodeSet.has(node.id);
            return (
              <div
                key={node.id}
                ref={(el) => {
                  nodeRefs.current[node.id] = el;
                }}
                className={`v2-mp-n ${lit ? "lit" : inTask ? "in" : ""}`}
                style={{
                  left: `${p[0]}px`,
                  top: `${p[1] - 14}px`,
                  width: `${layout.bw}px`,
                }}
              >
                <NodeIcon icon={node.icon} />
                <span
                  className={
                    node.col === 1 || node.col === 2
                      ? "truncate font-mono text-[12px]"
                      : "truncate"
                  }
                >
                  {node.label}
                </span>
              </div>
            );
          })}
          </div>
        </div>

        {/* Accessible step-by-step progression (also mobile view) */}
        <h3 className="sr-only">{currentTask.title}, step by step</h3>
        <ol className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {currentTask.steps.map((step, i) => {
            const done = shouldPause || i < activeStep;
            const here = !shouldPause && i === activeStep;
            return (
              <li key={`${step.from}-${step.to}-${i}`}>
                <button
                  type="button"
                  onClick={() => {
                    setIsPlaying(false);
                    setActiveStep(i);
                    setRun((n) => n + 1);
                  }}
                  className={`flex h-full w-full flex-col items-start border-t-[3px] pt-3 text-left transition-colors ${
                    here || done
                      ? "border-[var(--accent)]"
                      : "border-[var(--rule)]"
                  }`}
                >
                  <span className="mb-1.5 inline-flex items-center gap-2 text-xs font-semibold">
                    <span
                      className={`inline-flex h-6 w-6 items-center justify-center rounded-full ${
                        here || done
                          ? "bg-[var(--accent)] text-[var(--on-accent)]"
                          : "bg-[var(--sunken)] text-[var(--ink)]"
                      }`}
                    >
                      {i + 1}
                    </span>
                    <span className="font-mono text-[11px] text-[var(--muted)]">
                      {step.from} → {step.to}
                    </span>
                  </span>
                  <b className={here ? "font-semibold" : "font-medium"}>
                    {step.summary}
                  </b>
                </button>
              </li>
            );
          })}
        </ol>
      </section>

      {/* Real codebase figures */}
      <section className="grid grid-cols-2 border-y border-[var(--rule)] sm:grid-cols-3 lg:grid-cols-6">
        {[
          ["Lines of code", facts.lines, `${facts.files} TS/TSX files`],
          ["Components", facts.components, "React files"],
          ["API routes", facts.apiRoutes, "On the server"],
          ["Migrations", facts.migrations, "Supabase SQL files"],
          ["CI checks", facts.ciScripts, "Plus type-check, lint & build"],
          ["Written guides", facts.docs, "In docs/"],
        ].map(([label, val, sub], idx) => (
          <div
            key={label}
            className={`px-4 py-4 ${idx > 0 ? "border-l border-[var(--rule)]" : "pl-0"}`}
          >
            <dt className="text-xs text-[var(--muted)]">{label}</dt>
            <dd className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">
              <CountUp value={Number(val)} />
            </dd>
            <small className="text-xs text-[var(--muted)]">{sub}</small>
          </div>
        ))}
      </section>

      {/* CI guard list */}
      <section className="v2-glass-card">
        <div className="v2-sec-h">
          <h2>What guards every change</h2>
          <p>Runs on GitHub Actions for each push to main</p>
          <button
            type="button"
            className="v2-btn ml-auto"
            disabled={shouldPause}
            onClick={() => setCiRun((n) => n + 1)}
          >
            <Play className="h-4 w-4" />
            Play
          </button>
        </div>
        <div key={ciRun} className={`v2-ci ${ciRun > 0 ? "run" : ""}`}>
        <div className="grid gap-2 sm:grid-cols-4">
          {[
            ["Install", "npm ci"],
            ["Types", "npm run type-check"],
            ["Lint", "npm run lint"],
            ["Build", "npm run build"],
          ].map(([name, cmd], i) => (
            <div
              key={name}
              data-ci=""
              style={{ ["--i" as string]: i }}
              className="rounded-lg bg-[var(--good-bg)] p-3 text-sm"
            >
              <div className="flex items-center gap-1.5 font-semibold text-[var(--good)]">
                <Check className="h-3.5 w-3.5" />
                {name}
              </div>
              <code className="mt-1 block font-mono text-xs text-[var(--muted)]">
                {cmd}
              </code>
            </div>
          ))}
        </div>
        <ul className="mt-4 grid gap-x-6 gap-y-1.5 sm:grid-cols-2 lg:grid-cols-4">
          {ciChecks.map((script, i) => (
            <li
              key={script}
              data-ci=""
              style={{ ["--i" as string]: i + 4 }}
              className="flex items-center gap-2 text-xs text-[var(--ink)]"
            >
              <Check className="h-3.5 w-3.5 shrink-0 text-[var(--good)]" />
              <code className="font-mono">{script}</code>
            </li>
          ))}
        </ul>
        </div>
      </section>
    </div>
  );
}
