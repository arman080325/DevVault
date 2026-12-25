import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import { Check, CloudOff, Clock, Database, FileText, Play, Search } from "lucide-react";
import { VaultEmblem } from "@/components/layout/brand";
import type { ReplayLink } from "@/lib/how-it-works/replay-link";
import type { ScreenId } from "./story-data";
import { TechLogo } from "./tech-logo";
import styles from "./how-it-works.module.css";

const SETTLE = { duration: 0.35, ease: [0.16, 1, 0.3, 1] } as const;

function KindIcon({ kind }: { kind: ReplayLink["kind"] | "database" }) {
  if (kind === "github") return <TechLogo name="github" size={18} />;
  if (kind === "video") return <TechLogo name="youtube" size={18} />;
  if (kind === "instagram") return <TechLogo name="instagram" size={18} />;
  if (kind === "database") return <Database size={18} strokeWidth={1.7} aria-hidden="true" />;
  return <FileText size={18} strokeWidth={1.7} aria-hidden="true" />;
}

function Row({
  kind,
  title,
  meta,
  fresh,
  waiting,
}: {
  kind: ReplayLink["kind"] | "database";
  title: string;
  meta: string;
  fresh?: boolean;
  waiting?: boolean;
}) {
  return (
    <motion.li
      layout="position"
      className={`${styles.row} ${fresh ? styles.rowFresh : ""}`}
      initial={{ opacity: 0, y: -14 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
      transition={SETTLE}
    >
      <span className={styles.rowIcon}>
        <KindIcon kind={kind} />
      </span>
      <span className={styles.rowText}>
        <b>{title}</b>
        <small>
          {waiting && <Clock size={11} aria-hidden="true" />}
          {waiting ? "Waiting to sync" : meta}
        </small>
      </span>
    </motion.li>
  );
}

function Notice({
  icon,
  children,
  tone,
}: {
  icon: React.ReactNode;
  children: React.ReactNode;
  tone?: "good";
}) {
  return (
    <motion.p
      className={`${styles.notice} ${tone === "good" ? styles.noticeGood : ""}`}
      initial={{ opacity: 0, scale: 0.96 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={SETTLE}
    >
      {icon}
      {children}
    </motion.p>
  );
}

/** Text that wipes in, or a placeholder bar while it is unknown. */
function Field({ label, value, typed }: { label: string; value?: string; typed?: boolean }) {
  return (
    <div className={styles.field}>
      <span>{label}</span>
      <div>
        {value ? (
          <motion.b
            key={value}
            initial={{ clipPath: "inset(0 100% 0 0)" }}
            animate={{ clipPath: "inset(0 0% 0 0)" }}
            transition={{ duration: typed ? 0.7 : 0.5, ease: typed ? "linear" : [0.16, 1, 0.3, 1] }}
          >
            {value}
          </motion.b>
        ) : (
          <i className={styles.skeleton} />
        )}
      </div>
    </div>
  );
}

function CaptureForm({ screen, link }: { screen: ScreenId; link: ReplayLink }) {
  const known = screen === "filled" || screen === "saving" || screen === "offline-form";
  return (
    <div className={styles.form}>
      {screen === "offline-form" && (
        <Notice icon={<CloudOff size={14} aria-hidden="true" />}>You’re offline</Notice>
      )}
      <Field label="Link" value={link.domain || link.title} typed />
      <Field label="Title" value={known ? link.title : undefined} />
      {screen !== "offline-form" && (
        <Field label="Tags" value={known ? link.tags.join(", ") || "none yet" : undefined} />
      )}
      <span className={`${styles.fakeButton} ${screen === "saving" || known ? styles.fakeButtonOn : ""}`}>
        {screen === "saving" ? "Saving…" : screen === "reading" ? "Reading the page…" : "Save resource"}
      </span>
    </div>
  );
}

function Library({ screen, link }: { screen: ScreenId; link: ReplayLink }) {
  const showLink = screen === "saved" || screen === "waiting";
  return (
    <div className={styles.library}>
      {screen === "saved" && (
        <Notice tone="good" icon={<Check size={14} aria-hidden="true" />}>
          Saved to your vault
        </Notice>
      )}
      <ul>
        <AnimatePresence initial={false}>
          {showLink && (
            <Row
              key="link"
              kind={link.kind}
              title={link.title}
              meta={link.tags.join(", ") || link.domain}
              fresh
              waiting={screen === "waiting"}
            />
          )}
          <Row key="hooks" kind="video" title="React hooks explained" meta="react, video" />
          <Row key="postgres" kind="database" title="How indexes work" meta="database" />
          {!showLink && screen !== "copy" && (
            <Row key="type" kind="article" title="A short guide to type" meta="design" />
          )}
        </AnimatePresence>
      </ul>
    </div>
  );
}

function SearchResults({ screen, link }: { screen: ScreenId; link: ReplayLink }) {
  return (
    <div className={styles.library}>
      <p className={styles.searchBox}>
        <Search size={14} aria-hidden="true" />
        <motion.b
          initial={{ clipPath: "inset(0 100% 0 0)" }}
          animate={{ clipPath: "inset(0 0% 0 0)" }}
          transition={{ duration: 0.6, ease: "linear" }}
        >
          react
        </motion.b>
        <small>{screen === "found" ? "2 matches" : "Searching…"}</small>
      </p>
      <ul>
        {screen === "found" ? (
          <>
            <Row kind="video" title="React hooks explained" meta="react, video" fresh />
            <Row kind={link.kind} title={link.title} meta={link.tags.join(", ") || link.domain} fresh />
          </>
        ) : (
          <Placeholders count={2} />
        )}
      </ul>
    </div>
  );
}

function Placeholders({ count }: { count: number }) {
  return Array.from({ length: count }, (_, index) => (
    <li key={index} className={styles.row}>
      <i className={`${styles.skeleton} ${styles.skeletonIcon}`} />
      <span className={styles.rowText}>
        <i className={styles.skeleton} />
        <i className={`${styles.skeleton} ${styles.skeletonShort}`} />
      </span>
    </li>
  ));
}

function sceneOf(screen: ScreenId): "form" | "library" | "search" | "blank" | "loading" {
  if (["paste", "reading", "filled", "saving", "offline-form"].includes(screen)) return "form";
  if (screen === "searching" || screen === "found") return "search";
  if (screen === "blank") return "blank";
  if (screen === "shell" || screen === "loading") return "loading";
  return "library";
}

/** A small working copy of DevVault that reacts to every step. */
export function AppScreen({ screen, link }: { screen: ScreenId; link: ReplayLink }) {
  const scene = sceneOf(screen);
  return (
    <>
      <div className={styles.screenBar}>
        <VaultEmblem size={20} />
        <b>{scene === "form" ? "Save a discovery" : scene === "blank" ? "Opening…" : "Your library"}</b>
      </div>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={scene}
          className={styles.screenBody}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
        >
          {scene === "form" && <CaptureForm screen={screen} link={link} />}
          {scene === "library" && <Library screen={screen} link={link} />}
          {scene === "search" && <SearchResults screen={screen} link={link} />}
          {scene === "loading" && (
            <ul className={styles.library}>
              <Placeholders count={3} />
            </ul>
          )}
          {scene === "blank" && (
            <span className={styles.blank}>
              <Play size={22} aria-hidden="true" />
            </span>
          )}
        </motion.div>
      </AnimatePresence>
    </>
  );
}
