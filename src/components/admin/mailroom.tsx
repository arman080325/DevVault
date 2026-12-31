"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Ban, Check, Mail } from "lucide-react";
import { useAdminMotion } from "@/components/admin/admin-motion-context";
import type { EmailReport } from "@/lib/admin/emails";

type Kind = EmailReport["kinds"][number];

const LETTER_EVERY_MS = 950;
const LETTER_SVG =
  '<svg viewBox="0 0 26 18" width="26" height="18" aria-hidden="true"><rect x="1" y="1" width="24" height="16" rx="2"/><path d="M2 3l11 8 11-8"/></svg>';

function layout(width: number, rows: number) {
  const thin = width < 700;
  const step = thin ? 48 : 54;
  const height = thin ? rows * step + 150 : rows * step + 20;
  const boxWidth = thin ? Math.min(210, width * 0.58) : 244;
  const rowY = (i: number) => (thin ? 26 : 37) + i * step;
  const mx = thin ? width - 60 : width * 0.55;
  const my = thin ? 122 : height / 2;
  const trays = thin
    ? [{ x: width * 0.26, y: height - 44 }, { x: width * 0.75, y: height - 44 }]
    : [{ x: width - 98, y: height * 0.3 }, { x: width - 98, y: height * 0.72 }];
  const pathIn = (i: number) =>
    `M${boxWidth},${rowY(i)}C${(boxWidth + mx) / 2},${rowY(i)} ${(boxWidth + mx) / 2},${my} ${mx - 46},${my}`;
  const pathOut = (k: 0 | 1) => {
    const tray = trays[k];
    if (thin) return `M${mx},${my + 46}C${mx},${my + 130} ${tray.x},${tray.y - 110} ${tray.x},${tray.y - 38}`;
    const mid = (mx + width - 150) / 2;
    return `M${mx + 46},${my}C${mid},${my} ${mid},${tray.y} ${width - 196},${tray.y}`;
  };
  return { thin, height, boxWidth, rowY, mx, my, trays, pathIn, pathOut };
}

/** Picks a kind of email as often as it was really sent. */
function pickKind(kinds: Kind[]): number {
  const total = kinds.reduce((sum, k) => sum + k.sent, 0);
  let left = Math.random() * total;
  return kinds.findIndex((k) => (left -= k.sent) < 0);
}

/** Letters leave each kind of email as often as it was sent, and come back as often as it did. */
export function Mailroom({
  kinds,
  selected,
  onSelect,
}: {
  kinds: Kind[];
  selected: string;
  onSelect: (id: string) => void;
}) {
  const { shouldPause } = useAdminMotion();
  const roomRef = useRef<HTMLDivElement>(null);
  const stampRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = roomRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const sent = kinds.reduce((sum, k) => sum + k.sent, 0);
  const delivered = kinds.reduce((sum, k) => sum + k.delivered, 0);
  const returned = kinds.reduce((sum, k) => sum + k.returned, 0);
  const room = layout(width, kinds.length);

  const sendLetter = useCallback(
    (index: number) => {
      const el = roomRef.current;
      const kind = kinds[index];
      if (!el || !kind || kind.sent === 0 || width === 0) return;
      const { pathIn, pathOut } = layout(width, kinds.length);
      const back = Math.random() < kind.returned / kind.sent;
      const letter = document.createElement("i");
      letter.className = "v2-letter";
      letter.innerHTML = LETTER_SVG;
      el.append(letter);
      const travel = (path: string, duration: number) => {
        letter.style.offsetPath = `path("${path}")`;
        return letter.animate([{ offsetDistance: "0%" }, { offsetDistance: "100%" }], {
          duration,
          easing: "ease-in-out",
          fill: "forwards",
        }).finished;
      };
      travel(pathIn(index), 1100)
        .then(() => {
          stampRef.current?.animate(
            [{ transform: "none" }, { transform: "scale(.93)" }, { transform: "none" }],
            180
          );
          letter.classList.add(back ? "back" : "sent");
          return travel(pathOut(back ? 1 : 0), 900);
        })
        .catch(() => undefined)
        .finally(() => letter.remove());
    },
    [kinds, width]
  );

  useEffect(() => {
    const el = roomRef.current;
    if (!el || shouldPause || sent === 0 || width === 0) return;
    let onScreen = false;
    const observer = new IntersectionObserver((entries) => {
      onScreen = entries[entries.length - 1]?.isIntersecting ?? false;
    });
    observer.observe(el);
    const timer = setInterval(() => {
      if (onScreen && !document.hidden) sendLetter(pickKind(kinds));
    }, LETTER_EVERY_MS);
    return () => {
      observer.disconnect();
      clearInterval(timer);
      el.querySelectorAll(".v2-letter").forEach((letter) => letter.remove());
    };
  }, [kinds, sendLetter, sent, shouldPause, width]);

  const trayOffset = room.thin ? 65 : 98;

  return (
    <div ref={roomRef} className="v2-mailroom" style={{ height: room.height }}>
      {width > 0 && (
        <>
          <svg width={width} height={room.height} aria-hidden="true">
            {kinds.map((k, i) => <path key={k.id} d={room.pathIn(i)} />)}
            <path d={room.pathOut(0)} />
            <path d={room.pathOut(1)} />
          </svg>
          {kinds.map((k, i) => (
            <button
              key={k.id}
              type="button"
              className="v2-mb"
              aria-pressed={k.id === selected}
              aria-label={`${k.name}: ${k.sent} sent`}
              onClick={() => {
                onSelect(k.id);
                if (!shouldPause) sendLetter(i);
              }}
              style={{ top: room.rowY(i) - 22, width: room.boxWidth }}
            >
              <Mail className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{k.name}</span>
              <b>{k.sent}</b>
            </button>
          ))}
          <div ref={stampRef} className="v2-stamp" style={{ left: room.mx - 46, top: room.my - 46 }}>
            <Mail className="h-6 w-6" aria-hidden="true" />
            <b>Resend</b>
          </div>
          {[
            { label: "delivered", count: delivered, Icon: Check, bad: false },
            { label: "came back", count: returned, Icon: Ban, bad: true },
          ].map(({ label, count, Icon, bad }, i) => (
            <div
              key={label}
              className={`v2-tray${bad ? " bad" : ""}`}
              style={{ left: room.trays[i].x - trayOffset, top: room.trays[i].y - 34 }}
            >
              <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
              <span><strong>{count}</strong>{label}</span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
