"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

const TOAST_MS = 6000;
const LEAVE_MS = 220;
const MAX_TOASTS = 2;

interface Toast {
  id: number;
  text: string;
  undo?: () => void | Promise<void>;
  leaving: boolean;
}

interface AdminToastContextValue {
  toasts: Toast[];
  toast: (text: string, undo?: () => void | Promise<void>) => void;
  dismiss: (id: number) => void;
}

const AdminToastContext = createContext<AdminToastContextValue>({
  toasts: [],
  toast: () => {},
  dismiss: () => {},
});

export function AdminToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach(clearTimeout);
  }, []);

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, LEAVE_MS);
    timers.current.add(timer);
  }, []);

  const toast = useCallback<AdminToastContextValue["toast"]>((text, undo) => {
    const id = nextId.current++;
    setToasts((prev) => [...prev, { id, text, undo, leaving: false }].slice(-MAX_TOASTS));
  }, []);

  const value = useMemo(() => ({ toasts, toast, dismiss }), [toasts, toast, dismiss]);
  return <AdminToastContext.Provider value={value}>{children}</AdminToastContext.Provider>;
}

/** Shows a short message at the bottom right, with Undo when a reverse change is given. */
export function useAdminToast() {
  return useContext(AdminToastContext).toast;
}

/** Render once, inside `.admin-shell`, so the messages use its colours and motion switch. */
export function AdminToasts() {
  const { toasts, dismiss } = useContext(AdminToastContext);
  return (
    <div className="v2-toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <ToastCard key={t.id} toast={t} onDismiss={dismiss} />
      ))}
    </div>
  );
}

function ToastCard({ toast, onDismiss }: { toast: Toast; onDismiss: (id: number) => void }) {
  const [held, setHeld] = useState(false);

  // Reading or reaching for Undo holds the message open.
  useEffect(() => {
    if (held || toast.leaving) return;
    const timer = setTimeout(() => onDismiss(toast.id), TOAST_MS);
    return () => clearTimeout(timer);
  }, [held, toast.id, toast.leaving, onDismiss]);

  return (
    <div
      className={toast.leaving ? "leaving" : undefined}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <span>{toast.text}</span>
      {toast.undo && (
        <button
          type="button"
          disabled={toast.leaving}
          onClick={() => {
            onDismiss(toast.id);
            void toast.undo?.();
          }}
        >
          Undo
        </button>
      )}
    </div>
  );
}
