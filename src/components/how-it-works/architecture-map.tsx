import * as React from "react";
import { AnimatePresence, motion, useMotionValue, useMotionValueEvent, useSpring } from "motion/react";
import {
  AppWindow,
  Check,
  FileText,
  HardDrive,
  Inbox,
  KeyRound,
  Link2,
  Rows3,
  ScanSearch,
  Search,
  ShieldCheck,
  Wifi,
  WifiOff,
} from "lucide-react";
import { VaultEmblem } from "@/components/layout/brand";
import type { ReplayLink } from "@/lib/how-it-works/replay-link";
import { AppScreen } from "./app-screen";
import { TALL, WIDE, type Box, type MapLayout } from "./map-layout";
import { EDGE_ENDS, type EdgeId, type NodeId, type PacketIcon, type Story } from "./story-data";
import { TechLogo } from "./tech-logo";
import type { StoryPlayer } from "./use-story-player";
import styles from "./how-it-works.module.css";

const PACKET_ICONS: Record<PacketIcon, typeof Link2> = {
  link: Link2,
  page: FileText,
  key: KeyRound,
  check: Check,
  search: Search,
  rows: Rows3,
  app: AppWindow,
};

/** Connections that need the internet. */
const ONLINE_EDGES = new Set<EdgeId>([
  "app-pages",
  "app-reader",
  "safety-web",
  "app-signin",
  "app-vault",
  "queue-vault",
]);

const TAIL = [0.035, 0.07, 0.11, 0.155];
const place = ({ x, y, w, h }: Box): React.CSSProperties => ({ left: x, top: y, width: w, height: h });

interface ArchitectureMapProps {
  story: Story;
  player: StoryPlayer;
  link: ReplayLink;
  reducedMotion: boolean;
}

export function ArchitectureMap({ story, player, link, reducedMotion }: ArchitectureMapProps) {
  const { position, travel, playing } = player;
  const viewport = React.useRef<HTMLDivElement>(null);
  const [size, setSize] = React.useState<{ width: number; height: number } | null>(null);
  const layout: MapLayout = size && size.width < 900 ? TALL : WIDE;
  const wide = layout.name === "wide";
  const scale = size
    ? wide
      ? Math.min(1, size.width / layout.w, Math.max(0.82, (size.height - 330) / layout.h))
      : Math.min(1.2, size.width / layout.w)
    : 1;

  React.useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth, height: window.innerHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  const stageHeight = wide ? layout.h * scale : Math.max(340, Math.min(560, (size?.height ?? 800) - 420));

  const step = story.steps[position.step];
  const hop = step.hops[position.hop];
  const scene = position.started ? (position.arrived ? step.after : step.before) : null;
  const screen = scene?.screen ?? "library";

  // Which connections and parts belong to the journey so far.
  const travelled = new Set<EdgeId>();
  const lit = new Set<NodeId>();
  if (position.started) {
    story.steps.slice(0, position.step + 1).forEach((item, index) => {
      item.hops.forEach((other, hopIndex) => {
        if (index === position.step && hopIndex > position.hop) return;
        travelled.add(other.edge);
        EDGE_ENDS[other.edge].forEach((node) => lit.add(node));
      });
    });
  }
  const [first, last] = EDGE_ENDS[hop.edge];
  const from = hop.back ? last : first;
  const to = hop.back ? first : last;

  // The packet, its tail and the camera are driven straight from the clock.
  const edges = React.useRef<Partial<Record<EdgeId, SVGPathElement | null>>>({});
  const trail = React.useRef<SVGPathElement>(null);
  const tail = React.useRef<(SVGCircleElement | null)[]>([]);
  const packetX = useMotionValue(0);
  const packetY = useMotionValue(0);
  const cameraTarget = useMotionValue(0);
  const cameraSpring = useSpring(cameraTarget, { stiffness: 70, damping: 20 });
  const cameraY = reducedMotion ? cameraTarget : cameraSpring;

  const draw = React.useCallback(
    (progress: number) => {
      const path = edges.current[hop.edge];
      if (!path) return;
      const length = path.getTotalLength();
      const at = (value: number) => {
        const clamped = Math.max(0, Math.min(1, value));
        return path.getPointAtLength(length * (hop.back ? 1 - clamped : clamped));
      };
      const point = at(progress);
      packetX.set(point.x);
      packetY.set(point.y);
      tail.current.forEach((dot, index) => {
        const spot = at(progress - TAIL[index]);
        dot?.setAttribute("cx", String(spot.x));
        dot?.setAttribute("cy", String(spot.y));
      });
      if (trail.current) {
        trail.current.style.strokeDasharray = hop.back
          ? `0 ${length * (1 - progress)} ${length * progress} ${length}`
          : `${length * progress} ${length}`;
      }
      if (!wide) {
        const visible = stageHeight / scale;
        const a = layout.nodes[from];
        const b = layout.nodes[to];
        const top = Math.min(a.y, b.y) - 20;
        const bottom = Math.max(a.y + a.h, b.y + b.h) + 20;
        const middle = (box: Box) => box.y + box.h / 2;
        const centre =
          bottom - top <= visible ? (top + bottom) / 2 : middle(a) + (middle(b) - middle(a)) * progress;
        cameraTarget.set(-Math.max(0, Math.min(layout.h - visible, centre - visible / 2)) * scale);
      }
    },
    [cameraTarget, from, hop.back, hop.edge, layout, packetX, packetY, scale, stageHeight, to, wide],
  );

  useMotionValueEvent(travel, "change", draw);
  React.useLayoutEffect(() => {
    draw(travel.get());
    if (wide) cameraTarget.jump(0);
  }, [cameraTarget, draw, travel, wide]);

  const node = (id: NodeId) => {
    const active = position.started && (id === from || (id === to && position.arrived));
    return {
      style: place(layout.nodes[id]),
      className: [
        styles.node,
        position.started && !lit.has(id) ? styles.dim : "",
        active || (position.started && id === to && position.arrived) ? styles.hot : "",
      ].join(" "),
      "data-node": id,
    };
  };
  const landed = position.arrived && !reducedMotion ? `${story.id}-${position.step}` : null;
  const pulse = (id: NodeId) =>
    landed && id === to ? <span key={landed} className={styles.pulse} aria-hidden="true" /> : null;
  const PacketGlyph = PACKET_ICONS[hop.icon];
  // Small actions that show what each part is doing.
  const checked =
    story.id === "save" &&
    position.started &&
    (position.step > 1 || (position.step === 1 && position.arrived));
  const scanning = screen === "reading";
  const asking = screen === "searching" && position.arrived;
  const found = story.id === "search" && position.started && position.step === 1;
  const reconnected = story.id === "offline" && position.started && position.step >= 2;
  const showPacket = position.started && !position.arrived;

  return (
    <div
      ref={viewport}
      className={`${styles.viewport} ${playing ? "" : styles.still}`}
      style={{ height: stageHeight, visibility: size ? "visible" : "hidden" }}
      aria-hidden="true"
    >
      <motion.div
        className={styles.canvas}
        data-layout={layout.name}
        style={{
          width: layout.w,
          height: layout.h,
          scale,
          y: cameraY,
          x: size ? (size.width - layout.w * scale) / 2 : 0,
        }}
      >
        {/* Places */}
        <motion.div
          className={styles.window}
          style={place(layout.window)}
          initial={{ opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1] }}
        >
          <div className={styles.chrome}>
            <i />
            <i />
            <i />
            <span>
              <VaultEmblem size={13} /> devvault.site
            </span>
            <AnimatePresence mode="popLayout">
              {scene?.offline && (
                <motion.em
                  initial={{ opacity: 0, scale: 0.8 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.8 }}
                >
                  <WifiOff size={12} /> No connection
                </motion.em>
              )}
              {reconnected && (
                <motion.em
                  className={styles.online}
                  initial={{ opacity: 0, scale: 0.8 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.8 }}
                >
                  <Wifi size={12} /> Back online
                </motion.em>
              )}
            </AnimatePresence>
          </div>
        </motion.div>
        <Panel box={layout.server} from={-24} className={styles.server}>
          <TechLogo name="vercel" size={14} /> DevVault server
        </Panel>
        <Panel box={layout.cloud} from={24}>
          <TechLogo name="supabase" size={16} /> Supabase
        </Panel>

        {/* Connections */}
        <svg
          className={styles.edges}
          width={layout.w}
          height={layout.h}
          viewBox={`0 0 ${layout.w} ${layout.h}`}
        >
          {(Object.keys(layout.edges) as EdgeId[]).map((id, index) => (
            <motion.path
              key={`${layout.name}-${id}`}
              ref={(element: SVGPathElement | null) => {
                edges.current[id] = element;
              }}
              d={layout.edges[id]}
              className={travelled.has(id) ? styles.edgeUsed : styles.edge}
              initial={{ opacity: 0 }}
              animate={{
                opacity:
                  scene?.offline && ONLINE_EDGES.has(id)
                    ? 0.1
                    : position.started && !travelled.has(id)
                      ? 0.45
                      : 1,
              }}
              transition={{ duration: 0.5, delay: position.started ? 0 : 0.35 + index * 0.05 }}
            />
          ))}
          {position.started && <path ref={trail} d={layout.edges[hop.edge]} className={styles.trail} />}
          {showPacket &&
            !reducedMotion &&
            TAIL.map((offset, index) => (
              <circle
                key={offset}
                ref={(element) => {
                  tail.current[index] = element;
                }}
                r={6 - index * 1.1}
                opacity={0.5 - index * 0.1}
                className={styles.tail}
              />
            ))}
        </svg>

        {/* Your browser */}
        <div {...node("app")} data-screen={screen}>
          <AppScreen screen={screen} link={link} />
          {pulse("app")}
        </div>
        <div {...node("copy")}>
          <Part icon={<HardDrive size={18} />} name="Saved copy" note="on this device" />
          {pulse("copy")}
        </div>
        <div {...node("queue")}>
          <Part icon={<Inbox size={18} />} name="Waiting list" note="on this device" />
          <AnimatePresence>
            {scene?.queued && (
              <motion.span
                className={styles.badge}
                initial={{ scale: 0 }}
                animate={{ scale: 1 }}
                exit={{ scale: 0 }}
                transition={{ type: "spring", stiffness: 420, damping: 18 }}
              >
                1
              </motion.span>
            )}
          </AnimatePresence>
          {pulse("queue")}
        </div>

        {/* DevVault server */}
        <div {...node("pages")}>
          <Part icon={<TechLogo name="nextjs" />} name="App pages" note="Next.js" />
          {pulse("pages")}
        </div>
        <div {...node("reader")}>
          <Part
            icon={<ScanSearch size={18} />}
            name="Link reader"
            note="finds the title"
            scanning={scanning}
          />
          {pulse("reader")}
        </div>
        <div {...node("safety")}>
          <Part icon={<ShieldCheck size={18} />} name="Safety check" note="runs first" />
          <AnimatePresence>
            {checked && (
              <motion.span
                className={styles.stamp}
                initial={{ opacity: 0, scale: 1.7, rotate: -10 }}
                animate={{ opacity: 1, scale: 1, rotate: 0 }}
                exit={{ opacity: 0 }}
                transition={{ type: "spring", stiffness: 420, damping: 22 }}
              >
                <Check size={12} strokeWidth={2.8} /> Allowed
              </motion.span>
            )}
          </AnimatePresence>
          {pulse("safety")}
        </div>
        <div {...node("web")}>
          <Part icon={<TechLogo name="globe" />} name="The web" note="any public page" />
          {wide && (
            <span className={styles.sources}>
              <TechLogo name="github" size={15} />
              <TechLogo name="youtube" size={15} />
              <TechLogo name="instagram" size={15} />
            </span>
          )}
          {pulse("web")}
        </div>

        {/* Supabase */}
        <div {...node("signin")}>
          <Part icon={<KeyRound size={18} />} name="Sign-in" note="Supabase Auth" />
          {pulse("signin")}
        </div>
        <div {...node("vault")} data-focal="true">
          <Part icon={<TechLogo name="postgresql" />} name="Your vault" note="PostgreSQL" />
          <ul className={`${styles.rows} ${asking ? styles.rowsAsked : ""}`}>
            <AnimatePresence initial={false}>
              {scene?.inVault && (
                <motion.li
                  key="new"
                  className={story.id !== "search" || found ? styles.rowNew : ""}
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 26 }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
                >
                  <span>{link.title}</span>
                </motion.li>
              )}
              <li key="a" className={found ? styles.rowNew : ""}>
                <span>React hooks explained</span>
              </li>
              <li key="b">
                <span>How indexes work</span>
              </li>
              <li key="c">
                <span>A short guide to type</span>
              </li>
            </AnimatePresence>
          </ul>
          {pulse("vault")}
        </div>

        {/* What is travelling */}
        <motion.div className={styles.packet} style={{ x: packetX, y: packetY }}>
          <AnimatePresence>
            {showPacket && (
              <motion.span
                key={`${story.id}-${position.step}-${position.hop}`}
                style={{ x: "-50%", y: "-50%" }}
                initial={{ opacity: 0, scale: 0.5 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.5 }}
                transition={{ type: "spring", stiffness: 380, damping: 24 }}
              >
                <PacketGlyph size={13} strokeWidth={2.2} /> {hop.label}
              </motion.span>
            )}
          </AnimatePresence>
        </motion.div>
      </motion.div>
    </div>
  );
}

function Panel({
  box,
  from,
  className = "",
  children,
}: {
  box: Box;
  from: number;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <motion.div
      className={`${styles.panel} ${className}`}
      style={place(box)}
      initial={{ opacity: 0, x: from }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.7, delay: 0.15, ease: [0.16, 1, 0.3, 1] }}
    >
      <b>{children}</b>
    </motion.div>
  );
}

function Part({
  icon,
  name,
  note,
  scanning,
}: {
  icon: React.ReactNode;
  name: string;
  note: string;
  scanning?: boolean;
}) {
  return (
    <span className={styles.part}>
      <span className={`${styles.partIcon} ${scanning ? styles.scan : ""}`}>{icon}</span>
      <span>
        <b>{name}</b>
        <small>{note}</small>
      </span>
    </span>
  );
}
