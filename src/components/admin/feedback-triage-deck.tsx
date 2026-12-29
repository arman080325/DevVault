"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RotateCcw, Eye, Paperclip } from "lucide-react";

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

interface UndoEntry {
  id: string;
  title: string;
  previousStatus: string;
  nextStatus: string;
  updatedAt: string;
}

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
  const [undoStack, setUndoStack] = useState<UndoEntry[]>([]);
  const [drag, setDrag] = useState<{
    dx: number;
    dy: number;
    active: boolean;
    flying: TriageAction | null;
  }>({ dx: 0, dy: 0, active: false, flying: null });

  const pointerRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastT: number;
    vx: number;
  } | null>(null);

  const orderedDeck = useMemo(() => {
    const triagedSet = new Set(triagedInPass);
    const remaining = items.filter((x) => !triagedSet.has(x.id));
    const open = remaining.filter(
      (x) => x.status === "new" || x.status === "triaged" || x.status === "in_progress"
    );
    const pool = open.length > 0 ? open : remaining;
    if (laterOrder.length === 0) return pool;
    const rank = new Map(laterOrder.map((id, idx) => [id, idx]));
    return [...pool].sort((a, b) => {
      const ra = rank.has(a.id) ? (rank.get(a.id) ?? 0) + 1 : 0;
      const rb = rank.has(b.id) ? (rank.get(b.id) ?? 0) + 1 : 0;
      return ra - rb;
    });
  }, [items, laterOrder, triagedInPass]);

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
      if (!topCard || saving) return;
      if (action === "later") {
        setDrag({ dx: 0, dy: 180, active: false, flying: "later" });
        window.setTimeout(() => {
          setLaterOrder((prev) => [...prev.filter((id) => id !== topCard.id), topCard.id]);
          setDrag({ dx: 0, dy: 0, active: false, flying: null });
        }, 220);
        return;
      }

      const flyX = action === "triaged" ? 260 : action === "wont_fix" ? -260 : 0;
      const flyY = action === "in_progress" ? -180 : 0;
      setDrag({ dx: flyX, dy: flyY, active: false, flying: action });

      const result = await onTriage(topCard, action);
      if (result.ok && result.updatedAt) {
        setTriagedInPass((prev) => (prev.includes(topCard.id) ? prev : [...prev, topCard.id]));
        setUndoStack((prev) => [
          {
            id: topCard.id,
            title: topCard.title,
            previousStatus: topCard.status,
            nextStatus: action,
            updatedAt: result.updatedAt!,
          },
          ...prev.slice(0, 7),
        ]);
      }
      setDrag({ dx: 0, dy: 0, active: false, flying: null });
    },
    [onTriage, saving, topCard]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (!topCard || saving) return;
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
    if (saving || !topCard) return;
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

  const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const ptr = pointerRef.current;
    if (!ptr || ptr.pointerId !== e.pointerId) return;
    const dx = e.clientX - ptr.startX;
    const dy = e.clientY - ptr.startY;
    const vx = ptr.vx;
    pointerRef.current = null;

    if (Math.abs(vx) > 0.35 || Math.abs(dx) > 110 || Math.abs(dy) > 95) {
      if (dx < -110 || vx < -0.35) {
        void commitAction("wont_fix");
        return;
      }
      if (dx > 110 || vx > 0.35) {
        void commitAction("triaged");
        return;
      }
      if (dy < -95) {
        void commitAction("in_progress");
        return;
      }
      if (dy > 95) {
        void commitAction("later");
        return;
      }
    }
    setDrag({ dx: 0, dy: 0, active: false, flying: null });
  };

  const handleUndo = async () => {
    const last = undoStack[0];
    if (!last || saving) return;
    const res = await onUndo({
      id: last.id,
      previousStatus: last.previousStatus,
      updatedAt: last.updatedAt,
    });
    if (res.ok) {
      setTriagedInPass((prev) => prev.filter((id) => id !== last.id));
      setUndoStack((prev) => {
        const rest = prev.slice(1);
        if (!res.updatedAt) return rest;
        return rest.map((entry) =>
          entry.id === last.id ? { ...entry, updatedAt: res.updatedAt! } : entry
        );
      });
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
            onPointerCancel={handlePointerEnd}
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
