"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight, Check, X } from "lucide-react";
import styles from "./how-it-works.module.css";

const VISIBLE_MS = 7000;

/**
 * Shown after a link reaches the cloud vault, for the first few saves only.
 * It waits while the pointer or keyboard focus is on it.
 */
export function SavedLinkHint({ onClose }: { onClose: () => void }) {
  const [held, setHeld] = React.useState(false);
  const close = React.useRef(onClose);
  React.useEffect(() => {
    close.current = onClose;
  }, [onClose]);

  React.useEffect(() => {
    if (held) return;
    const timer = window.setTimeout(() => close.current(), VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [held]);

  return (
    <div
      className={`save-toast ${styles.hint}`}
      role="status"
      aria-live="polite"
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <span>
        <Check size={18} aria-hidden="true" />
      </span>
      <div>
        <b>Saved to your vault</b>
        <Link href="/how-it-works?story=save" className={styles.hintLink}>
          See how it got there <ArrowRight size={14} aria-hidden="true" />
        </Link>
      </div>
      <button type="button" onClick={onClose} aria-label="Dismiss">
        <X size={15} aria-hidden="true" />
      </button>
    </div>
  );
}
