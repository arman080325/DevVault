/**
 * DevVault — Client-Side Beta Feedback Helpers & Submission Workflow
 *
 * Handles `/api/beta/status` eligibility checks (fail-closed), privacy-safe
 * diagnostics collection, client-side attachment pre-validation, and
 * idempotent feedback + parallel screenshot upload orchestration.
 */

import { FEEDBACK_CATEGORIES, type FeedbackCategory } from "@/lib/beta/feedback-categories";
import {
  ALLOWED_ATTACHMENT_MIME_TYPES,
  FEEDBACK_SEVERITIES,
  MAX_FEEDBACK_ATTACHMENT_SIZE,
  MAX_FEEDBACK_ATTACHMENTS,
  type AllowedAttachmentMime,
} from "@/lib/beta/feedback-validation";

export type { FeedbackCategory };
export type FeedbackSeverity = (typeof FEEDBACK_SEVERITIES)[number];

export interface BetaEligibilityState {
  isBetaTester: boolean;
  status: "invited" | "active" | "revoked" | null;
  isAdmin: boolean;
}

export interface SafeFeedbackDiagnostics {
  appVersion: string;
  routeContext: string;
  viewport: string;
  browserInfo: string;
  isOnline: boolean;
  syncStatus: "synced" | "local" | "syncing" | "error" | "offline";
}

export interface FeedbackFormValues {
  title: string;
  description: string;
  category: FeedbackCategory;
  /** The person's own words, only together with the category "other". */
  customCategory?: string;
  severity: FeedbackSeverity;
}

export interface FeedbackFormErrors {
  title?: string;
  description?: string;
  category?: string;
  severity?: string;
}

export interface FeedbackAttachmentItem {
  localId: string;
  file: File;
  previewUrl: string;
  status: "pending" | "uploading" | "uploaded" | "failed";
  error?: string;
  previewError?: boolean;
}

export interface SubmitFeedbackResult {
  outcome: "full_success" | "partial_success" | "error";
  feedbackId: string | null;
  deduplicated: boolean;
  uploadedCount: number;
  failedAttachments: Array<{ localId: string; fileName: string; message: string }>;
  errorMessage?: string;
  errorCode?: string;
}

export function canUserAccessBetaFeedback(
  eligibility: BetaEligibilityState | null | undefined
): boolean {
  if (!eligibility) return false;
  return Boolean(eligibility.isBetaTester || eligibility.isAdmin);
}

export async function fetchBetaEligibility(
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal
): Promise<BetaEligibilityState> {
  try {
    const res = await fetchImpl("/api/beta/status", {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      signal,
    });
    if (!res.ok) {
      return { isBetaTester: false, status: null, isAdmin: false };
    }
    const data = (await res.json()) as Partial<BetaEligibilityState>;
    return {
      isBetaTester: data.isBetaTester === true,
      status: data.status ?? null,
      isAdmin: data.isAdmin === true,
    };
  } catch {
    return { isBetaTester: false, status: null, isAdmin: false };
  }
}

export function summarizeBrowserAgent(userAgent: string): string {
  const ua = (userAgent || "").trim();
  if (!ua) return "Unknown browser";
  if (/Edg\/([\d.]+)/.test(ua)) {
    const m = ua.match(/Edg\/([\d.]+)/);
    return `Edge ${m?.[1] || ""}`.trim();
  }
  if (/Chrome\/([\d.]+)/.test(ua) && !/Chromium/.test(ua)) {
    const m = ua.match(/Chrome\/([\d.]+)/);
    return `Chrome ${m?.[1] || ""}`.trim();
  }
  if (/Firefox\/([\d.]+)/.test(ua)) {
    const m = ua.match(/Firefox\/([\d.]+)/);
    return `Firefox ${m?.[1] || ""}`.trim();
  }
  if (/Version\/([\d.]+).*Safari/.test(ua)) {
    const m = ua.match(/Version\/([\d.]+)/);
    return `Safari ${m?.[1] || ""}`.trim();
  }
  return ua.slice(0, 64);
}

export function collectSafeDiagnostics(params: {
  appVersion: string;
  routeContext: string;
  syncStatus: SafeFeedbackDiagnostics["syncStatus"];
  win?: { innerWidth?: number; innerHeight?: number };
  nav?: { userAgent?: string; onLine?: boolean };
}): SafeFeedbackDiagnostics {
  const w =
    params.win ??
    (typeof window !== "undefined"
      ? { innerWidth: window.innerWidth, innerHeight: window.innerHeight }
      : { innerWidth: 0, innerHeight: 0 });
  const n =
    params.nav ??
    (typeof navigator !== "undefined"
      ? { userAgent: navigator.userAgent, onLine: navigator.onLine }
      : { userAgent: "", onLine: true });

  const width = Math.max(0, Math.round(w.innerWidth || 0));
  const height = Math.max(0, Math.round(w.innerHeight || 0));
  const cleanRoute = (params.routeContext || "/").split(/[?#]/)[0] || "/";

  return {
    appVersion: params.appVersion,
    routeContext: cleanRoute.startsWith("/") ? cleanRoute : `/${cleanRoute}`,
    viewport: `${width}x${height}`,
    browserInfo: summarizeBrowserAgent(n.userAgent || ""),
    isOnline: n.onLine !== false,
    syncStatus: params.syncStatus,
  };
}

export function validateFeedbackForm(
  values: FeedbackFormValues
): FeedbackFormErrors {
  const errors: FeedbackFormErrors = {};
  const title = values.title.trim();
  const description = values.description.trim();

  if (title.length < 3) {
    errors.title = "Title must be at least 3 characters.";
  } else if (title.length > 160) {
    errors.title = "Title must be 160 characters or fewer.";
  }

  if (description.length < 10) {
    errors.description = "Description must be at least 10 characters.";
  } else if (description.length > 4000) {
    errors.description = "Description must be 4000 characters or fewer.";
  }

  if (!FEEDBACK_CATEGORIES.includes(values.category)) {
    errors.category = "Please choose a valid category.";
  }

  if (!FEEDBACK_SEVERITIES.includes(values.severity)) {
    errors.severity = "Please choose a valid severity.";
  }

  return errors;
}

export function validateClientAttachmentFile(
  file: { name?: string; size: number; type: string },
  currentCount: number
): { valid: true } | { valid: false; message: string } {
  if (currentCount >= MAX_FEEDBACK_ATTACHMENTS) {
    return {
      valid: false,
      message: `You can attach up to ${MAX_FEEDBACK_ATTACHMENTS} screenshots per report.`,
    };
  }

  if (!file || file.size <= 0) {
    return {
      valid: false,
      message: "This file is empty. Choose a valid image file.",
    };
  }

  if (file.size > MAX_FEEDBACK_ATTACHMENT_SIZE) {
    return {
      valid: false,
      message: "This image is too large. Maximum file size is 4 MB.",
    };
  }

  const mime = (file.type || "").toLowerCase();
  if (!ALLOWED_ATTACHMENT_MIME_TYPES.includes(mime as AllowedAttachmentMime)) {
    return {
      valid: false,
      message:
        "This file type isn't supported. Choose a JPEG, PNG, or WebP image.",
    };
  }

  return { valid: true };
}

function getAttachmentFingerprint(file: {
  name?: string;
  size: number;
  type: string;
  lastModified?: number;
}): string {
  return `${file.name || ""}:${file.size}:${(file.type || "").toLowerCase()}:${file.lastModified ?? 0}`;
}

export function processAttachmentSelections<T extends File | { name?: string; size: number; type: string; lastModified?: number }>(params: {
  existingItems: FeedbackAttachmentItem[];
  selectedFiles: T[];
  createPreviewUrl: (file: T) => string;
  now?: () => number;
  randomId?: () => string;
}): {
  addedItems: FeedbackAttachmentItem[];
  errorMessage: string | null;
} {
  const {
    existingItems,
    selectedFiles,
    createPreviewUrl,
    now = () => Date.now(),
    randomId = () => Math.random().toString(16).slice(2),
  } = params;

  const seenFingerprints = new Set(
    existingItems.map((item) => getAttachmentFingerprint(item.file))
  );
  const addedItems: FeedbackAttachmentItem[] = [];
  let count = existingItems.length;
  let errorMessage: string | null = null;

  for (const file of selectedFiles) {
    const fingerprint = getAttachmentFingerprint(file);
    if (seenFingerprints.has(fingerprint)) {
      errorMessage = "This image is already attached.";
      continue;
    }

    const check = validateClientAttachmentFile(file, count);
    if (!check.valid) {
      errorMessage = check.message;
      continue;
    }

    seenFingerprints.add(fingerprint);
    addedItems.push({
      localId: `${now()}-${randomId()}`,
      file: file as File,
      previewUrl: createPreviewUrl(file),
      status: "pending",
    });
    count++;
  }

  return { addedItems, errorMessage };
}

export async function submitFeedbackWithAttachments(params: {
  values: FeedbackFormValues;
  diagnostics: SafeFeedbackDiagnostics;
  attachments: FeedbackAttachmentItem[];
  idempotencyKey: string;
  existingFeedbackId?: string | null;
  onAttachmentStatus?: (
    localId: string,
    status: FeedbackAttachmentItem["status"],
    error?: string
  ) => void;
  onProgressLabel?: (label: string) => void;
  fetchImpl?: typeof fetch;
}): Promise<SubmitFeedbackResult> {
  const fetchFn = params.fetchImpl ?? fetch;
  let feedbackId = params.existingFeedbackId ?? null;
  let deduplicated = false;

  // Step 1: Create feedback record only if not already created for this attempt
  if (!feedbackId) {
    params.onProgressLabel?.("Sending your feedback…");
    try {
      const res = await fetchFn("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          title: params.values.title.trim(),
          description: params.values.description.trim(),
          category: params.values.category,
          ...(params.values.customCategory
            ? { customCategory: params.values.customCategory }
            : {}),
          severity: params.values.severity,
          idempotencyKey: params.idempotencyKey,
          diagnostics: params.diagnostics,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.feedback?.id) {
        return {
          outcome: "error",
          feedbackId: null,
          deduplicated: false,
          uploadedCount: 0,
          failedAttachments: [],
          errorCode: data?.code || `HTTP_${res.status}`,
          errorMessage:
            data?.message ||
            "Unable to submit feedback right now. Please try again.",
        };
      }

      feedbackId = String(data.feedback.id);
      deduplicated = Boolean(data.deduplicated);
    } catch {
      return {
        outcome: "error",
        feedbackId: null,
        deduplicated: false,
        uploadedCount: 0,
        failedAttachments: [],
        errorCode: "NETWORK_ERROR",
        errorMessage:
          "Network error while submitting feedback. Your draft has been preserved.",
      };
    }
  }

  // Step 2: Upload pending or previously failed screenshots, all at the same time
  const toUpload = params.attachments.filter((a) => a.status !== "uploaded");
  let uploadedCount = params.attachments.filter(
    (a) => a.status === "uploaded"
  ).length;
  const failedAttachments: SubmitFeedbackResult["failedAttachments"] = [];

  if (toUpload.length > 0) {
    params.onProgressLabel?.(
      toUpload.length === 1
        ? "Uploading your screenshot…"
        : `Uploading ${toUpload.length} screenshots…`
    );
  }

  const uploadOne = async (item: FeedbackAttachmentItem) => {
    params.onAttachmentStatus?.(item.localId, "uploading");

    try {
      const formData = new FormData();
      formData.append("file", item.file, item.file.name);

      const uploadRes = await fetchFn(
        `/api/feedback/${encodeURIComponent(feedbackId)}/attachments`,
        {
          method: "POST",
          credentials: "same-origin",
          body: formData,
        }
      );

      const uploadData = await uploadRes.json().catch(() => ({}));
      if (!uploadRes.ok) {
        const msg =
          uploadData?.message ||
          `Screenshot upload failed (HTTP ${uploadRes.status}).`;
        params.onAttachmentStatus?.(item.localId, "failed", msg);
        failedAttachments.push({
          localId: item.localId,
          fileName: item.file.name,
          message: msg,
        });
      } else {
        params.onAttachmentStatus?.(item.localId, "uploaded");
        uploadedCount++;
      }
    } catch {
      const msg = "Network error while uploading screenshot.";
      params.onAttachmentStatus?.(item.localId, "failed", msg);
      failedAttachments.push({
        localId: item.localId,
        fileName: item.file.name,
        message: msg,
      });
    }
  };
  await Promise.all(toUpload.map(uploadOne));

  if (failedAttachments.length > 0) {
    return {
      outcome: "partial_success",
      feedbackId,
      deduplicated,
      uploadedCount,
      failedAttachments,
      errorMessage:
        "Feedback saved, but one or more screenshots failed to upload. You can retry failed uploads or close.",
    };
  }

  return {
    outcome: "full_success",
    feedbackId,
    deduplicated,
    uploadedCount,
    failedAttachments: [],
  };
}
