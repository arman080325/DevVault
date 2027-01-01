"use client";

import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import styles from "./glass-select.module.css";

/** Options from plain values. Without `label` each one is shown as it is. */
export const toOptions = <const Value extends string>(
  values: readonly Value[],
  label: (value: Value) => string = (value) => value
) => values.map((value) => ({ value, label: label(value) }));

interface GlassSelectProps<Value extends string> {
  value: Value;
  options: readonly { value: Value; label: string }[];
  onChange: (value: Value) => void;
  label: string;
  /** Set it when a <label> points at the field */
  id?: string;
  /** Fill the space it is given instead of fitting its text */
  wide?: boolean;
  disabled?: boolean;
}

const GAP = 8;
const EDGE = 10;
/** Room for nine options, the longest fixed list */
const TALLEST = 410;

/** A pill-shaped dropdown with a frosted glass list. Focus stays on the button while the list is open. */
export function GlassSelect<Value extends string>({
  value,
  options,
  onChange,
  label,
  id,
  wide,
  disabled,
}: GlassSelectProps<Value>) {
  const listId = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);

  const chosen = options.findIndex((option) => option.value === value);

  const show = () => {
    setActive(Math.max(0, chosen));
    setOpen(true);
  };

  const choose = (index: number) => {
    setOpen(false);
    const option = options[index];
    if (option && option.value !== value) onChange(option.value);
  };

  /** Puts the list under the button, or above it when there is more room there. */
  const place = useCallback(() => {
    const menu = list.current;
    const button = trigger.current?.getBoundingClientRect();
    if (!menu || !button) return;
    if (button.bottom < 0 || button.top > window.innerHeight) {
      setOpen(false);
      return;
    }
    menu.style.minWidth = `${Math.max(button.width, 190)}px`;
    menu.style.maxHeight = `${TALLEST}px`;
    const below = window.innerHeight - button.bottom - GAP - EDGE;
    const above = button.top - GAP - EDGE;
    const up = below < Math.min(menu.scrollHeight, TALLEST) && above > below;
    menu.style.maxHeight = `${Math.min(TALLEST, up ? above : below)}px`;
    const fromRight = button.left + button.width / 2 > window.innerWidth / 2;
    const left = fromRight ? button.right - menu.offsetWidth : button.left;
    menu.style.left = `${Math.max(EDGE, Math.min(left, window.innerWidth - menu.offsetWidth - EDGE))}px`;
    menu.style.top = `${up ? button.top - GAP - menu.offsetHeight : button.bottom + GAP}px`;
    menu.style.transformOrigin = `${fromRight ? "right" : "left"} ${up ? "bottom" : "top"}`;
  }, []);

  useLayoutEffect(() => {
    const menu = list.current;
    if (!open || !menu) return;

    const closeOutside = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);

    // The top layer keeps the list from being cut off by a window or panel. Older browsers show it under the button
    const topLayer = typeof menu.showPopover === "function";
    const follow = (event: Event) => {
      if (event.target !== menu) place();
    };
    if (topLayer) {
      menu.showPopover();
      place();
      window.addEventListener("scroll", follow, true);
      window.addEventListener("resize", follow);
    }
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      window.removeEventListener("scroll", follow, true);
      window.removeEventListener("resize", follow);
    };
  }, [open, place]);

  useEffect(() => {
    if (open) list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  const findTyped = (key: string) => {
    const now = Date.now();
    const text = (now - typed.current.at < 700 ? typed.current.text : "") + key.toLowerCase();
    typed.current = { text, at: now };
    // One letter moves on to the next match; more letters narrow it down
    const from = text.length === 1 ? active + 1 : active;
    for (let step = 0; step < options.length; step += 1) {
      const index = (from + step) % options.length;
      if (options[index].label.toLowerCase().startsWith(text)) return index;
    }
    return active;
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const { key } = event;
    if (!open) {
      if (!["ArrowDown", "ArrowUp", "Enter", " "].includes(key)) return;
      event.preventDefault();
      show();
      return;
    }
    if (key === "Tab") {
      setOpen(false);
      return;
    }
    const last = options.length - 1;
    if (key === "ArrowDown") setActive(Math.min(last, active + 1));
    else if (key === "ArrowUp") setActive(Math.max(0, active - 1));
    else if (key === "Home") setActive(0);
    else if (key === "End") setActive(last);
    else if (key === "Enter" || key === " ") choose(active);
    else if (key === "Escape") setOpen(false);
    else if (key.length === 1) setActive(findTyped(key));
    else return;
    // Otherwise Escape would also close the window around it, and letters would run shortcuts
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div ref={wrap} className={`${styles.wrap} ${wide ? styles.wide : ""}`}>
      <button
        ref={trigger}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        aria-label={label}
        disabled={disabled}
        className={styles.trigger}
        onClick={(event) => {
          // Safari doesn't focus a button that is clicked
          event.currentTarget.focus();
          if (open) setOpen(false);
          else show();
        }}
        onKeyDown={handleKeyDown}
        onKeyUp={(event) => {
          if (event.key === " ") event.preventDefault();
        }}
        onBlur={() => setOpen(false)}
      >
        <span className={styles.value}>{options[chosen]?.label ?? value}</span>
        <svg className={styles.arrows} viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
          <path d="m8 9.5 4-4 4 4M8 14.5l4 4 4-4" />
        </svg>
      </button>

      {open && (
        <ul
          ref={list}
          id={listId}
          role="listbox"
          aria-label={label}
          popover="manual"
          className={styles.list}
          // Keeps the focus on the button
          onMouseDown={(event) => event.preventDefault()}
        >
          {options.map((option, index) => (
            <li
              key={option.value}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === chosen}
              data-active={index === active || undefined}
              className={styles.option}
              onPointerMove={() => setActive(index)}
              onClick={() => choose(index)}
            >
              <span>{option.label}</span>
              <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
                <path d="m5 12.5 4.5 4.5L19 7.5" />
              </svg>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
