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
  addSavedCategory,
  builtInCategoryNamed,
  cleanCustomCategory,
  FEEDBACK_CATEGORIES,
  FEEDBACK_CATEGORY_LABELS,
  MAX_CUSTOM_CATEGORY,
  readSavedCategories,
  writeSavedCategories,
} from "@/lib/beta/feedback-categories";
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
  /** Remembers the categories this person names themselves. */
  userId?: string | null;
  onToast?: (message: string) => void;
}

const SEVERITY_OPTIONS: Array<{ value: FeedbackSeverity; label: string }> = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "critical", label: "Urgent" },
];

export function BetaFeedbackModal({
  isOpen,
  onClose,
  appVersion,
  routeContext,
  syncStatus,
  userId,
  onToast,
}: BetaFeedbackModalProps) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState<FeedbackCategory>("bug");
  const [customCategory, setCustomCategory] = useState("");
  const [savedCategories, setSavedCategories] = useState(() => readSavedCategories(userId));
  const [isAddingCategory, setIsAddingCategory] = useState(false);
  const [draftCategory, setDraftCategory] = useState("");
  const [severity, setSeverity] = useState<FeedbackSeverity>("medium");
  const [fieldErrors, setFieldErrors] = useState<FeedbackFormErrors>({});

  const [attachments, setAttachments] = useState<FeedbackAttachmentItem[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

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
    setCustomCategory("");
    setIsAddingCategory(false);
    setDraftCategory("");
    setSeverity("medium");
    setFieldErrors({});
    setAttachments([]);
    setAttachmentError(null);
    setIsDragging(false);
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

  const addFiles = useCallback((files: File[]) => {
    if (files.length === 0) return;
    setAttachmentError(null);
    const { addedItems, errorMessage } = processAttachmentSelections({
      existingItems: attachmentsRef.current,
      selectedFiles: files,
      createPreviewUrl: (file) => URL.createObjectURL(file),
    });
    if (errorMessage) setAttachmentError(errorMessage);
    if (addedItems.length > 0) {
      attachmentsRef.current = [...attachmentsRef.current, ...addedItems];
      setAttachments(attachmentsRef.current);
      setConfirmDiscard(false);
    }
  }, []);

  const handleFileSelection = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    addFiles(files);
  };

  // A file dropped anywhere on the page is caught here. Without this the
  // browser would leave DevVault and open the picture.
  const acceptsFiles = !isSubmitting && submissionState !== "partial_success";
  useEffect(() => {
    if (!isOpen) return;
    const hasFiles = (event: DragEvent) =>
      Array.from(event.dataTransfer?.types ?? []).includes("Files");
    const onOver = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = acceptsFiles ? "copy" : "none";
      setIsDragging(acceptsFiles);
    };
    const onLeave = (event: DragEvent) => {
      if (!event.relatedTarget) setIsDragging(false);
    };
    const onDrop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setIsDragging(false);
      if (acceptsFiles) addFiles(Array.from(event.dataTransfer?.files ?? []));
    };
    window.addEventListener("dragover", onOver);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [isOpen, acceptsFiles, addFiles]);

  const chooseCategory = (next: FeedbackCategory, own = "") => {
    setCategory(next);
    setCustomCategory(own);
    setIsAddingCategory(false);
    setDraftCategory("");
    setFieldErrors((prev) => ({ ...prev, category: undefined }));
    setConfirmDiscard(false);
  };

  /** Turns what they typed into a category. Returns null when it is too short. */
  const addDraftCategory = (): { category: FeedbackCategory; customCategory: string } | null => {
    const name = cleanCustomCategory(draftCategory);
    if (name.length < 2) {
      setFieldErrors((prev) => ({ ...prev, category: "Use at least 2 characters for your category." }));
      return null;
    }
    const builtIn = builtInCategoryNamed(name);
    if (builtIn) {
      chooseCategory(builtIn);
      return { category: builtIn, customCategory: "" };
    }
    setSavedCategories(writeSavedCategories(userId, addSavedCategory(savedCategories, name)));
    chooseCategory("other", name);
    // The field they typed in is gone now, so the keyboard moves to the new choice
    requestAnimationFrame(() =>
      document.querySelector<HTMLInputElement>('input[name="beta-feedback-category"]:checked')?.focus()
    );
    return { category: "other", customCategory: name };
  };

  const forgetCategory = (name: string) => {
    setSavedCategories(writeSavedCategories(userId, savedCategories.filter((other) => other !== name)));
    if (customCategory === name) chooseCategory("bug");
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

    let chosen = { category, customCategory };
    if (!createdFeedbackId) {
      // They may press Send without pressing Add first
      if (isAddingCategory && draftCategory.trim()) {
        const added = addDraftCategory();
        if (!added) return;
        chosen = added;
      }
      const errors = validateFeedbackForm({
        title,
        description,
        category: chosen.category,
        severity,
      });
      setFieldErrors(errors);
      if (Object.keys(errors).length > 0) {
        document.getElementById(`beta-feedback-${errors.title ? "title" : "description"}`)?.focus();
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
        values: {
          title,
          description,
          category: chosen.category,
          customCategory: chosen.customCategory || undefined,
          severity,
        },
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
            ? `Thank you! Your feedback and ${result.uploadedCount === 1 ? "screenshot are" : `${result.uploadedCount} screenshots are`} sent`
            : "Thank you! Your feedback is sent"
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

  const isLocked = isSubmitting || Boolean(createdFeedbackId);
  const canAttach =
    !isSubmitting &&
    attachments.length < MAX_FEEDBACK_ATTACHMENTS &&
    submissionState !== "partial_success";

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) handleRequestClose();
      }}
    >
      <DialogContent className="feedback-dialog max-w-lg bg-background text-foreground">
        <DialogHeader>
          <DialogTitle className="feedback-heading">Send feedback</DialogTitle>
          <DialogDescription className="feedback-lead">
            Tell us what went wrong or what would make DevVault better. We read every one.
          </DialogDescription>
        </DialogHeader>

        {confirmDiscard && (
          <div role="alert" className="feedback-notice">
            <p>Discard unsaved feedback?</p>
            <small>What you wrote and the screenshots you added will be cleared.</small>
            <div className="feedback-notice-actions">
              <button
                type="button"
                className="feedback-button"
                onClick={() => {
                  resetFormState();
                  onClose();
                }}
              >
                Discard
              </button>
              <button
                type="button"
                className="feedback-button is-primary"
                onClick={() => setConfirmDiscard(false)}
              >
                Keep writing
              </button>
            </div>
          </div>
        )}

        {!diagnostics.isOnline && (
          <div role="status" className="feedback-notice">
            <p>You’re offline</p>
            <small>Connect to the internet to send your feedback.</small>
          </div>
        )}

        {submissionState === "partial_success" && (
          <div role="alert" className="feedback-notice">
            <p>Your feedback is sent, but not every screenshot made it.</p>
            <small>Try those again, or close this. Your feedback won’t be sent twice.</small>
          </div>
        )}

        {submitError && submissionState !== "partial_success" && (
          <div role="alert" className="feedback-error-box bg-destructive/10 text-destructive">
            <Icon name="alert-circle" size={15} />
            <span>{submitError}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="feedback-form" noValidate>
          <fieldset disabled={isLocked}>
            <legend>What is it about?</legend>
            <div className="feedback-chips">
              {FEEDBACK_CATEGORIES.map((id) => (
                <label key={id} className="feedback-chip">
                  <input
                    type="radio"
                    name="beta-feedback-category"
                    value={id}
                    checked={category === id && !customCategory}
                    onChange={() => chooseCategory(id)}
                  />
                  <span>{FEEDBACK_CATEGORY_LABELS[id]}</span>
                </label>
              ))}
              {savedCategories.map((name) => (
                <span key={name} className="feedback-chip-saved">
                  <label className="feedback-chip">
                    <input
                      type="radio"
                      name="beta-feedback-category"
                      value={`own:${name}`}
                      checked={customCategory === name}
                      onChange={() => chooseCategory("other", name)}
                    />
                    <span>{name}</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => forgetCategory(name)}
                    aria-label={`Remove the category ${name}`}
                  >
                    <Icon name="x" size={12} />
                  </button>
                </span>
              ))}
              {!isAddingCategory && (
                <button
                  type="button"
                  className="feedback-chip-add"
                  onClick={() => {
                    setIsAddingCategory(true);
                    setConfirmDiscard(false);
                  }}
                >
                  <Icon name="plus" size={13} />
                  Your own
                </button>
              )}
            </div>
            {isAddingCategory && (
              <div className="feedback-own">
                <input
                  type="text"
                  autoFocus
                  value={draftCategory}
                  maxLength={MAX_CUSTOM_CATEGORY}
                  placeholder="Name your category"
                  aria-label="Name your category"
                  aria-invalid={Boolean(fieldErrors.category)}
                  aria-describedby={fieldErrors.category ? "beta-feedback-category-error" : undefined}
                  onChange={(e) => {
                    setDraftCategory(e.target.value);
                    setFieldErrors((prev) => ({ ...prev, category: undefined }));
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addDraftCategory();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      setIsAddingCategory(false);
                      setDraftCategory("");
                    }
                  }}
                />
                <button type="button" className="feedback-button" onClick={addDraftCategory}>
                  Add
                </button>
              </div>
            )}
            {fieldErrors.category && (
              <p id="beta-feedback-category-error" role="alert" className="feedback-field-error">
                {fieldErrors.category}
              </p>
            )}
          </fieldset>

          <fieldset disabled={isLocked}>
            <legend>How much does it get in your way?</legend>
            <div className="feedback-segments">
              {SEVERITY_OPTIONS.map((opt) => (
                <label key={opt.value}>
                  <input
                    type="radio"
                    name="beta-feedback-severity"
                    value={opt.value}
                    checked={severity === opt.value}
                    onChange={() => {
                      setSeverity(opt.value);
                      setConfirmDiscard(false);
                    }}
                  />
                  <span>{opt.label}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="feedback-group">
            <div className="feedback-line">
              <label htmlFor="beta-feedback-title">In a few words</label>
              <input
                id="beta-feedback-title"
                type="text"
                maxLength={160}
                required
                aria-invalid={Boolean(fieldErrors.title)}
                aria-describedby={fieldErrors.title ? "beta-feedback-title-error" : undefined}
                disabled={isLocked}
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  setFieldErrors((prev) => ({ ...prev, title: undefined }));
                  setConfirmDiscard(false);
                }}
                placeholder="The save button doesn’t react"
              />
            </div>
            <div className="feedback-line">
              <label htmlFor="beta-feedback-description">What happened?</label>
              <textarea
                id="beta-feedback-description"
                rows={4}
                maxLength={4000}
                required
                aria-invalid={Boolean(fieldErrors.description)}
                aria-describedby={
                  fieldErrors.description ? "beta-feedback-description-error" : undefined
                }
                disabled={isLocked}
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value);
                  setFieldErrors((prev) => ({ ...prev, description: undefined }));
                  setConfirmDiscard(false);
                }}
                placeholder="What you did, what you expected and what you saw instead"
              />
              {description.length > 3600 && (
                <small className="feedback-count">{4000 - description.length} characters left</small>
              )}
            </div>
          </div>
          {fieldErrors.title && (
            <p id="beta-feedback-title-error" role="alert" className="feedback-field-error">
              {fieldErrors.title}
            </p>
          )}
          {fieldErrors.description && (
            <p id="beta-feedback-description-error" role="alert" className="feedback-field-error">
              {fieldErrors.description}
            </p>
          )}

          <div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              disabled={!canAttach}
              onChange={handleFileSelection}
              aria-invalid={Boolean(attachmentError)}
              aria-describedby={
                attachmentError ? "beta-feedback-attachment-error" : "beta-feedback-attachment-help"
              }
              className="feedback-file-input sr-only"
              id="beta-feedback-files"
            />

            {canAttach && (
              <label
                htmlFor="beta-feedback-files"
                className="feedback-drop"
                data-dragging={isDragging || undefined}
              >
                <Icon name="upload" size={16} />
                <span>
                  <b>{isDragging ? "Drop to add" : "Add screenshots"}</b>
                  <small id="beta-feedback-attachment-help">
                    Drag them here or choose up to {MAX_FEEDBACK_ATTACHMENTS}. Maximum 4 MB per screenshot.
                  </small>
                </span>
              </label>
            )}

            {attachmentError && (
              <div
                id="beta-feedback-attachment-error"
                role="alert"
                aria-live="polite"
                className="feedback-error-box bg-destructive/10 text-destructive"
              >
                <Icon name="alert-circle" size={15} />
                <span>{attachmentError}</span>
              </div>
            )}

            {attachments.length > 0 && (
              <ul className="feedback-shots">
                {attachments.map((item) => (
                  <li key={item.localId} data-status={item.status}>
                    {item.previewError ? (
                      <div className="feedback-shot-broken">
                        <Icon name="alert-circle" size={16} />
                        <span>Couldn&apos;t preview image</span>
                      </div>
                    ) : (
                      <img
                        src={item.previewUrl}
                        alt={item.file.name}
                        onError={() => handlePreviewError(item.localId)}
                      />
                    )}
                    <span className="feedback-shot-name" title={item.error || item.file.name}>
                      {item.status === "uploading"
                        ? "Uploading…"
                        : item.status === "uploaded"
                          ? "Uploaded"
                          : item.status === "failed"
                            ? "Didn’t upload"
                            : item.file.name}
                    </span>
                    {!isSubmitting && item.status !== "uploaded" && (
                      <button
                        type="button"
                        onClick={() => handleRemoveAttachment(item.localId)}
                        aria-label={`Remove ${item.file.name}`}
                      >
                        <Icon name="x" size={13} />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="feedback-footer">
            <p aria-live="polite">
              {progressLabel ??
                "We also send your browser, screen size and the page you were on. Never your links."}
            </p>
            <div>
              <button
                type="button"
                className="feedback-button"
                disabled={isSubmitting}
                onClick={() => {
                  if (submissionState === "partial_success") {
                    resetFormState();
                    onClose();
                  } else {
                    handleRequestClose();
                  }
                }}
              >
                {submissionState === "partial_success" ? "Close" : "Cancel"}
              </button>
              <button
                type="submit"
                className="feedback-button is-primary"
                disabled={isSubmitting || !diagnostics.isOnline}
              >
                {isSubmitting
                  ? "Sending…"
                  : submissionState === "partial_success"
                    ? "Try again"
                    : "Send"}
              </button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
