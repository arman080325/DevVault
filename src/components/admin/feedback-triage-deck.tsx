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

  const commitAction = useCallback(
    async (action: TriageAction) => {
      if (!topCard || saving || actionInFlightRef.current) return;
      actionInFlightRef.current = true;
      if (action === "later") {
        setDrag({ dx: 0, dy: 180, active: false, flying: "later" });
        laterTimerRef.current = setTimeout(() => {
          laterTimerRef.current = null;
          setLaterOrder((prev) => [...prev.filter((id) => id !== topCard.id), topCard.id]);
          setDrag(resetPointerDrag());
          actionInFlightRef.current = false;
        }, 220);
        return;
      }

      const flyX = action === "triaged" ? 260 : action === "wont_fix" ? -260 : 0;
      const flyY = action === "in_progress" ? -180 : 0;
      setDrag({ dx: flyX, dy: flyY, active: false, flying: action });

      try {
        const result = await onTriage(topCard, action);
        if (result.ok && result.updatedAt) {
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
        actionInFlightRef.current = false;
      }
    },
    [onTriage, saving, topCard, triagedInPass, undoStack]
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

  const handleUndo = async () => {
    const last = undoStack[0];
    if (!last || saving || actionInFlightRef.current) return;
    actionInFlightRef.current = true;
    try {
      const res = await onUndo({
        id: last.id,
        previousStatus: last.previousStatus,
        updatedAt: last.updatedAt,
      });
      const nextState = applyUndoResult(triagedInPass, undoStack, last.id, res);
      if (res.ok) {
        setTriagedInPass(nextState.triagedInPass);
        setUndoStack(nextState.undoStack);
      }
    } finally {
      actionInFlightRef.current = false;
    }
  };

  if (!topCard) {
    return (
      <div className="v2-glass-card text-center py-10 space-y-3">
        <div>
          <p className="text-sm font-medium text-[var(--ink)]">Queue is clear</p>
          <p className="mt-1 text-xs text-[var(--muted)]">
            No feedback reports match the current filters.
          </p>
        </div>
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
        <div className="v2-deck-s">
          {orderedDeck.slice(1, 3).map((shadow, i) => (
            <div
              key={shadow.id}
              className="v2-deck-c pointer-events-none select-none"
              style={{
                zIndex: 2 - i,
                transform: `translate3d(0, ${(i + 1) * 10}px, 0) scale(${1 - (i + 1) * 0.03})`,
                opacity: 0.72 - i * 0.22,
              }}
              aria-hidden="true"
            />
          ))}

          <div
            className="v2-deck-c relative z-10 cursor-grab active:cursor-grabbing touch-none select-none"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerEnd}
            onPointerCancel={handlePointerCancel}
            style={{
              transform: `translate3d(${drag.dx}px, ${drag.dy}px, 0) rotate(${drag.dx * 0.04}deg)`,
              transition: drag.active
                ? "none"
                : "transform 380ms var(--ease-out), opacity 260ms var(--ease-out)",
              opacity: drag.flying ? 0.3 : 1,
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
            type="button"
            disabled={saving}
            className={aimedAction === opt.action ? "aim" : undefined}
            onClick={() => void commitAction(opt.action)}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--ink)]">{opt.label}</span>
              <kbd className="v2-kbd">{opt.keyHint}</kbd>
            </div>
            <span className="mt-0.5 block text-[11px] text-[var(--muted)]">{opt.hint}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
