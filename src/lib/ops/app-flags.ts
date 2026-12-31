/**
 * Features of the app that an administrator can switch from Operations.
 *
 * A feature with no row in `feature_flags` is on for everyone, and stays on when the
 * flags cannot be loaded. Add an entry here only together with the code that reads it.
 */
export const APP_FLAGS = [
  {
    id: "beta_feedback",
    name: "Beta feedback button",
    effect: "Hides the feedback button in the sidebar. Reports already sent stay.",
  },
  {
    id: "saved_views",
    name: "Saved views",
    effect: "Hides the saved views menu and the Save view button. Saved views are kept.",
  },
] as const;

export type AppFlagId = (typeof APP_FLAGS)[number]["id"];
