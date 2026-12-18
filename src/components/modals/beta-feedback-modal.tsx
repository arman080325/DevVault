/* eslint-disable @next/next/no-img-element */
"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Icon } from "@/components/shared/icon";
import {
  collectSafeDiagnostics,
  type FeedbackAttachmentItem,
  type FeedbackCategory,
  type FeedbackFormErrors,
  type FeedbackSeverity,
  processAttachmentSelections,
  type SafeFeedbackDiagnostics,
  submitFeedbackWithAttachments,
  validateFeedbackForm,
} from "@/lib/beta/feedback-client";
import { MAX_FEEDBACK_ATTACHMENTS } from "@/lib/beta/feedback-validation";

interface BetaFeedbackModalProps {
  isOpen: boolean;
  onClose: () => void;
  appVersion: string;
  routeContext: string;
  syncStatus: SafeFeedbackDiagnostics["syncStatus"];
  onToast?: (message: string) => void;
}

const CATEGORY_OPTIONS: Array<{ value: FeedbackCategory; label: string }> = [
  { value: "bug", label: "Bug" },
  { value: "ux", label: "UX" },
  { value: "feature", label: "Feature" },
  { value: "performance", label: "Performance" },
  { value: "other", label: "Other" },
];

const SEVERITY_OPTIONS: Array<{ value: FeedbackSeverity; label: string }> = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "critical", label: "Critical" },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function BetaFeedbackModal({
  isOpen,
  onClose,
  appVersion,
  routeContext,
  syncStatus,
  onToast,
}: BetaFeedbackModalProps) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState<FeedbackCategory>("bug");
  const [severity, setSeverity] = useState<FeedbackSeverity>("medium");
  const [fieldErrors, setFieldErrors] = useState<FeedbackFormErrors>({});

  const [attachments, setAttachments] = useState<FeedbackAttachmentItem[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState(false);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [progressLabel, setProgressLabel] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [createdFeedbackId, setCreatedFeedbackId] = useState<string | null>(null);
  const [submissionState, setSubmissionState] = useState<
    "idle" | "full_success" | "partial_success"
  >("idle");
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const idempotencyKeyRef = useRef<string>(
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`
  );
  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachmentsRef = useRef<FeedbackAttachmentItem[]>([]);
  attachmentsRef.current = attachments;
  const isSubmittingRef = useRef(false);
  const isMountedRef = useRef(true);

  const revokeAllPreviews = useCallback((items: FeedbackAttachmentItem[]) => {
    for (const item of items) {
      try {
        URL.revokeObjectURL(item.previewUrl);
      } catch {
        // Ignore revoke errors
      }
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      revokeAllPreviews(attachmentsRef.current);
    };
  }, [revokeAllPreviews]);

  const diagnostics = useMemo(
    () =>
      collectSafeDiagnostics({
        appVersion,
        routeContext,
        syncStatus,
      }),
    [appVersion, routeContext, syncStatus]
  );

  const hasUnsavedContent =
    (title.trim().length > 0 ||
      description.trim().length > 0 ||
      attachments.length > 0) &&
    submissionState === "idle";

  const resetFormState = useCallback(() => {
    revokeAllPreviews(attachmentsRef.current);
    setTitle("");
    setDescription("");
    setCategory("bug");
    setSeverity("medium");
    setFieldErrors({});
    setAttachments([]);
    setAttachmentError(null);
    setShowDiagnostics(false);
    setIsSubmitting(false);
    setProgressLabel(null);
    setSubmitError(null);
    setCreatedFeedbackId(null);
    setSubmissionState("idle");
    setConfirmDiscard(false);
    idempotencyKeyRef.current =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }, [revokeAllPreviews]);

  const handleRequestClose = useCallback(() => {
    if (isSubmitting) return;
    if (hasUnsavedContent && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    resetFormState();
    onClose();
  }, [isSubmitting, hasUnsavedContent, confirmDiscard, resetFormState, onClose]);

  const handleFileSelection = (e: React.ChangeEvent<HTMLInputElement>) => {
    setAttachmentError(null);
    const files = Array.from(e.target.files || []);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
    if (files.length === 0) return;

    const { addedItems, errorMessage } = processAttachmentSelections({
      existingItems: attachments,
      selectedFiles: files,
      createPreviewUrl: (file) => URL.createObjectURL(file),
    });

    if (errorMessage) {
      setAttachmentError(errorMessage);
    }

    if (addedItems.length > 0) {
      setAttachments((prev) => [...prev, ...addedItems]);
      setConfirmDiscard(false);
    }
  };

  const handlePreviewError = useCallback((localId: string) => {
    setAttachments((prev) =>
      prev.map((item) =>
        item.localId === localId ? { ...item, previewError: true } : item
      )
    );
    setAttachmentError(
      "This file couldn't be previewed. Choose a valid image file."
    );
  }, []);

  const handleRemoveAttachment = (localId: string) => {
    if (isSubmitting) return;
    setAttachmentError(null);
    setAttachments((prev) => {
      const target = prev.find((item) => item.localId === localId);
      if (target) {
        try {
          URL.revokeObjectURL(target.previewUrl);
        } catch {}
      }
      return prev.filter((item) => item.localId !== localId);
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current || isSubmitting) return;

    setSubmitError(null);
    setConfirmDiscard(false);

    if (!createdFeedbackId) {
      const errors = validateFeedbackForm({
        title,
        description,
        category,
        severity,
      });
      setFieldErrors(errors);
      if (Object.keys(errors).length > 0) {
        return;
      }
    }

    if (attachments.some((item) => item.previewError)) {
      setAttachmentError(
        "This file couldn't be previewed. Choose a valid image file."
      );
      return;
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);

    try {
      const result = await submitFeedbackWithAttachments({
        values: { title, description, category, severity },
        diagnostics,
        attachments,
        idempotencyKey: idempotencyKeyRef.current,
        existingFeedbackId: createdFeedbackId,
        onProgressLabel: (label) => {
          if (isMountedRef.current) setProgressLabel(label);
        },
        onAttachmentStatus: (localId, status, error) => {
          if (!isMountedRef.current) return;
          setAttachments((prev) =>
            prev.map((item) =>
              item.localId === localId ? { ...item, status, error } : item
            )
          );
        },
      });

      if (!isMountedRef.current) {
        return;
      }

      if (result.feedbackId) {
        setCreatedFeedbackId(result.feedbackId);
      }

      if (result.outcome === "full_success") {
        setSubmissionState("full_success");
        onToast?.(
          result.uploadedCount > 0
            ? `Feedback submitted with ${result.uploadedCount} screenshot(s)`
            : "Feedback submitted — thank you!"
        );
        resetFormState();
        onClose();
        return;
      }

      if (result.outcome === "partial_success") {
        setSubmissionState("partial_success");
        setSubmitError(
          result.errorMessage ||
            "Feedback report saved, but some screenshots failed to upload."
        );
        return;
      }

      setSubmitError(
        result.errorMessage || "Unable to submit feedback. Please try again."
      );
    } finally {
      isSubmittingRef.current = false;
      if (isMountedRef.current) {
        setIsSubmitting(false);
        setProgressLabel(null);
      }
    }
  };

  const totalAttachmentBytes = attachments.reduce(
    (sum, item) => sum + item.file.size,
    0
  );

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) handleRequestClose();
      }}
    >
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border/70 bg-muted/60 text-foreground">
              <Icon name="flag" size={14} />
            </span>
            <DialogTitle className="text-lg font-semibold tracking-tight">
              Beta Feedback
            </DialogTitle>
            <span className="ml-auto mr-6 rounded-full border border-border/70 bg-muted/50 px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
              v{appVersion}
            </span>
          </div>
          <DialogDescription className="text-xs text-muted-foreground">
            Report bugs, UX friction, or ideas directly to the DevVault team.
          </DialogDescription>
        </DialogHeader>

        {confirmDiscard && (
          <div
            role="alert"
            className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-foreground"
          >
            <p className="font-medium">Discard unsaved feedback?</p>
            <p className="mt-0.5 text-muted-foreground">
              Your title, description, and selected screenshots will be cleared.
            </p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  resetFormState();
                  onClose();
                }}
                className="rounded-md bg-destructive px-2.5 py-1 text-xs font-medium text-destructive-foreground hover:opacity-90"
              >
                Discard & Close
              </button>
              <button
                type="button"
                onClick={() => setConfirmDiscard(false)}
                className="rounded-md border border-border px-2.5 py-1 text-xs font-medium hover:bg-muted"
              >
                Keep Editing
              </button>
            </div>
          </div>
        )}

        {!diagnostics.isOnline && (
          <div
            role="status"
            className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-foreground"
          >
            You appear to be offline. Feedback and screenshots require an active
            connection.
          </div>
        )}

        {submissionState === "partial_success" && (
          <div
            role="alert"
            className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-foreground"
          >
            <p className="font-medium">
              Feedback report saved, but screenshot upload was incomplete.
            </p>
            <p className="mt-0.5 text-muted-foreground">
              Your report has already been recorded. Retry failed screenshots below
              or close without creating a duplicate report.
            </p>
          </div>
        )}

        {submitError && submissionState !== "partial_success" && (
          <div
            role="alert"
            className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {submitError}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4 min-w-0">
          {/* Category & Severity */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="beta-feedback-category"
                className="block text-xs font-medium text-foreground mb-1"
              >
                Category
              </label>
              <select
                id="beta-feedback-category"
                value={category}
                disabled={isSubmitting || Boolean(createdFeedbackId)}
                onChange={(e) => {
                  setCategory(e.target.value as FeedbackCategory);
                  setConfirmDiscard(false);
                }}
                className="w-full rounded-md border border-border bg-background px-2.5 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60"
              >
                {CATEGORY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="beta-feedback-severity"
                className="block text-xs font-medium text-foreground mb-1"
              >
                Severity
              </label>
              <select
                id="beta-feedback-severity"
                value={severity}
                disabled={isSubmitting || Boolean(createdFeedbackId)}
                onChange={(e) => {
                  setSeverity(e.target.value as FeedbackSeverity);
                  setConfirmDiscard(false);
                }}
                className="w-full rounded-md border border-border bg-background px-2.5 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60"
              >
                {SEVERITY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Title */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label
                htmlFor="beta-feedback-title"
                className="block text-xs font-medium text-foreground"
              >
                Title
              </label>
              <span className="font-mono text-[10px] text-muted-foreground">
                {title.trim().length}/160
              </span>
            </div>
            <input
              id="beta-feedback-title"
              type="text"
              maxLength={160}
              required
              aria-invalid={Boolean(fieldErrors.title)}
              aria-describedby={
                fieldErrors.title ? "beta-feedback-title-error" : undefined
              }
              disabled={isSubmitting || Boolean(createdFeedbackId)}
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                setFieldErrors((prev) => ({ ...prev, title: undefined }));
                setConfirmDiscard(false);
              }}
              placeholder="Short summary of the issue or suggestion"
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60"
            />
            {fieldErrors.title && (
              <p
                id="beta-feedback-title-error"
                role="alert"
                className="mt-1 text-xs text-destructive"
              >
                {fieldErrors.title}
              </p>
            )}
          </div>

          {/* Description */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label
                htmlFor="beta-feedback-description"
                className="block text-xs font-medium text-foreground"
              >
                Description
              </label>
              <span className="font-mono text-[10px] text-muted-foreground">
                {description.trim().length}/4000
              </span>
            </div>
            <textarea
              id="beta-feedback-description"
              rows={4}
              maxLength={4000}
              required
              aria-invalid={Boolean(fieldErrors.description)}
              aria-describedby={
                fieldErrors.description
                  ? "beta-feedback-description-error"
                  : undefined
              }
              disabled={isSubmitting || Boolean(createdFeedbackId)}
              value={description}
              onChange={(e) => {
                setDescription(e.target.value);
                setFieldErrors((prev) => ({ ...prev, description: undefined }));
                setConfirmDiscard(false);
              }}
              placeholder="Steps to reproduce, expected vs. actual behavior, or improvement details (min 10 characters)"
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60 resize-y"
            />
            {fieldErrors.description && (
              <p
                id="beta-feedback-description-error"
                role="alert"
                className="mt-1 text-xs text-destructive"
              >
                {fieldErrors.description}
              </p>
            )}
          </div>

          {/* Screenshots */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">
                Screenshots (optional, {attachments.length}/
                {MAX_FEEDBACK_ATTACHMENTS})
              </span>
              {attachments.length > 0 && (
                <span className="font-mono text-[11px] text-muted-foreground">
                  {formatBytes(totalAttachmentBytes)}
                </span>
              )}
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              disabled={
                isSubmitting ||
                attachments.length >= MAX_FEEDBACK_ATTACHMENTS ||
                submissionState === "partial_success"
              }
              onChange={handleFileSelection}
              aria-invalid={Boolean(attachmentError)}
              aria-describedby={
                attachmentError
                  ? "beta-feedback-attachment-error"
                  : "beta-feedback-attachment-help"
              }
              className="sr-only"
              id="beta-feedback-files"
            />

            {attachments.length < MAX_FEEDBACK_ATTACHMENTS &&
              submissionState !== "partial_success" && (
                <label
                  htmlFor="beta-feedback-files"
                  className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground"
                >
                  <Icon name="upload" size={14} />
                  <span id="beta-feedback-attachment-help">
                    JPEG, PNG, or WebP. Maximum 4 MB per screenshot.
                  </span>
                </label>
              )}

            {attachmentError && (
              <div
                id="beta-feedback-attachment-error"
                role="alert"
                aria-live="polite"
                className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
              >
                <Icon name="alert-circle" size={14} className="mt-0.5 shrink-0" />
                <span>{attachmentError}</span>
              </div>
            )}

            {attachments.length > 0 && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {attachments.map((item) => (
                  <div
                    key={item.localId}
                    className="relative overflow-hidden rounded-lg border border-border bg-muted/30 p-1.5"
                  >
                    {item.previewError ? (
                      <div className="flex h-20 w-full flex-col items-center justify-center gap-1 rounded border border-destructive/30 bg-destructive/5 px-2 text-center text-destructive">
                        <Icon name="alert-circle" size={16} />
                        <span className="text-[10px] font-medium leading-tight">
                          Couldn&apos;t preview image
                        </span>
                      </div>
                    ) : (
                      <img
                        src={item.previewUrl}
                        alt={item.file.name}
                        onError={() => handlePreviewError(item.localId)}
                        className="h-20 w-full rounded object-cover"
                      />
                    )}
                    <div className="mt-1 flex items-center justify-between gap-1 text-[11px]">
                      <span className="truncate text-foreground" title={item.file.name}>
                        {item.file.name}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                        {formatBytes(item.file.size)}
                      </span>
                    </div>
                    {item.status === "uploading" && (
                      <p className="mt-0.5 text-[10px] text-amber-600 dark:text-amber-400">
                        Uploading...
                      </p>
                    )}
                    {item.status === "uploaded" && (
                      <p className="mt-0.5 text-[10px] text-emerald-600 dark:text-emerald-400">
                        Uploaded
                      </p>
                    )}
                    {item.status === "failed" && (
                      <p className="mt-0.5 text-[10px] text-destructive truncate" title={item.error}>
                        Failed: {item.error || "Retry"}
                      </p>
                    )}
                    {!isSubmitting && item.status !== "uploaded" && (
                      <button
                        type="button"
                        onClick={() => handleRemoveAttachment(item.localId)}
                        aria-label={`Remove ${item.file.name}`}
                        className="absolute right-2 top-2 rounded-full bg-background/90 p-1 text-foreground shadow hover:bg-destructive hover:text-destructive-foreground"
                      >
                        <Icon name="x" size={12} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Privacy-Conscious Diagnostics Disclosure */}
          <div className="rounded-lg border border-border/70 bg-muted/25 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-muted-foreground">
                Safe diagnostics included (no cookies, tokens, localStorage, or
                saved links).
              </span>
              <button
                type="button"
                onClick={() => setShowDiagnostics((v) => !v)}
                className="shrink-0 text-[11px] font-medium text-foreground underline underline-offset-2 hover:opacity-80"
              >
                {showDiagnostics ? "Hide preview" : "Preview"}
              </button>
            </div>
            {showDiagnostics && (
              <pre className="mt-2 max-h-36 overflow-x-auto rounded border border-border/60 bg-background p-2 font-mono text-[10px] text-muted-foreground">
                {JSON.stringify(diagnostics, null, 2)}
              </pre>
            )}
          </div>

          {/* Footer Actions */}
          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            {progressLabel && (
              <span className="mr-auto text-xs text-muted-foreground">
                {progressLabel}
              </span>
            )}
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => {
                if (submissionState === "partial_success") {
                  resetFormState();
                  onClose();
                } else {
                  handleRequestClose();
                }
              }}
              className="rounded-md border border-border px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
            >
              {submissionState === "partial_success" ? "Close" : "Cancel"}
            </button>
            <button
              type="submit"
              disabled={isSubmitting || !diagnostics.isOnline}
              className="rounded-md bg-foreground px-3.5 py-1.5 text-xs font-medium text-background hover:opacity-90 disabled:opacity-50"
            >
              {isSubmitting
                ? "Submitting..."
                : submissionState === "partial_success"
                ? "Retry Failed Screenshots"
                : "Submit Feedback"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
