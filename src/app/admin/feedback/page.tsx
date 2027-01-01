"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Download, Paperclip, Search } from "lucide-react";

import { ErrorNote, loadErrorText } from "@/components/admin/admin-page";
import {
  FeedbackTriageDeck,
  type TriageCardItem,
} from "@/components/admin/feedback-triage-deck";
import { FeedbackHurtMap } from "@/components/admin/feedback-hurt-map";
import { FlipGroup } from "@/components/admin/admin-effects";
import { FEEDBACK_CATEGORIES, feedbackCategoryLabel } from "@/lib/beta/feedback-categories";
import { useAdminToast } from "@/components/admin/admin-toast";

interface FeedbackRow {
  id: string;
  title: string;
  description: string;
  category: string;
  custom_category?: string | null;
  severity: string;
  status: string;
  reporter_name: string;
  reporter_email: string | null;
  attachment_count: number;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  route_context?: string | null;
}

interface FeedbackDetail {
  feedback: FeedbackRow & {
    app_version: string | null;
    route_context: string | null;
    viewport: string | null;
    browser_info: string | null;
    is_online: boolean | null;
    sync_status: string | null;
    admin_notes: string | null;
    assignee_id?: string | null;
    duplicate_of?: string | null;
    triaged_at: string | null;
  };
  attachments: Array<{
    id: string;
    file_name: string;
    mime_type: string;
    size_bytes: number;
    signed_url: string | null;
  }>;
  replies: Array<{
    id: string;
    body: string;
    created_at: string;
  }>;
  admins?: Array<{ id: string; name: string }>;
  duplicate_candidates?: Array<{ id: string; title: string; status: string }>;
}

const STATUSES = ["new", "triaged", "in_progress", "resolved", "wont_fix"] as const;
const SEVERITIES = ["low", "medium", "high", "critical"] as const;

/** Fields that one press of Undo can put back, with what to call them. */
const UNDOABLE = {
  status: { column: "status", label: "Status" },
  severity: { column: "severity", label: "Severity" },
  category: { column: "category", label: "Category" },
  assigneeId: { column: "assignee_id", label: "Assignee" },
  duplicateOf: { column: "duplicate_of", label: "Duplicate link" },
  adminNotes: { column: "admin_notes", label: "Notes" },
} as const;

type FeedbackPatch = Partial<Record<keyof typeof UNDOABLE, string | null>>;

function severityBadge(sev: string) {
  if (sev === "critical") return "admin-badge admin-badge-bad";
  if (sev === "high") return "admin-badge admin-badge-warn";
  return "admin-badge admin-badge-neutral";
}

function statusBadge(st: string) {
  if (st === "resolved") return "admin-badge admin-badge-good";
  if (st === "wont_fix") return "admin-badge admin-badge-neutral";
  if (st === "in_progress") return "admin-badge admin-badge-accent";
  return "admin-badge admin-badge-warn";
}

export default function AdminFeedbackPage() {
  const [items, setItems] = useState<FeedbackRow[]>([]);
  const [total, setTotal] = useState(0);
  const [statusFilter, setStatusFilter] = useState("all");
  const [severityFilter, setSeverityFilter] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [q, setQ] = useState("");
  const [view, setView] = useState<"list" | "board" | "focus" | "map">("list");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<FeedbackDetail | null>(null);
  const [notesDraft, setNotesDraft] = useState("");
  const [replyDraft, setReplyDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useAdminToast();
  // The newest version of each report that this page wrote, so Undo after a second
  // edit still passes the conflict check. A change by someone else does not update it.
  const writtenVersionRef = useRef(new Map<string, string>());
  const isReplyingRef = useRef(false);
  const replyIdempotencyRef = useRef<{
    feedbackId: string;
    body: string;
    key: string;
  } | null>(null);

  // Rows stay in place while a new list loads, so they can slide to where they belong.
  const listRequest = useRef(0);
  const loadList = useCallback(() => {
    // A slow answer to an older search must not replace a newer one.
    const request = ++listRequest.current;
    setError(null);
    const params = new URLSearchParams();
    if (statusFilter !== "all") params.set("status", statusFilter);
    if (severityFilter) params.set("severity", severityFilter);
    if (categoryFilter) params.set("category", categoryFilter);
    if (q.trim()) params.set("q", q.trim());
    fetch(`/api/admin/feedback?${params.toString()}`, {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (res) => {
        if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || "Failed to load feedback.");
        return res.json();
      })
      .then((json) => {
        if (request !== listRequest.current) return;
        setItems(json.items || []);
        setTotal(json.total ?? 0);
      })
      .catch((err) => {
        if (request === listRequest.current) setError(loadErrorText(err, "Failed to load feedback."));
      })
      .finally(() => setLoading(false));
  }, [statusFilter, severityFilter, categoryFilter, q]);

  useEffect(() => {
    loadList();
  }, [loadList]);

  // Undo can run after the filters changed, so it always reloads with the latest ones.
  const loadListRef = useRef(loadList);
  loadListRef.current = loadList;

  const detailReqSeqRef = useRef(0);
  const selectedIdRef = useRef<string | null>(null);

  const loadDetailById = useCallback(async (id: string) => {
    const seq = ++detailReqSeqRef.current;
    try {
      const res = await fetch(`/api/admin/feedback/${id}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!res.ok) throw new Error("Unable to load report details.");
      const json = (await res.json()) as FeedbackDetail;
      if (detailReqSeqRef.current !== seq || selectedIdRef.current !== id) return;
      setDetail(json);
      setNotesDraft(json.feedback.admin_notes || "");
    } catch (err) {
      if (detailReqSeqRef.current === seq && selectedIdRef.current === id) {
        setError(loadErrorText(err, "Unable to load detail."));
      }
    }
  }, []);

  useEffect(() => {
    selectedIdRef.current = selectedId;
    if (!selectedId) {
      detailReqSeqRef.current++;
      setDetail(null);
      return;
    }
    void loadDetailById(selectedId);
  }, [loadDetailById, selectedId]);

  // Keyboard shortcuts J / K to step through reports
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (items.length === 0) return;
      const idx = items.findIndex((x) => x.id === selectedId);
      if (e.key.toLowerCase() === "j") {
        setSelectedId(items[Math.min(items.length - 1, idx + 1)].id);
      } else if (e.key.toLowerCase() === "k") {
        setSelectedId(items[Math.max(0, idx <= 0 ? 0 : idx - 1)].id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items, selectedId]);

  const patchReport = async (
    id: string,
    updatedAt: string,
    patch: FeedbackPatch
  ): Promise<boolean> => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/feedback/${id}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ updatedAt, ...patch }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setError(json?.message || "Failed to update feedback.");
        return false;
      }
      if (json?.feedback?.updated_at) {
        writtenVersionRef.current.set(id, json.feedback.updated_at);
      }
      setDetail((prev) =>
        prev?.feedback.id === id
          ? { ...prev, feedback: { ...prev.feedback, ...json.feedback } }
          : prev
      );
      if (selectedIdRef.current === id && "adminNotes" in patch) {
        setNotesDraft(patch.adminNotes ?? "");
      }
      loadListRef.current();
      return true;
    } catch {
      setError("Network error while updating feedback.");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const updateReport = async (patch: FeedbackPatch) => {
    if (!detail) return;
    const before = detail.feedback;
    const fields = Object.keys(patch) as Array<keyof FeedbackPatch>;
    const previous: FeedbackPatch = {};
    for (const field of fields) {
      previous[field] = before[UNDOABLE[field].column] ?? null;
    }
    if (!(await patchReport(before.id, before.updated_at, patch))) return;

    const label = fields.map((field) => UNDOABLE[field].label).join(", ");
    toast(`${label} saved for “${before.title}”`, async () => {
      const version = writtenVersionRef.current.get(before.id) ?? before.updated_at;
      const undone = await patchReport(before.id, version, previous);
      toast(undone ? `${label} put back` : "Undo did not go through. Reload the report and try again.");
    });
  };

  const triageCardStatus = async (
    item: TriageCardItem,
    nextStatus: "triaged" | "in_progress" | "wont_fix"
  ): Promise<{ ok: boolean; updatedAt?: string; message?: string }> => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/feedback/${item.id}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ updatedAt: item.updated_at, status: nextStatus }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        const msg = json?.message || "Failed to update feedback.";
        setError(msg);
        return { ok: false, message: msg };
      }
      loadList();
      if (selectedIdRef.current === item.id) {
        void loadDetailById(item.id);
      }
      return { ok: true, updatedAt: json?.feedback?.updated_at };
    } catch {
      const msg = "Network error while updating feedback.";
      setError(msg);
      return { ok: false, message: msg };
    } finally {
      setSaving(false);
    }
  };

  const undoCardStatus = async (entry: {
    id: string;
    previousStatus: string;
    updatedAt: string;
  }): Promise<{ ok: boolean; updatedAt?: string }> => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/feedback/${entry.id}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          updatedAt: entry.updatedAt,
          status: entry.previousStatus,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setError(json?.message || "Undo failed.");
        toast("Undo did not go through");
        return { ok: false };
      }
      toast(`Put back to ${entry.previousStatus.replace("_", " ")}`);
      loadList();
      if (selectedIdRef.current === entry.id) {
        void loadDetailById(entry.id);
      }
      return { ok: true, updatedAt: json?.feedback?.updated_at };
    } catch {
      setError("Network error while undoing triage.");
      return { ok: false };
    } finally {
      setSaving(false);
    }
  };

  const sendReply = async () => {
    const trimmedBody = replyDraft.trim();
    if (!detail || !trimmedBody || isReplyingRef.current) return;
    isReplyingRef.current = true;

    const feedbackId = detail.feedback.id;
    const existingIntent = replyIdempotencyRef.current;
    const idempotencyKey =
      existingIntent &&
      existingIntent.feedbackId === feedbackId &&
      existingIntent.body === trimmedBody
        ? existingIntent.key
        : crypto.randomUUID();
    replyIdempotencyRef.current = {
      feedbackId,
      body: trimmedBody,
      key: idempotencyKey,
    };

    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/feedback/${feedbackId}/replies`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: trimmedBody, idempotencyKey }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        if (res.status === 409) {
          replyIdempotencyRef.current = null;
        }
        setError(json?.message || "Unable to save reply.");
        return;
      }
      replyIdempotencyRef.current = null;
      setReplyDraft("");
      setDetail((prev) => {
        if (!prev || !json?.reply) return prev;
        const alreadyPresent = prev.replies.some((r) => r.id === json.reply.id);
        return alreadyPresent
          ? prev
          : { ...prev, replies: [...prev.replies, json.reply] };
      });
      toast("Reply recorded");
    } catch {
      setError("Network error while saving reply. Retry to reuse the same idempotency key.");
    } finally {
      isReplyingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="v2-head">
        <div>
          <h1>Feedback</h1>
          <p>
            Triage beta reports and view private screenshots via short-lived signed URLs (120s).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="v2-seg" role="group" aria-label="Feedback view">
            {(
              [
                { id: "list", label: "List" },
                { id: "board", label: "Board" },
                { id: "focus", label: "One by one" },
                { id: "map", label: "Where it hurts" },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setView(m.id)}
                aria-pressed={view === m.id}
              >
                {m.label}
              </button>
            ))}
          </div>
          <a
            href="/api/admin/export?entity=feedback"
            className="v2-btn ghost"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </a>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[var(--muted)]" />
          <input
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search title, description, or reporter..."
            className="h-9 w-full rounded-md border border-[var(--rule)] bg-[var(--surface)] pl-8 pr-3 text-xs outline-none focus:border-[var(--accent)]"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          aria-label="Filter by status"
          className="h-9 rounded-md border border-[var(--rule)] bg-[var(--surface)] px-2.5 text-xs"
        >
          <option value="all">All statuses</option>
          <option value="open">Open only</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s.replace("_", " ")}
            </option>
          ))}
        </select>
        <select
          value={severityFilter}
          onChange={(e) => setSeverityFilter(e.target.value)}
          aria-label="Filter by severity"
          className="h-9 rounded-md border border-[var(--rule)] bg-[var(--surface)] px-2.5 text-xs"
        >
          <option value="">All severities</option>
          {SEVERITIES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          aria-label="Filter by category"
          className="h-9 rounded-md border border-[var(--rule)] bg-[var(--surface)] px-2.5 text-xs"
        >
          <option value="">All categories</option>
          {FEEDBACK_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {feedbackCategoryLabel(c)}
            </option>
          ))}
        </select>
      </div>

      <ErrorNote message={error} onRetry={loadList} />

      {total > items.length && (
        <p role="status" className="text-xs text-[var(--muted)]">
          Showing the newest {items.length} of {total.toLocaleString()} reports. Search and Export CSV cover all of them.
        </p>
      )}

      {view === "focus" ? (
        <FeedbackTriageDeck
          items={items}
          saving={saving}
          onTriage={triageCardStatus}
          onUndo={undoCardStatus}
          onSelectDetail={(id) => {
            setSelectedId(id);
            setView("list");
          }}
        />
      ) : view === "map" ? (
        <FeedbackHurtMap
          items={items}
          onSelectFeedback={(id) => {
            setSelectedId(id);
            setView("list");
          }}
        />
      ) : view === "list" ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
          <div className="v2-glass-card overflow-hidden p-0 lg:col-span-3">
            {loading ? (
              <p className="p-6 text-xs text-[var(--muted)]">Loading reports...</p>
            ) : items.length === 0 ? (
              <p className="p-6 text-xs text-[var(--muted)]">
                {error ? "The list could not be loaded." : "No feedback matches your filters."}
              </p>
            ) : (
              <FlipGroup as="ul" className="divide-y divide-[var(--rule)]">
                {items.map((item) => (
                  <li key={item.id} data-flip={item.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(item.id)}
                      className={`flex w-full items-start justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-[color:color-mix(in_srgb,var(--sunken)_50%,transparent)] ${
                        selectedId === item.id ? "bg-[color:color-mix(in_srgb,var(--accent-soft)_50%,transparent)]" : ""
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-[var(--ink)]">
                          {item.title}
                        </p>
                        <p className="mt-0.5 text-xs text-[var(--muted)]">
                          {item.reporter_name} · {feedbackCategoryLabel(item.category, item.custom_category)} ·{" "}
                          {item.created_at.slice(0, 10)}
                        </p>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <span className={statusBadge(item.status)}>
                          {item.status.replace("_", " ")}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <span className={severityBadge(item.severity)}>
                            {item.severity}
                          </span>
                          {item.attachment_count > 0 && (
                            <span className="inline-flex items-center gap-0.5 font-mono text-[11px] text-[var(--muted)]">
                              <Paperclip className="h-3 w-3" />
                              {item.attachment_count}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  </li>
                ))}
              </FlipGroup>
            )}
          </div>

          <div className="rounded-xl border border-[var(--rule)] bg-[var(--surface)] p-4 lg:col-span-2">
            {!detail ? (
              <p className="py-10 text-center text-xs text-[var(--muted)]">
                Select a feedback report to inspect details, screenshots, and triage controls.
              </p>
            ) : (
              <div className="space-y-4">
                <div>
                  <h2 className="text-base font-semibold text-[var(--ink)]">
                    {detail.feedback.title}
                  </h2>
                  <p className="mt-1 text-xs text-[var(--muted)]">
                    {detail.feedback.reporter_name}{" "}
                    {detail.feedback.reporter_email ? `(${detail.feedback.reporter_email})` : ""}
                  </p>
                </div>

                <p className="whitespace-pre-wrap rounded-md border border-[var(--rule)] bg-[var(--canvas)] p-3 text-xs leading-relaxed text-[var(--ink)]">
                  {detail.feedback.description}
                </p>

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <label className="space-y-1">
                    <span className="text-[var(--muted)]">Status</span>
                    <select
                      value={detail.feedback.status}
                      disabled={saving}
                      onChange={(e) => updateReport({ status: e.target.value })}
                      className="h-9 w-full rounded-md border border-[var(--rule)] bg-[var(--canvas)] px-2"
                    >
                      {STATUSES.map((s) => (
                        <option key={s} value={s}>
                          {s.replace("_", " ")}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-[var(--muted)]">Severity</span>
                    <select
                      value={detail.feedback.severity}
                      disabled={saving}
                      onChange={(e) => updateReport({ severity: e.target.value })}
                      className="h-9 w-full rounded-md border border-[var(--rule)] bg-[var(--canvas)] px-2"
                    >
                      {SEVERITIES.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-[var(--muted)]">Category</span>
                    <select
                      value={detail.feedback.category}
                      disabled={saving}
                      onChange={(e) => updateReport({ category: e.target.value })}
                      className="h-9 w-full rounded-md border border-[var(--rule)] bg-[var(--canvas)] px-2"
                    >
                      {FEEDBACK_CATEGORIES.map((c) => (
                        <option key={c} value={c}>
                          {feedbackCategoryLabel(c, detail.feedback.custom_category)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-[var(--muted)]">Assignee</span>
                    <select
                      value={detail.feedback.assignee_id || ""}
                      disabled={saving}
                      onChange={(e) =>
                        updateReport({ assigneeId: e.target.value || null })
                      }
                      className="h-9 w-full rounded-md border border-[var(--rule)] bg-[var(--canvas)] px-2"
                    >
                      <option value="">Unassigned</option>
                      {(detail.admins || []).map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="col-span-2 space-y-1">
                    <span className="text-[var(--muted)]">Duplicate of</span>
                    <select
                      value={detail.feedback.duplicate_of || ""}
                      disabled={saving}
                      onChange={(e) =>
                        updateReport({ duplicateOf: e.target.value || null })
                      }
                      className="h-9 w-full rounded-md border border-[var(--rule)] bg-[var(--canvas)] px-2"
                    >
                      <option value="">Not a duplicate</option>
                      {(detail.duplicate_candidates || []).map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.title} ({c.status})
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="rounded-md border border-[var(--rule)] bg-[color:color-mix(in_srgb,var(--sunken)_40%,transparent)] p-2.5 font-mono text-[11px] text-[var(--muted)]">
                  v{detail.feedback.app_version || "—"} · {detail.feedback.route_context || "—"} ·{" "}
                  {detail.feedback.viewport || "—"} · {detail.feedback.sync_status || "—"}
                </div>

                {detail.attachments.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-xs font-semibold text-[var(--ink)]">
                      Attachments ({detail.attachments.length})
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      {detail.attachments.map((att) => (
                        <a
                          key={att.id}
                          href={att.signed_url || "#"}
                          target="_blank"
                          rel="noreferrer"
                          className="overflow-hidden rounded-md border border-[var(--rule)] bg-[var(--canvas)] p-1.5 text-[10px] hover:border-[var(--accent)]"
                        >
                          {att.signed_url ? (
                            /* eslint-disable-next-line @next/next/no-img-element */
                            <img
                              src={att.signed_url}
                              alt={att.file_name}
                              className="h-20 w-full rounded object-cover"
                            />
                          ) : (
                            <div className="flex h-20 items-center justify-center text-[var(--muted)]">
                              Unavailable
                            </div>
                          )}
                          <p className="mt-1 truncate text-[var(--ink)]">{att.file_name}</p>
                        </a>
                      ))}
                    </div>
                  </div>
                )}

                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-[var(--ink)]" htmlFor="admin-notes">
                    Internal admin notes
                  </label>
                  <textarea
                    id="admin-notes"
                    rows={3}
                    value={notesDraft}
                    onChange={(e) => setNotesDraft(e.target.value)}
                    className="w-full rounded-md border border-[var(--rule)] bg-[var(--canvas)] p-2 text-xs outline-none focus:border-[var(--accent)]"
                  />
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => updateReport({ adminNotes: notesDraft })}
                    className="rounded-md bg-[var(--accent)] px-3 py-1.5 text-xs font-medium text-[var(--on-accent)] hover:opacity-90 disabled:opacity-50"
                  >
                    Save notes
                  </button>
                </div>

                <div className="space-y-2 border-t border-[var(--rule)] pt-3">
                  <p className="text-xs font-semibold text-[var(--ink)]">Replies</p>
                  {detail.replies.length === 0 ? (
                    <p className="text-[11px] text-[var(--muted)]">No replies yet.</p>
                  ) : (
                    <ul className="space-y-1.5">
                      {detail.replies.map((r) => (
                        <li
                          key={r.id}
                          className="rounded-md border border-[var(--rule)] bg-[var(--canvas)] p-2 text-xs"
                        >
                          <p className="text-[var(--ink)]">{r.body}</p>
                          <p className="mt-0.5 font-mono text-[10px] text-[var(--muted)]">
                            {r.created_at.slice(0, 16).replace("T", " ")}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={replyDraft}
                      onChange={(e) => setReplyDraft(e.target.value)}
                      placeholder="Add reply..."
                      className="h-8 flex-1 rounded-md border border-[var(--rule)] bg-[var(--canvas)] px-2 text-xs"
                    />
                    <button
                      type="button"
                      disabled={saving || !replyDraft.trim()}
                      onClick={sendReply}
                      className="rounded-md border border-[var(--rule)] bg-[var(--surface)] px-3 text-xs font-medium hover:bg-[var(--sunken)] disabled:opacity-50"
                    >
                      Send
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        <FlipGroup className="grid grid-cols-1 gap-3 md:grid-cols-5">
          {STATUSES.map((col) => {
            const colItems = items.filter((i) => i.status === col);
            return (
              <div
                key={col}
                className="v2-glass-card p-3"
              >
                <div className="mb-2 flex items-center justify-between px-1">
                  <span className="text-xs font-semibold capitalize text-[var(--ink)]">
                    {col.replace("_", " ")}
                  </span>
                  <span className="font-mono text-[11px] text-[var(--muted)]">
                    {colItems.length}
                  </span>
                </div>
                <div className="space-y-2">
                  {colItems.map((item) => (
                    <button
                      key={item.id}
                      data-flip={item.id}
                      type="button"
                      onClick={() => {
                        setSelectedId(item.id);
                        setView("list");
                      }}
                      className="block w-full rounded-lg border border-[var(--rule)] bg-[var(--surface)] p-2.5 text-left hover:border-[var(--accent)]"
                    >
                      <p className="text-xs font-medium text-[var(--ink)]">{item.title}</p>
                      <p className="mt-1 text-[11px] text-[var(--muted)]">
                        {item.severity} · {feedbackCategoryLabel(item.category, item.custom_category)}
                      </p>
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </FlipGroup>
      )}
    </div>
  );
}
