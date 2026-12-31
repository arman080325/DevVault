/** Google's "good" thresholds, measured at the 75th percentile of visits. */
export const SPEED_GOALS = [
  { id: "FCP", name: "First paint", goal: 1800, tip: "Send the first part of the page sooner" },
  { id: "LCP", name: "Main content", goal: 2500, tip: "Load the big picture and the background later" },
  { id: "INP", name: "Reaction to a tap", goal: 200, tip: "Do less work when someone taps" },
  { id: "CLS", name: "Layout shift", goal: 0.1, tip: "Reserve space for pictures before they load" },
] as const;

export type SpeedMetricId = (typeof SPEED_GOALS)[number]["id"];

/** Fewer visits than this say more about one person's connection than about the page. */
export const MIN_VISITS_FOR_SPEED = 5;

export function formatSpeed(metric: SpeedMetricId, value: number): string {
  if (metric === "CLS") return value.toFixed(2);
  if (metric === "INP") return `${Math.round(value)} ms`;
  return `${(value / 1000).toFixed(1)} s`;
}
