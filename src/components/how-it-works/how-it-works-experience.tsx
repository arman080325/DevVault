"use client";

import * as React from "react";
import Link from "next/link";
import { motion, MotionConfig, useReducedMotion } from "motion/react";
import { ArrowLeft, Moon, Sun } from "lucide-react";
import { Brand } from "@/components/layout/brand";
import {
  EXAMPLE_LINK,
  readReplayLink,
  stopReplayHints,
  type ReplayLink,
} from "@/lib/how-it-works/replay-link";
import { executeThemeTransition } from "@/lib/theme-transition";
import { OwnershipCheck } from "./ownership-check";
import { STORIES, type Story } from "./story-data";
import { StoryStage } from "./story-stage";
import { TechLogo, type TechName } from "./tech-logo";
import styles from "./how-it-works.module.css";

const BUILT_WITH: { logo: TechName; name: string; role: string }[] = [
  { logo: "nextjs", name: "Next.js", role: "Serves the app and reads the pages you save." },
  { logo: "react", name: "React", role: "Draws every screen and keeps it up to date." },
  { logo: "typescript", name: "TypeScript", role: "Catches mistakes in the code before they reach you." },
  { logo: "tailwind", name: "Tailwind CSS", role: "Helps shape the look, in light and in dark." },
  { logo: "supabase", name: "Supabase", role: "Handles sign-in and hosts your vault." },
  { logo: "postgresql", name: "PostgreSQL", role: "Stores your links and searches them." },
];

const PROTECTION = [
  {
    title: "Every link has an owner",
    text: "The database compares the owner of each link with the person asking. If they don’t match, nothing is returned.",
  },
  {
    title: "DevVault never stores your password",
    text: "Supabase handles sign-in, so your password isn’t kept in DevVault’s own tables.",
  },
  {
    title: "Saved links are opened with care",
    text: "The server refuses addresses inside private networks and stops reading pages that are too large.",
  },
];

interface Entry {
  link: ReplayLink;
  personal: boolean;
  story: Story["id"];
}

/** Theme follows the same class and storage key as the dashboard. */
function useTheme() {
  const [theme, setTheme] = React.useState<"light" | "dark">("light");
  React.useEffect(() => {
    setTheme(document.documentElement.classList.contains("dark") ? "dark" : "light");
  }, []);
  const toggle = (event: React.MouseEvent<HTMLElement>) => {
    const next = theme === "dark" ? "light" : "dark";
    void executeThemeTransition({
      nextTheme: next,
      event,
      applyTheme: () => {
        document.documentElement.classList.toggle("dark", next === "dark");
        document.documentElement.classList.toggle("light", next === "light");
        setTheme(next);
        try {
          localStorage.setItem("devvault-theme", next);
        } catch {
          // The theme still changes for this visit.
        }
      },
    });
  };
  return { theme, toggle };
}

export function HowItWorksExperience() {
  const systemReducedMotion = useReducedMotion() ?? false;
  const [mounted, setMounted] = React.useState(false);
  const { theme, toggle } = useTheme();
  const [entry, setEntry] = React.useState<Entry>({ link: EXAMPLE_LINK, personal: false, story: "save" });

  // Read after mounting, so the server and the first client render always match.
  React.useEffect(() => {
    setMounted(true);
    const saved = readReplayLink();
    const asked = new URLSearchParams(window.location.search).get("story");
    const story = STORIES.find((item) => item.id === asked)?.id ?? "save";
    if (saved || story !== "save") setEntry({ link: saved ?? EXAMPLE_LINK, personal: Boolean(saved), story });
    stopReplayHints();
  }, []);

  const reducedMotion = mounted ? systemReducedMotion : false;

  return (
    <MotionConfig reducedMotion="user">
      <div className={styles.page}>
        <header className={styles.header}>
          <Link href="/" className={styles.home} aria-label="DevVault home">
            <Brand size={26} />
          </Link>
          <div>
            <Link href="/" className={styles.back}>
              <ArrowLeft size={16} aria-hidden="true" /> Back to your vault
            </Link>
            <button
              type="button"
              className={styles.theme}
              onClick={toggle}
              aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            >
              {theme === "dark" ? (
                <Sun size={18} aria-hidden="true" />
              ) : (
                <Moon size={18} aria-hidden="true" />
              )}
            </button>
          </div>
        </header>

        <main>
          <StoryStage
            key={`${entry.story}-${entry.link.title}`}
            link={entry.link}
            firstStory={entry.story}
            reducedMotion={reducedMotion}
            intro={
              <motion.div
                className={styles.intro}
                initial={{ opacity: 0, y: 16 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] }}
              >
                <h1>Follow a link into your vault</h1>
                <p>
                  {entry.personal ? (
                    <>
                      This replays the journey using <b>{entry.link.title}</b>, the link you just saved.
                    </>
                  ) : (
                    "Watch what happens between pasting a link and finding it again later."
                  )}
                </p>
              </motion.div>
            }
          />

          <details className={styles.transcript}>
            <summary>Read the steps instead</summary>
            <div>
              {STORIES.map((story) => (
                <section key={story.id}>
                  <h3>{story.name}</h3>
                  <ol>
                    {story.steps.map((step) => (
                      <li key={step.title}>
                        <b>{step.title}.</b> {step.text}
                      </li>
                    ))}
                  </ol>
                </section>
              ))}
            </div>
          </details>

          <section className={styles.section}>
            <h2>Only you can open your vault</h2>
            <p className={styles.lede}>Two people ask for the same links. One lock decides who gets them.</p>
            <OwnershipCheck reducedMotion={reducedMotion} />
            <dl className={styles.protection}>
              {PROTECTION.map((item) => (
                <div key={item.title}>
                  <dt>{item.title}</dt>
                  <dd>{item.text}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section className={styles.section}>
            <h2>What DevVault is built with</h2>
            <ul className={styles.built}>
              {BUILT_WITH.map((item, index) => (
                <motion.li
                  key={item.name}
                  initial={{ opacity: 0, y: 14 }}
                  whileInView={{ opacity: 1, y: 0 }}
                  viewport={{ once: true, amount: 0.4 }}
                  transition={{ duration: 0.45, delay: index * 0.06, ease: [0.16, 1, 0.3, 1] }}
                >
                  <TechLogo name={item.logo} size={30} />
                  <span>
                    <b>{item.name}</b>
                    <small>{item.role}</small>
                  </span>
                </motion.li>
              ))}
            </ul>
          </section>

          <section className={styles.closing}>
            <h2>Now try it with a link of your own</h2>
            <Link href="/?modal=capture">Save a link</Link>
          </section>
        </main>

        <footer className={styles.footer}>Product names and logos belong to their owners.</footer>
      </div>
    </MotionConfig>
  );
}
