"use client";

import React, { useEffect, useRef } from "react";
import { X } from "lucide-react";

const SHORTCUTS: Array<[keys: string, action: string]> = [
  ["Ctrl K or /", "Search the console"],
  ["?", "Show this list"],
  ["J, K", "Next or previous report"],
  ["1 to 4", "Sort the top report, one by one"],
  ["Space", "Play or pause the replay"],
  ["Arrow keys", "Read the focused replay day by day"],
  ["Esc", "Close whatever is open"],
];

export function AdminShortcutsDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="v2-dialog"
      aria-labelledby="admin-shortcuts-title"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="v2-dialog-in">
        <div className="mb-3 flex items-center justify-between gap-4">
          <h2 id="admin-shortcuts-title">Keyboard shortcuts</h2>
          <button type="button" className="v2-icon-btn" onClick={onClose} aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
        <dl className="v2-keys">
          {SHORTCUTS.map(([keys, action]) => (
            <div key={keys}>
              <dt>{action}</dt>
              <dd>
                <kbd className="v2-kbd">{keys}</kbd>
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </dialog>
  );
}
