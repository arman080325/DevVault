import * as React from "react";
import { useAnimationFrame, useMotionValue, type MotionValue } from "motion/react";
import type { Story } from "./story-data";

const LEAD = 350;
const TRAVEL = 1150;
const GAP = 140;
const STORY_HOLD = 2600;

export interface PlayerPosition {
  story: number;
  step: number;
  hop: number;
  /** The last packet of this step has landed. */
  arrived: boolean;
  /** False until the first step begins. */
  started: boolean;
  /** The last story has ended. */
  finished: boolean;
}

export interface StoryPlayer {
  position: PlayerPosition;
  /** 0 to 1 along the current connection. */
  travel: MotionValue<number>;
  /** 0 to 1 through the current step. */
  stepProgress: MotionValue<number>;
  playing: boolean;
  paused: boolean;
  toggle: () => void;
  chooseStory: (story: number) => void;
  goToStep: (step: number) => void;
}

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

function timing(story: Story, step: number) {
  const { hops, text } = story.steps[step];
  const moving = LEAD + hops.length * (TRAVEL + GAP) - GAP;
  const reading = Math.max(1700, 800 + text.split(" ").length * 185);
  return { moving, total: moving + reading };
}

/**
 * Runs the stories from a single clock. Everything on screen is derived from
 * "which step" and "how many milliseconds into it", so pausing, resuming and
 * jumping never leave the scene half finished.
 */
export function useStoryPlayer(stories: Story[], visible: boolean, reducedMotion: boolean): StoryPlayer {
  const [position, setPosition] = React.useState<PlayerPosition>({
    story: 0,
    step: 0,
    hop: 0,
    arrived: false,
    started: false,
    finished: false,
  });
  const [paused, setPaused] = React.useState(false);
  const current = React.useRef(position);
  const clock = React.useRef(0);
  const travel = useMotionValue(0);
  const stepProgress = useMotionValue(0);

  const playing = visible && !paused && !reducedMotion && !position.finished;

  const move = React.useCallback((next: PlayerPosition) => {
    const now = current.current;
    const same = (Object.keys(next) as (keyof PlayerPosition)[]).every((key) => now[key] === next[key]);
    if (same) return;
    current.current = next;
    setPosition(next);
  }, []);

  const start = React.useCallback(
    (story: number, step: number) => {
      clock.current = 0;
      travel.set(0);
      stepProgress.set(0);
      move({ story, step, hop: 0, arrived: false, started: true, finished: false });
    },
    [move, stepProgress, travel],
  );

  /** Shows a step in its finished state, without motion. */
  const land = React.useCallback(
    (story: number, step: number) => {
      clock.current = timing(stories[story], step).moving;
      travel.set(1);
      stepProgress.set(1);
      move({
        story,
        step,
        hop: stories[story].steps[step].hops.length - 1,
        arrived: true,
        started: true,
        finished: false,
      });
    },
    [move, stepProgress, stories, travel],
  );

  useAnimationFrame((_, delta) => {
    if (!playing) return;
    const now = current.current;
    if (!now.started) {
      start(now.story, 0);
      return;
    }
    clock.current += Math.min(delta, 64);
    const time = clock.current;
    const { hops } = stories[now.story].steps[now.step];
    const { moving, total } = timing(stories[now.story], now.step);
    const lastStep = now.step === stories[now.story].steps.length - 1;
    stepProgress.set(Math.min(1, time / total));

    if (time >= total) {
      if (!lastStep) start(now.story, now.step + 1);
      else if (time >= total + STORY_HOLD) {
        if (now.story < stories.length - 1) start(now.story + 1, 0);
        else move({ ...now, finished: true });
      }
      return;
    }

    const elapsed = Math.max(0, time - LEAD);
    const hop = Math.min(hops.length - 1, Math.floor(elapsed / (TRAVEL + GAP)));
    travel.set(ease(Math.min(1, (elapsed - hop * (TRAVEL + GAP)) / TRAVEL)));
    move({ ...now, hop, arrived: time >= moving });
  });

  const chooseStory = React.useCallback(
    (story: number) => {
      setPaused(false);
      if (reducedMotion) land(story, 0);
      else start(story, 0);
    },
    [land, reducedMotion, start],
  );

  const goToStep = React.useCallback(
    (step: number) => {
      const { story } = current.current;
      setPaused(true);
      land(story, Math.max(0, Math.min(stories[story].steps.length - 1, step)));
    },
    [land, stories],
  );

  const toggle = React.useCallback(() => {
    const now = current.current;
    if (reducedMotion) {
      const steps = stories[now.story].steps.length;
      if (!now.started) land(now.story, 0);
      else if (now.step < steps - 1) land(now.story, now.step + 1);
      else land((now.story + 1) % stories.length, 0);
      return;
    }
    if (now.finished) {
      setPaused(false);
      start(0, 0);
      return;
    }
    setPaused((value) => !value);
  }, [land, reducedMotion, start, stories]);

  return { position, travel, stepProgress, playing, paused, toggle, chooseStory, goToStep };
}
