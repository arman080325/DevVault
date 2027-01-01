/** What a report can be about. The database accepts exactly these. */
export const FEEDBACK_CATEGORIES = [
  "bug",
  "ux",
  "feature",
  "performance",
  "account",
  "sync",
  "mobile",
  "content",
  "other",
] as const;

export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

export const FEEDBACK_CATEGORY_LABELS: Record<FeedbackCategory, string> = {
  bug: "Bug",
  ux: "Hard to use",
  feature: "New idea",
  performance: "Slow",
  account: "Sign-in & account",
  sync: "Saving & sync",
  mobile: "On my phone",
  content: "Wording",
  other: "Other",
};

export const MAX_CUSTOM_CATEGORY = 40;
const MAX_SAVED = 6;

/** The name to show: the person's own words when they wrote some. */
export function feedbackCategoryLabel(category: string, custom?: string | null): string {
  if (category === "other" && custom?.trim()) return custom.trim();
  return FEEDBACK_CATEGORY_LABELS[category as FeedbackCategory] ?? category;
}

export function cleanCustomCategory(value: string): string {
  return value
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_CUSTOM_CATEGORY)
    .trim();
}

const savedKey = (userId: string) => `devvault-feedback-categories-${userId}`;

/** Categories this person wrote before, kept in this browser only. */
export function readSavedCategories(userId: string | null | undefined): string[] {
  if (!userId) return [];
  try {
    const list: unknown = JSON.parse(localStorage.getItem(savedKey(userId)) ?? "[]");
    return Array.isArray(list)
      ? list
          .filter((name): name is string => typeof name === "string")
          .map(cleanCustomCategory)
          .filter((name) => name.length >= 2)
          .slice(0, MAX_SAVED)
      : [];
  } catch {
    return [];
  }
}

export function writeSavedCategories(userId: string | null | undefined, names: string[]): string[] {
  const next = names.slice(0, MAX_SAVED);
  if (userId) {
    try {
      localStorage.setItem(savedKey(userId), JSON.stringify(next));
    } catch {
      // It still works for this report.
    }
  }
  return next;
}

/** Newest first, without repeats or names that only copy a built-in one. */
export function addSavedCategory(names: string[], name: string): string[] {
  const clean = cleanCustomCategory(name);
  if (clean.length < 2) return names;
  return [clean, ...names.filter((other) => other.toLowerCase() !== clean.toLowerCase())].slice(0, MAX_SAVED);
}

export function builtInCategoryNamed(name: string): FeedbackCategory | null {
  const wanted = cleanCustomCategory(name).toLowerCase();
  return FEEDBACK_CATEGORIES.find((id) => FEEDBACK_CATEGORY_LABELS[id].toLowerCase() === wanted) ?? null;
}
