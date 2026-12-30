"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RotateCcw, Eye, Paperclip } from "lucide-react";
import {
  applyPointerCancel,
  applyPointerRelease,
  applyTriageSuccess,
  applyUndoResult,
  buildOrderedTriageDeck,
  resetPointerDrag,
  type PointerDragState,
  type PointerSession,
  type TriageUndoEntry,
} from "@/components/admin/feedback-triage-state";
import { useAdminMotion } from "@/components/admin/admin-motion-context";
import { useAdminToast } from "@/components/admin/admin-toast";

export interface TriageCardItem {
  id: string;
  title: string;
  description: string;
  category: string;
  severity: string;
  status: string;
  reporter_name: string;
  reporter_email: string | null;
  attachment_count: number;
  created_at: string;
  updated_at: string;
  route_context?: string | null;
}

type TriageAction = "triaged" | "in_progress" | "wont_fix" | "later";

interface FeedbackTriageDeckProps {
  items: TriageCardItem[];
  saving: boolean;
  onTriage: (
    item: TriageCardItem,
    nextStatus: "triaged" | "in_progress" | "wont_fix"
  ) => Promise<{ ok: boolean; updatedAt?: string; message?: string }>;
  onUndo: (entry: {
    id: string;
    previousStatus: string;
    updatedAt: string;
  }) => Promise<{ ok: boolean; updatedAt?: string }>;
  onSelectDetail: (id: string) => void;
}

const TRAY_OPTIONS: Array<{
  action: TriageAction;
  keyHint: string;
  label: string;
  hint: string;
}> = [
  { action: "triaged", keyHint: "1", label: "Triaged", hint: "Flick right" },
  { action: "in_progress", keyHint: "2", label: "In progress", hint: "Flick up" },
  { action: "wont_fix", keyHint: "3", label: "Won't fix", hint: "Flick left" },
  { action: "later", keyHint: "4", label: "Later", hint: "Flick down" },
];

const FLY_MS = 380;
const CARDS_BEHIND = 3;

interface Flight {
  cardId: string;
  transform: string;
}

const statusLabel = (status: string) => status.replace("_", " ");

export function FeedbackTriageDeck({
  items,
  saving,
  onTriage,
  onUndo,
  onSelectDetail,
}: FeedbackTriageDeckProps) {
  const [laterOrder, setLaterOrder] = useState<string[]>([]);
  const [triagedInPass, setTriagedInPass] = useState<string[]>([]);
  const [undoStack, setUndoStack] = useState<TriageUndoEntry[]>([]);
  const [drag, setDrag] = useState<PointerDragState>(resetPointerDrag);

  const [flight, setFlight] = useState<Flight | null>(null);
  const { shouldPause } = useAdminMotion();
  const toast = useAdminToast();

  const cardRef = useRef<HTMLDivElement>(null);
  const trayRefs = useRef<Partial<Record<TriageAction, HTMLButtonElement | null>>>({});
  const pointerRef = useRef<PointerSession | null>(null);
  const actionInFlightRef = useRef(false);
  const laterTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (laterTimerRef.current !== null) {
        clearTimeout(laterTimerRef.current);
        laterTimerRef.current = null;
      }
    };
  }, []);

  const orderedDeck = useMemo(
    () => buildOrderedTriageDeck(items, laterOrder, triagedInPass),
    [items, laterOrder, triagedInPass]
  );

  const topCard = orderedDeck[0] ?? null;

  const aimedAction: TriageAction | null = useMemo(() => {
    if (drag.flying) return drag.flying;
    if (!drag.active) return null;
    if (drag.dx < -60) return "wont_fix";
    if (drag.dx > 60) return "triaged";
    if (drag.dy < -55) return "in_progress";
    if (drag.dy > 55) return "later";
    return null;
  }, [drag]);

  // Always the latest undo, so a message that is still open never runs an old copy.
  const undoRef = useRef<(id: string) => void>(() => {});

  /** Where the card has to go to land in the middle of a tray. */
  const trayTransform = useCallback((action: TriageAction): string => {
    const card = cardRef.current;
    const deck = card?.parentElement;
    const tray = trayRefs.current[action];
    if (!card || !deck || !tray) return "none";
    const deckBox = deck.getBoundingClientRect();
    const trayBox = tray.getBoundingClientRect();
    const scale = 0.12;
    // The card scales from the middle of its bottom edge.
    const originX = deckBox.left + card.offsetLeft + card.offsetWidth / 2;
    const originY = deckBox.top + card.offsetTop + card.offsetHeight;
    const x = trayBox.left + trayBox.width / 2 - originX;
    const y = trayBox.top + trayBox.height / 2 + (card.offsetHeight * scale) / 2 - originY;
    const tilt = action === "wont_fix" ? 8 : -5;
    return `translate3d(${x}px, ${y}px, 0) rotate(${tilt}deg) scale(${scale})`;
  }, []);

  const land = useCallback(
    (action: TriageAction) => {
      if (shouldPause) return;
      trayRefs.current[action]?.animate(
        [
          { transform: "none" },
          { transform: "translateY(5px)", offset: 0.4 },
          { transform: "none" },
        ],
        { duration: 350, easing: "ease-out" }
      );
    },
    [shouldPause]
  );

  const commitAction = useCallback(
    async (action: TriageAction) => {
      if (!topCard || saving || actionInFlightRef.current) return;
      actionInFlightRef.current = true;
      const flyMs = shouldPause ? 0 : FLY_MS;
      setDrag((prev) => ({ ...prev, active: false, flying: action }));
      if (!shouldPause) {
        setFlight({ cardId: topCard.id, transform: trayTransform(action) });
      }
      if (action === "later") {
        laterTimerRef.current = setTimeout(() => {
          laterTimerRef.current = null;
          setLaterOrder((prev) => [...prev.filter((id) => id !== topCard.id), topCard.id]);
          setDrag(resetPointerDrag());
          setFlight(null);
          land("later");
          actionInFlightRef.current = false;
        }, flyMs);
        return;
      }

      try {
        const [result] = await Promise.all([
          onTriage(topCard, action),
          new Promise((resolve) => setTimeout(resolve, flyMs)),
        ]);
        if (result.ok && result.updatedAt) {
          land(action);
          toast(`Marked “${topCard.title}” as ${statusLabel(action)}`, () =>
            undoRef.current(topCard.id)
          );
          const nextState = applyTriageSuccess(
            triagedInPass,
            undoStack,
            topCard,
            action,
            result.updatedAt
          );
          setTriagedInPass(nextState.triagedInPass);
          setUndoStack(nextState.undoStack);
        }
      } finally {
        setDrag(resetPointerDrag());
        setFlight(null);
        actionInFlightRef.current = false;
      }
    },
    [land, onTriage, saving, shouldPause, toast, topCard, trayTransform, triagedInPass, undoStack]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (!topCard || saving || actionInFlightRef.current) return;
      if (e.key === "1") {
        e.preventDefault();
        void commitAction("triaged");
      } else if (e.key === "2") {
        e.preventDefault();
        void commitAction("in_progress");
      } else if (e.key === "3") {
        e.preventDefault();
        void commitAction("wont_fix");
      } else if (e.key === "4") {
        e.preventDefault();
        void commitAction("later");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [commitAction, saving, topCard]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (saving || !topCard || actionInFlightRef.current) return;
    if ((e.target as HTMLElement).closest("button")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointerRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastT: performance.now(),
      vx: 0,
    };
    setDrag({ dx: 0, dy: 0, active: true, flying: null });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const ptr = pointerRef.current;
    if (!ptr || ptr.pointerId !== e.pointerId) return;
    const now = performance.now();
    const dt = Math.max(1, now - ptr.lastT);
    ptr.vx = (e.clientX - ptr.lastX) / dt;
    ptr.lastX = e.clientX;
    ptr.lastT = now;
    setDrag({
      dx: e.clientX - ptr.startX,
      dy: e.clientY - ptr.startY,
      active: true,
      flying: null,
    });
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    const res = applyPointerCancel(pointerRef.current, e.pointerId);
    pointerRef.current = res.pointer;
    if (res.drag) setDrag(res.drag);
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const res = applyPointerRelease(pointerRef.current, e.pointerId, e.clientX, e.clientY);
    pointerRef.current = res.pointer;
    if (res.action) {
      void commitAction(res.action);
      return;
    }
    if (res.drag) setDrag(res.drag);
  };

  const handleUndo = async (id?: string) => {
    const last = id ? undoStack.find((entry) => entry.id === id) : undoStack[0];
    if (!last || saving || actionInFlightRef.current) return;
    actionInFlightRef.current = true;
    try {
      const res = await onUndo({
        id: last.id,
        previousStatus: last.previousStatus,
        updatedAt: last.updatedAt,
      });
      const lastFirst = [last, ...undoStack.filter((entry) => entry !== last)];
      const nextState = applyUndoResult(triagedInPass, lastFirst, last.id, res);
      if (res.ok) {
        setTriagedInPass(nextState.triagedInPass);
        setUndoStack(nextState.undoStack);
      }
    } finally {
      actionInFlightRef.current = false;
    }
  };

  undoRef.current = (id) => void handleUndo(id);

  if (!topCard) {
    const finishedPass = triagedInPass.length > 0;
    return (
      <div className="v2-glass-card text-center py-10 space-y-3">
        {finishedPass ? (
          <div className="v2-read">
            <svg viewBox="0 0 100 100" aria-hidden="true">
              <path pathLength={1} d="M30 8h40l22 22v40L70 92H30L8 70V30z" />
              <path pathLength={1} d="M32 52l13 13 24-28" />
            </svg>
            <p className="mt-4 text-lg font-medium text-[var(--ink)]">
              Every report here has been read
            </p>
            <p className="mt-1 text-sm text-[var(--muted)]">
              New ones show up here as testers send them.
            </p>
          </div>
        ) : (
          <div>
            <p className="text-sm font-medium text-[var(--ink)]">Queue is clear</p>
            <p className="mt-1 text-xs text-[var(--muted)]">
              No feedback reports match the current filters.
            </p>
          </div>
        )}
        {undoStack.length > 0 && (
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleUndo()}
            className="v2-btn ghost mx-auto"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Undo ({undoStack[0].nextStatus.replace("_", " ")})
          </button>
        )}
      </div>
    );
  }

  const flying = flight?.cardId === topCard.id ? flight : null;
  const trayCount = (action: TriageAction) =>
    action === "later"
      ? laterOrder.length
      : items.filter((item) => item.status === action).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted)]">
        <span>
          Card 1 of {orderedDeck.length} · Drag or press keys 1–4 to triage
        </span>
        {undoStack.length > 0 && (
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleUndo()}
            className="v2-btn ghost"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Undo ({undoStack[0].nextStatus.replace("_", " ")})
          </button>
        )}
      </div>

      <div className="v2-deck">
        <div className={`v2-deck-s ${flying ? "lift" : ""}`}>
          {orderedDeck.slice(1, 1 + CARDS_BEHIND).map((behind, i) => (
            <div
              key={behind.id}
              className={`v2-deck-c v2-deck-under ${i === CARDS_BEHIND - 1 ? "last" : ""}`}
              style={{ zIndex: CARDS_BEHIND - i, ["--n" as string]: i + 1 }}
              aria-hidden="true"
            />
          ))}

          <div
            key={topCard.id}
            ref={cardRef}
            className="v2-deck-c v2-deck-top relative cursor-grab active:cursor-grabbing touch-none select-none"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerEnd}
            onPointerCancel={handlePointerCancel}
            style={{
              transform: flying
                ? flying.transform
                : `translate3d(${drag.dx}px, ${drag.dy}px, 0) rotate(${drag.dx * 0.04}deg) scale(1)`,
              transition: drag.active
                ? "none"
                : flying
                  ? `transform ${FLY_MS}ms var(--ease-out), opacity ${FLY_MS}ms var(--ease-out)`
                  : "transform 240ms var(--ease-out), opacity 240ms var(--ease-out)",
              opacity: flying ? 0.35 : 1,
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`admin-badge ${
                    topCard.severity === "critical" || topCard.severity === "high"
                      ? "admin-badge-bad"
                      : topCard.severity === "medium"
                        ? "admin-badge-warn"
                        : "admin-badge-info"
                  }`}
                >
                  {topCard.severity}
                </span>
                <span className="admin-badge">{topCard.category}</span>
                <span className="admin-badge">{topCard.status.replace("_", " ")}</span>
              </div>
              <button
                type="button"
                onClick={() => onSelectDetail(topCard.id)}
                className="v2-btn ghost"
              >
                <Eye className="h-3.5 w-3.5" />
                Inspect
              </button>
            </div>

            <h2 className="mt-4">{topCard.title}</h2>
            <p className="mt-2 line-clamp-4 text-sm leading-relaxed text-[var(--muted)]">
              {topCard.description}
            </p>

            <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--rule)] pt-3 text-xs text-[var(--muted)]">
              <span>
                {topCard.reporter_name} ·{" "}
                <span className="font-mono">{topCard.route_context || "Unknown route"}</span>
              </span>
              <span className="inline-flex items-center gap-2">
                {topCard.attachment_count > 0 && (
                  <span className="inline-flex items-center gap-1">
                    <Paperclip className="h-3 w-3" />
                    {topCard.attachment_count}
                  </span>
                )}
                <span>{new Date(topCard.created_at).toLocaleDateString()}</span>
              </span>
            </div>
          </div>
        </div>
      </div>

      <div className="v2-trays" role="group" aria-label="Triage actions">
        {TRAY_OPTIONS.map((opt) => (
          <button
            key={opt.action}
            ref={(el) => {
              trayRefs.current[opt.action] = el;
            }}
            type="button"
            disabled={saving}
            className={aimedAction === opt.action ? "aim" : undefined}
            onClick={() => void commitAction(opt.action)}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--ink)]">{opt.label}</span>
              <kbd className="v2-kbd">{opt.keyHint}</kbd>
            </div>
            <strong>{trayCount(opt.action)}</strong>
            <span className="mt-0.5 block text-[11px] text-[var(--muted)]">{opt.hint}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
