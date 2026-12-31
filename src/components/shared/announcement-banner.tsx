"use client";

import * as React from "react";
import { AlertTriangle, Megaphone, X } from "lucide-react";
import { useLiveAnnouncements } from "@/lib/ops/runtime-config";

const DISMISSED_KEY = "devvault-dismissed-announcements";
const MAX_REMEMBERED = 50;

function readDismissed(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(DISMISSED_KEY) || "[]");
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** The announcement an administrator published in Operations, until this person closes it. */
export function AnnouncementBanner() {
  const announcements = useLiveAnnouncements();
  const [dismissed, setDismissed] = React.useState<string[] | null>(null);

  React.useEffect(() => setDismissed(readDismissed()), []);

  if (dismissed === null) return null;
  const open = announcements.filter((a) => !dismissed.includes(a.id));
  const shown = open.find((a) => a.kind === "issue") ?? open[0];
  if (!shown) return null;

  const isIssue = shown.kind === "issue";
  const color = isIssue ? "var(--rust, #B94F37)" : "var(--sage, #4f6f52)";
  const Icon = isIssue ? AlertTriangle : Megaphone;

  const dismiss = () => {
    const next = [shown.id, ...dismissed].slice(0, MAX_REMEMBERED);
    setDismissed(next);
    try {
      localStorage.setItem(DISMISSED_KEY, JSON.stringify(next));
    } catch {
      // Storage is full or blocked: it stays closed until the page is loaded again.
    }
  };

  return (
    <div
      role="status"
      data-testid="announcement-banner"
      className="mx-3 mt-2 mb-1 flex items-start justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-sm shadow-sm sm:mx-6"
      style={{
        background: `color-mix(in srgb, ${color} 10%, var(--surface, #FFFCF6))`,
        borderColor: color,
        color: "var(--fg, #29241F)",
      }}
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" style={{ color }} />
        <p className="min-w-0 break-words leading-snug">
          <span className="font-semibold">{shown.title}</span>{" "}
          <span className="opacity-90">{shown.body}</span>
        </p>
      </div>
      <button
        type="button"
        onClick={dismiss}
        aria-label={`Dismiss announcement: ${shown.title}`}
        className="-my-1 -mr-1.5 grid h-8 w-8 shrink-0 place-items-center rounded-md transition-opacity hover:opacity-70 focus-visible:outline-none focus-visible:ring-2"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
