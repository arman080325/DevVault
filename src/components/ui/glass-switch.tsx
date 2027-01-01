"use client";

import React, { useEffect, useId, useRef, useState } from "react";
import styles from "./glass-switch.module.css";

interface GlassSwitchProps {
  checked: boolean;
  /** Called once for every flip, whether it was tapped, slid or pressed with the keyboard */
  onToggle: (event: React.MouseEvent<HTMLButtonElement>) => void;
  label: string;
  disabled?: boolean;
}

const WIDTH = 34;
const HEIGHT = 26;
/** How far the thumb moves, in px: the track without its padding and the thumb. */
const TRAVEL = 20;
/** Shorter moves than this count as a tap. */
const SLIDE = 6;

/** Which way each point of the lens bends the light: red is sideways, green is up and down. */
const LENS = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}"><defs>` +
    `<linearGradient id="x"><stop stop-color="#f00"/><stop offset="1" stop-color="#000"/></linearGradient>` +
    `<linearGradient id="y" x2="0" y2="1"><stop stop-color="#0f0"/><stop offset="1" stop-color="#000"/></linearGradient>` +
    `<filter id="b"><feGaussianBlur stdDeviation="2.5"/></filter></defs>` +
    `<rect width="100%" height="100%" fill="url(#x)"/>` +
    `<rect width="100%" height="100%" fill="url(#y)" style="mix-blend-mode:screen"/>` +
    `<rect x="6" y="6" width="${WIDTH - 12}" height="${HEIGHT - 12}" rx="7" fill="#808000" filter="url(#b)"/></svg>`
)}`;

/** Only Chromium can bend what is behind an element; other browsers show clear glass without it. */
const bendsLight = () =>
  Boolean(
    (navigator as Navigator & { userAgentData?: { brands?: { brand: string }[] } }).userAgentData?.brands?.some(
      ({ brand }) => brand === "Chromium"
    )
  );

/** An on/off switch whose thumb turns into a glass lens while it is held. It can be tapped or slid. */
export function GlassSwitch({ checked, onToggle, label, disabled }: GlassSwitchProps) {
  const filterId = `lens${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const [pressed, setPressed] = useState(false);
  const [offset, setOffset] = useState(0);
  const [refracts, setRefracts] = useState(false);
  const startX = useRef(0);
  const slid = useRef(false);

  useEffect(() => setRefracts(bendsLight()), []);

  const rest = checked ? TRAVEL : 0;

  const release = () => {
    setPressed(false);
    setOffset(0);
  };

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      data-pressed={pressed || undefined}
      className={`toggle ${styles.track}`}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        startX.current = event.clientX;
        slid.current = false;
        setPressed(true);
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!pressed) return;
        const moved = event.clientX - startX.current;
        if (Math.abs(moved) > SLIDE) slid.current = true;
        // Past either end the thumb only gives a little, like rubber
        const at = rest + moved;
        const past = at < 0 ? at : Math.max(0, at - TRAVEL);
        const give = Math.max(-4, Math.min(4, past * 0.12));
        setOffset(Math.min(TRAVEL, Math.max(0, at)) + give - rest);
      }}
      onPointerUp={(event) => {
        if (!pressed) return;
        const on = rest + event.clientX - startX.current > TRAVEL / 2;
        release();
        if (slid.current && on !== checked) onToggle(event);
      }}
      onPointerCancel={release}
      onClick={(event) => {
        // The slide has already decided; a key press has no detail and always counts
        if (slid.current && event.detail > 0) {
          slid.current = false;
          return;
        }
        onToggle(event);
      }}
    >
      <span
        className={styles.thumb}
        style={{ "--x": `${rest + offset}px` } as React.CSSProperties}
        aria-hidden="true"
      >
        <span
          className={styles.lens}
          style={refracts ? { backdropFilter: `url(#${filterId})` } : undefined}
        />
        <span className={styles.cover} />
      </span>
      {refracts && (
        <svg className={styles.filter} width="0" height="0" aria-hidden="true">
          <filter
            id={filterId}
            x="0"
            y="0"
            width={WIDTH}
            height={HEIGHT}
            filterUnits="userSpaceOnUse"
            colorInterpolationFilters="sRGB"
          >
            <feImage href={LENS} x="0" y="0" width={WIDTH} height={HEIGHT} preserveAspectRatio="none" result="lens" />
            <feDisplacementMap in="SourceGraphic" in2="lens" scale="18" xChannelSelector="R" yChannelSelector="G" />
          </filter>
        </svg>
      )}
    </button>
  );
}
