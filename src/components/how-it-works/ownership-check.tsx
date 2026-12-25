import * as React from "react";
import { motion, useInView } from "motion/react";
import { Check, LockKeyhole, UserRound, X } from "lucide-react";
import { TechLogo } from "./tech-logo";
import styles from "./how-it-works.module.css";

const SMOOTH = [0.65, 0, 0.35, 1] as const;

/** Two requests reach the same lock. Only the owner's goes through. */
export function OwnershipCheck({ reducedMotion }: { reducedMotion: boolean }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const seen = useInView(ref, { once: true, amount: 0.6 });
  const play = seen && !reducedMotion;

  const lane = (owner: boolean) => {
    const delay = owner ? 0.2 : 2.4;
    const target = owner ? "100%" : "50%";
    return (
      <div className={styles.lane}>
        <span className={styles.person} data-owner={owner}>
          <UserRound size={18} aria-hidden="true" />
          {owner ? "You" : "Someone else"}
        </span>
        <span className={styles.track} aria-hidden="true">
          <motion.i
            className={owner ? styles.trackGood : styles.trackBad}
            initial={false}
            animate={{ scaleX: seen ? (owner ? 1 : 0.48) : 0 }}
            transition={play ? { duration: owner ? 1.7 : 1, delay, ease: SMOOTH } : { duration: 0 }}
          />
          <motion.b
            className={owner ? styles.askGood : styles.askBad}
            initial={false}
            animate={
              seen
                ? { left: target, opacity: 1, x: owner || !play ? 0 : [0, 0, -7, 5, -3, 0] }
                : { left: "0%", opacity: 0 }
            }
            transition={
              play
                ? {
                    left: { duration: owner ? 1.7 : 1, delay, ease: SMOOTH },
                    opacity: { duration: 0.2, delay },
                    x: { duration: 1.4, delay, times: [0, 0.7, 0.78, 0.86, 0.93, 1] },
                  }
                : { duration: 0 }
            }
          >
            {owner ? <Check size={13} strokeWidth={2.6} /> : <X size={13} strokeWidth={2.6} />}
          </motion.b>
        </span>
      </div>
    );
  };

  return (
    <div className={styles.ownership} ref={ref}>
      <div className={styles.lanes}>
        {lane(true)}
        {lane(false)}
        <span className={styles.lock} aria-hidden="true">
          <LockKeyhole size={20} />
          <small>Is it yours?</small>
        </span>
      </div>
      <span className={styles.vaultEnd}>
        <TechLogo name="postgresql" size={26} />
        Your links
      </span>
    </div>
  );
}
