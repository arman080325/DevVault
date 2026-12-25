"use client";

import React from "react";
import Link from "next/link";
import { ArrowRight, PlayCircle } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import styles from "./library-how-it-works-cta.module.css";

export function LibraryHowItWorksCta() {
  const systemReducedMotion = useReducedMotion() ?? false;
  const [mounted, setMounted] = React.useState(false);

  React.useEffect(() => {
    setMounted(true);
  }, []);

  const reducedMotion = mounted ? systemReducedMotion : false;

  return (
    <motion.div
      initial={reducedMotion ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={
        reducedMotion
          ? { duration: 0 }
          : { duration: 0.28, ease: [0.22, 1, 0.36, 1] }
      }
    >
      <Link href="/how-it-works" className={styles.cta}>
        <span className={styles.playIcon} aria-hidden="true">
          <PlayCircle size={16} strokeWidth={1.9} />
        </span>
        <span>How it works</span>
        <span className={styles.arrowIcon} aria-hidden="true">
          <ArrowRight size={14} strokeWidth={2} />
        </span>
      </Link>
    </motion.div>
  );
}
