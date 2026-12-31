import { type NormalizedMetadata } from "./types";

/**
 * What the save form tells people after reading a link. The extractor's own warnings
 * are diagnostics (missing keys, HTTP codes), so they are never shown as they are.
 */
export function linkNotice(
  metadata: Pick<NormalizedMetadata, "extractionStatus" | "warnings">
): string | null {
  if (metadata.extractionStatus === "success") return null;
  if (metadata.warnings?.some((warning) => /\bprivate\b|not found/i.test(warning))) {
    return "This link may be private or no longer available. Check the details before you save.";
  }
  if (metadata.extractionStatus === "partial") {
    return "Some details couldn’t be found. Check them before you save.";
  }
  return "We couldn’t read this link’s details. You can add them yourself.";
}
