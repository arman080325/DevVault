"use client";

import React, { useEffect, useRef } from "react";
import { Icon, type IconName } from "@/components/shared/icon";
import { type NavPage } from "./sidebar";

interface MobileNavProps {
  page: NavPage;
  onPage: (page: NavPage) => void;
  onCapture: () => void;
}

/** The middle slot is the + button, so Explore and Collections are slots 3 and 4. */
const ITEMS: { id: NavPage; label: string; icon: IconName; slot: number }[] = [
  { id: "home", label: "Home", icon: "home", slot: 0 },
  { id: "library", label: "Library", icon: "library", slot: 1 },
  { id: "explore", label: "Explore", icon: "explore", slot: 3 },
  { id: "collections", label: "Collections", icon: "collection", slot: 4 },
];

export function MobileNav({ page, onPage, onCapture }: MobileNavProps) {
  const active = ITEMS.find((item) => item.id === page);
  // On pages without a place in the bar the selection fades out where it was
  const lastSlot = useRef(0);
  const slot = active?.slot ?? lastSlot.current;

  useEffect(() => {
    lastSlot.current = slot;
  }, [slot]);

  const renderItem = (item: (typeof ITEMS)[number]) => (
    <button
      key={item.id}
      type="button"
      className={`mobile-nav-item ${item.id === page ? "active" : ""}`}
      onClick={() => onPage(item.id)}
      aria-current={item.id === page ? "page" : undefined}
    >
      <Icon name={item.icon} />
      <span>{item.label}</span>
    </button>
  );

  return (
    <nav className="mobile-nav select-none" aria-label="Mobile Navigation">
      <span
        className="mobile-nav-selection"
        data-shown={Boolean(active)}
        style={{ "--slot": slot } as React.CSSProperties}
        aria-hidden="true"
      >
        <i key={slot} />
      </span>
      {ITEMS.slice(0, 2).map(renderItem)}
      <button type="button" className="mobile-capture" onClick={onCapture} aria-label="Save a link">
        <Icon name="plus" />
      </button>
      {ITEMS.slice(2).map(renderItem)}
    </nav>
  );
}
