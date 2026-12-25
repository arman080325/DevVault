import * as React from "react";
import { AnimatePresence, motion, useInView } from "motion/react";
import { Pause, Play, RotateCcw } from "lucide-react";
import type { ReplayLink } from "@/lib/how-it-works/replay-link";
import { ArchitectureMap } from "./architecture-map";
import { STORIES, type Story } from "./story-data";
import { TechLogo } from "./tech-logo";
import { useStoryPlayer } from "./use-story-player";
import styles from "./how-it-works.module.css";

interface StoryStageProps {
  /** The page heading, which shares a row with the journeys on wide screens. */
  intro: React.ReactNode;
  link: ReplayLink;
  /** Read once. Change this component's `key` to start again with another story. */
  firstStory: Story["id"];
  reducedMotion: boolean;
}

function usePageVisible() {
  return React.useSyncExternalStore(
    (notify) => {
      document.addEventListener("visibilitychange", notify);
      return () => document.removeEventListener("visibilitychange", notify);
    },
    () => !document.hidden,
    () => true,
  );
}

export function StoryStage({ intro, link, firstStory, reducedMotion }: StoryStageProps) {
  const picture = React.useRef<HTMLDivElement>(null);
  const tabs = React.useRef<HTMLDivElement>(null);
  const inView = useInView(picture, { amount: 0.6 });
  const pageVisible = usePageVisible();
  const stories = React.useMemo(() => {
    const index = STORIES.findIndex((story) => story.id === firstStory);
    return index > 0 ? [STORIES[index], ...STORIES.filter((_, other) => other !== index)] : STORIES;
  }, [firstStory]);
  const player = useStoryPlayer(stories, inView && pageVisible, reducedMotion);
  const { position, stepProgress, paused } = player;
  const story = stories[position.story];
  const step = story.steps[position.step];

  // Keep the chosen story's tab in sight on narrow screens, without moving the page.
  React.useEffect(() => {
    const list = tabs.current;
    const tab = list?.children[position.story] as HTMLElement | undefined;
    if (!list || !tab) return;
    list.scrollTo({
      left: tab.offsetLeft - list.offsetLeft - (list.clientWidth - tab.offsetWidth) / 2,
      behavior: reducedMotion ? "auto" : "smooth",
    });
  }, [position.story, reducedMotion]);

  const control = reducedMotion
    ? { label: "Next step", icon: <Play size={16} /> }
    : position.finished
      ? { label: "Watch again", icon: <RotateCcw size={16} /> }
      : paused
        ? { label: "Continue", icon: <Play size={16} /> }
        : { label: "Pause", icon: <Pause size={16} /> };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowRight") player.goToStep(position.step + 1);
    else if (event.key === "ArrowLeft") player.goToStep(position.step - 1);
    else return;
    event.preventDefault();
  };

  return (
    <div className={styles.stage}>
      <div className={styles.top}>
        {intro}
        <div className={styles.stories} role="group" aria-label="Choose a journey" ref={tabs}>
          {stories.map((item, index) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={index === position.story}
              onClick={() => player.chooseStory(index)}
            >
              {index === position.story && (
                <motion.span
                  layoutId="chosen-story"
                  className={styles.chosen}
                  transition={{ type: "spring", stiffness: 420, damping: 36 }}
                />
              )}
              <span>{item.name}</span>
            </button>
          ))}
        </div>
      </div>

      <div className={styles.frame} onKeyDown={onKeyDown}>
        {/* Clicking the picture is a shortcut. The labelled button below does the same. */}
        <div className={styles.picture} ref={picture} onClick={player.toggle}>
          <ArchitectureMap story={story} player={player} link={link} reducedMotion={reducedMotion} />
        </div>

        <div className={styles.caption}>
          <div className={styles.progress}>
            {story.steps.map((item, index) => (
              <button
                key={item.title}
                type="button"
                onClick={() => player.goToStep(index)}
                aria-label={`Step ${index + 1} of ${story.steps.length}: ${item.title}`}
                aria-current={position.started && index === position.step ? "step" : undefined}
              >
                <i>
                  {position.started && index < position.step && <b />}
                  {position.started && index === position.step && (
                    <motion.b style={{ scaleX: stepProgress }} />
                  )}
                </i>
              </button>
            ))}
          </div>

          <div className={styles.words} aria-live={paused || reducedMotion ? "polite" : "off"}>
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={`${story.id}-${position.step}`}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.18 }}
              >
                <h2>
                  {position.step + 1}. {step.title}
                </h2>
                <p>{step.text}</p>
              </motion.div>
            </AnimatePresence>
          </div>

          <p className={styles.tech}>
            <span className={styles.partIcon}>
              <TechLogo name={step.tech.logo} />
            </span>
            <span>
              <b>{step.tech.name}</b>
              <small>{step.tech.role}</small>
            </span>
          </p>

          <button
            type="button"
            className={styles.control}
            onClick={player.toggle}
            aria-label={control.label}
            title={control.label}
          >
            {control.icon}
          </button>
        </div>
      </div>
    </div>
  );
}
