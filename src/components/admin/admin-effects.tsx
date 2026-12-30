"use client";

import React, {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ElementType,
  type ReactNode,
  type RefObject,
} from "react";
import { useAdminMotion } from "@/components/admin/admin-motion-context";

const COUNT_MS = 850;
const FLIP_MS = 360;
/** Above this many rows, measuring costs more than the movement is worth. */
const FLIP_MAX_ROWS = 200;

const formatNumber = new Intl.NumberFormat("en-GB");

/**
 * A number that counts up from zero the first time it is seen, then never again.
 * Frames write straight to the DOM, so React does not re-render while it counts.
 */
export function CountUp({
  value,
  suffix = "",
  className = "",
}: {
  value: number;
  suffix?: string;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const startedRef = useRef(false);
  const { shouldPause } = useAdminMotion();
  const pausedRef = useRef(shouldPause);
  pausedRef.current = shouldPause;
  const finalText = `${formatNumber.format(value)}${suffix}`;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (startedRef.current || pausedRef.current || value < 2) {
      startedRef.current = true;
      el.textContent = finalText;
      return;
    }

    let raf = 0;
    el.textContent = `0${suffix}`;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      startedRef.current = true;
      const startedAt = performance.now();
      const frame = (now: number) => {
        const k = Math.min(1, Math.max(0, (now - startedAt) / COUNT_MS));
        if (k >= 1 || pausedRef.current) {
          el.textContent = finalText;
          return;
        }
        const eased = 1 - Math.pow(1 - k, 3);
        el.textContent = `${formatNumber.format(Math.round(value * eased))}${suffix}`;
        raf = requestAnimationFrame(frame);
      };
      raf = requestAnimationFrame(frame);
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      cancelAnimationFrame(raf);
      el.textContent = finalText;
    };
  }, [value, suffix, finalText]);

  return (
    <>
      <span ref={ref} aria-hidden="true" className={`tabular-nums ${className}`}>
        {finalText}
      </span>
      <span className="sr-only">{finalText}</span>
    </>
  );
}

type PlayPhase = "wait" | "on" | "done";

/**
 * Plays the drawing animations inside it once, when it first scrolls into view.
 * `wait` holds the first frame and `done` removes the animations, so sorting,
 * filtering, saving or un-pausing motion can never replay them.
 */
export function PlayOnce({
  children,
  className = "",
  as: Tag = "div",
  holdMs = 1800,
  ...rest
}: {
  children: ReactNode;
  className?: string;
  as?: ElementType;
  holdMs?: number;
} & Omit<React.HTMLAttributes<HTMLElement>, "className" | "children">) {
  const ref = useRef<HTMLElement>(null);
  const [phase, setPhase] = useState<PlayPhase>("wait");
  const { shouldPause } = useAdminMotion();

  useEffect(() => {
    if (phase !== "wait") return;
    if (shouldPause) {
      setPhase("done");
      return;
    }
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setPhase("on");
      },
      { threshold: 0.12 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [phase, shouldPause]);

  useEffect(() => {
    if (phase !== "on") return;
    const timer = setTimeout(() => setPhase("done"), shouldPause ? 0 : holdMs);
    return () => clearTimeout(timer);
  }, [phase, shouldPause, holdMs]);

  return (
    <Tag ref={ref} data-play={phase} className={className} {...rest}>
      {children}
    </Tag>
  );
}

interface FlipGroupProps {
  children: ReactNode;
  className?: string;
  as?: ElementType;
  paused: boolean;
}

type FlipSnapshot = Map<string, DOMRect> | null;

/**
 * Measures every `[data-flip]` descendant just before React changes the DOM, then
 * slides each one from its old place. A class is needed for the before-update hook.
 */
class FlipGroupBase extends React.Component<FlipGroupProps> {
  private root = React.createRef<HTMLElement>();

  private rows(): HTMLElement[] {
    return Array.from(this.root.current?.querySelectorAll<HTMLElement>("[data-flip]") ?? []);
  }

  getSnapshotBeforeUpdate(): FlipSnapshot {
    if (this.props.paused) return null;
    const rows = this.rows();
    if (rows.length === 0 || rows.length > FLIP_MAX_ROWS) return null;
    return new Map(rows.map((el) => [el.dataset.flip || "", el.getBoundingClientRect()]));
  }

  componentDidUpdate(_prev: FlipGroupProps, _state: unknown, before: FlipSnapshot) {
    if (!before) return;
    for (const el of this.rows()) {
      const from = before.get(el.dataset.flip || "");
      if (!from) continue;
      const to = el.getBoundingClientRect();
      const dx = from.left - to.left;
      const dy = from.top - to.top;
      if (Math.abs(dx) <= 2 && Math.abs(dy) <= 2) continue;
      el.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }],
        { duration: FLIP_MS, easing: "cubic-bezier(0.2, 0.8, 0.3, 1)" }
      );
    }
  }

  render() {
    const { as: Tag = "div", className, children } = this.props;
    return (
      <Tag ref={this.root} className={className}>
        {children}
      </Tag>
    );
  }
}

export function FlipGroup(props: Omit<FlipGroupProps, "paused">) {
  const { shouldPause } = useAdminMotion();
  return <FlipGroupBase {...props} paused={shouldPause} />;
}

/**
 * Runs `draw` on every frame, only while the element is on screen, the tab is
 * visible and `enabled` is true.
 */
export function useVisibleLoop(
  ref: RefObject<Element | null>,
  draw: (now: number) => void,
  enabled: boolean
) {
  const drawRef = useRef(draw);
  drawRef.current = draw;

  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    let raf = 0;
    let onScreen = false;

    const frame = (now: number) => {
      drawRef.current(now);
      raf = requestAnimationFrame(frame);
    };
    const sync = () => {
      const run = onScreen && !document.hidden;
      if (run && !raf) raf = requestAnimationFrame(frame);
      if (!run && raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    };
    const observer = new IntersectionObserver((entries) => {
      onScreen = entries[entries.length - 1]?.isIntersecting ?? false;
      sync();
    });
    observer.observe(el);
    document.addEventListener("visibilitychange", sync);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
      cancelAnimationFrame(raf);
    };
  }, [ref, enabled]);
}
