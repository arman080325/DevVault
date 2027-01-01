"use client";

import { useEffect, useState } from "react";
import { Pinyon_Script } from "next/font/google";
import styles from "./home-signature.module.css";

// Served from DevVault itself, so it also works offline and under the security rules
const script = Pinyon_Script({ weight: "400", subsets: ["latin"], preload: false });

const DRAWN_KEY = "devvault-signature-drawn";

/** The font only has Latin letters. A name it can't write gets no signature. */
export function canSign(name: string | null | undefined): name is string {
  return !!name && /^[A-Za-zÀ-ÖØ-öø-ž'’.]{2,20}$/.test(name);
}

interface HomeSignatureProps {
  firstName: string | null;
  /** When the person signed in. It draws itself once for every sign-in, then stays still. */
  signedInAt: string;
}

/** The person's first name, pressed into the Home page. The greeting already says it to screen readers. */
export function HomeSignature({ firstName, signedInAt }: HomeSignatureProps) {
  const [state, setState] = useState<"waiting" | "drawing" | "still">("waiting");
  const name = canSign(firstName) ? firstName : null;

  useEffect(() => {
    if (!name) return;
    let current = true;
    // Nothing shows until the font is there, so a plain name never flashes
    document.fonts
      .load(`40px ${script.style.fontFamily}`, name)
      .then((fonts) => {
        if (!current || fonts.length === 0) return;
        let drawn = false;
        try {
          drawn = localStorage.getItem(DRAWN_KEY) === signedInAt;
          localStorage.setItem(DRAWN_KEY, signedInAt);
        } catch {}
        setState(drawn ? "still" : "drawing");
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [name, signedInAt]);

  if (!name) return null;

  return (
    <span
      className={`${styles.signature} ${script.className}`}
      data-state={state}
      // Long names get smaller instead of running into the greeting
      style={{ "--fit": Math.min(1, 8 / name.length) } as React.CSSProperties}
      aria-hidden="true"
    >
      {name}
    </span>
  );
}
