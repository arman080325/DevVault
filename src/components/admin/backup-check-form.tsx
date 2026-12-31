"use client";

import React, { useState } from "react";
import { useAdminToast } from "@/components/admin/admin-toast";

async function send(payload: Record<string, unknown>) {
  try {
    const res = await fetch("/api/admin/operations", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const json = await res.json().catch(() => null);
    return res.ok
      ? { ok: true as const, id: String(json?.id ?? "") }
      : { ok: false as const, message: json?.message || "The check was not saved." };
  } catch {
    return { ok: false as const, message: "The check was not saved. Look at your connection." };
  }
}

const RESULTS = {
  found: { label: "Last night's backup is there", status: "verified", restoreReady: false, record: "Backup seen in GitHub Actions" },
  tested: { label: "I restored one and it worked", status: "verified", restoreReady: true, record: "Restore tested" },
  missing: { label: "There is no recent backup", status: "failed", restoreReady: false, record: "No recent backup found" },
} as const;

/** Records what an administrator saw. The nightly backup runs in GitHub Actions, outside this app. */
export function BackupCheckForm({ onSaved }: { onSaved: () => void }) {
  const toast = useAdminToast();
  const [result, setResult] = useState<keyof typeof RESULTS>("found");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const { status, restoreReady, record } = RESULTS[result];
    setSaving(true);
    setError(null);
    const saved = await send({ kind: "backup_check", status, restoreReady, label: record });
    setSaving(false);
    if (!saved.ok) {
      setError(saved.message);
      return;
    }
    toast("Backup check recorded", async () => {
      const undone = await send({ kind: "backup_check_remove", id: saved.id });
      toast(undone.ok ? "Backup check removed" : "Undo did not go through");
      onSaved();
    });
    onSaved();
  };

  return (
    <form onSubmit={save} className="mb-4 space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-[200px] flex-1 space-y-1 text-[13px]">
          <span className="font-medium">What you found in GitHub Actions</span>
          <select value={result} onChange={(e) => setResult(e.target.value as keyof typeof RESULTS)} className="w-full">
            {Object.entries(RESULTS).map(([id, r]) => (
              <option key={id} value={id}>{r.label}</option>
            ))}
          </select>
        </label>
        <button type="submit" disabled={saving} className="v2-btn solid tall">
          {saving ? "Saving…" : "Record check"}
        </button>
      </div>
      {error && <p role="alert" className="text-[13px] text-[var(--bad)]">{error}</p>}
    </form>
  );
}
