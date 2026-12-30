export interface TriageUndoEntry {
  id: string;
  title: string;
  previousStatus: string;
  nextStatus: string;
  updatedAt: string;
}

export function buildOrderedTriageDeck<T extends { id: string; status: string }>(
  items: T[],
  laterOrder: string[],
  triagedInPass: string[]
): T[] {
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
}

export function applyTriageSuccess(
  triagedInPass: string[],
  undoStack: TriageUndoEntry[],
  card: { id: string; title: string; status: string },
  nextStatus: string,
  updatedAt: string
): { triagedInPass: string[]; undoStack: TriageUndoEntry[] } {
  return {
    triagedInPass: triagedInPass.includes(card.id)
      ? triagedInPass
      : [...triagedInPass, card.id],
    undoStack: [
      {
        id: card.id,
        title: card.title,
        previousStatus: card.status,
        nextStatus,
        updatedAt,
      },
      ...undoStack.slice(0, 7),
    ],
  };
}

export type TriageSwipeAction = "triaged" | "in_progress" | "wont_fix" | "later";

export interface PointerDragState {
  dx: number;
  dy: number;
  active: boolean;
  flying: TriageSwipeAction | null;
}

export function resetPointerDrag(): PointerDragState {
  return { dx: 0, dy: 0, active: false, flying: null };
}

export function resolveTriageSwipe(
  dx: number,
  dy: number,
  vx: number
): TriageSwipeAction | null {
  if (Math.abs(vx) > 0.35 || Math.abs(dx) > 110 || Math.abs(dy) > 95) {
    if (dx < -110 || vx < -0.35) return "wont_fix";
    if (dx > 110 || vx > 0.35) return "triaged";
    if (dy < -95) return "in_progress";
    if (dy > 95) return "later";
  }
  return null;
}

export interface PointerSession {
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  lastT: number;
  vx: number;
}

export function applyPointerCancel(
  activePointer: PointerSession | null,
  eventPointerId: number
): { pointer: PointerSession | null; drag: PointerDragState | null } {
  if (activePointer && activePointer.pointerId !== eventPointerId) {
    return { pointer: activePointer, drag: null };
  }
  return { pointer: null, drag: resetPointerDrag() };
}

export function applyPointerRelease(
  activePointer: PointerSession | null,
  eventPointerId: number,
  clientX: number,
  clientY: number
): { pointer: PointerSession | null; drag: PointerDragState | null; action: TriageSwipeAction | null } {
  if (!activePointer || activePointer.pointerId !== eventPointerId) {
    return { pointer: activePointer, drag: null, action: null };
  }
  const dx = clientX - activePointer.startX;
  const dy = clientY - activePointer.startY;
  const action = resolveTriageSwipe(dx, dy, activePointer.vx);
  return {
    pointer: null,
    drag: action ? null : resetPointerDrag(),
    action,
  };
}

export function applyUndoResult(
  triagedInPass: string[],
  undoStack: TriageUndoEntry[],
  targetId: string,
  res: { ok: boolean; updatedAt?: string }
): { triagedInPass: string[]; undoStack: TriageUndoEntry[] } {
  if (!res.ok) {
    return { triagedInPass, undoStack };
  }
  const rest = undoStack.slice(1);
  return {
    triagedInPass: triagedInPass.filter((id) => id !== targetId),
    undoStack: res.updatedAt
      ? rest.map((entry) =>
          entry.id === targetId ? { ...entry, updatedAt: res.updatedAt! } : entry
        )
      : rest,
  };
}
