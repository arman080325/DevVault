import { INITIAL_COLLECTIONS, type CollectionItem, type FigmaResource } from "@/data/figmaResources";

/** The server sends at most this many links at once, so beyond it only its own count is right. */
const MAX_LOADED_LINKS = 1000;

const key = (name?: string) => (name || "").trim().toLowerCase();

/** Each collection with the number of links that are really in it. */
export function withLinkCounts(
  collections: CollectionItem[],
  resources: FigmaResource[]
): CollectionItem[] {
  if (resources.length >= MAX_LOADED_LINKS) return collections;
  const counts = new Map<string, number>();
  for (const resource of resources) {
    const name = key(resource.collection);
    if (name) counts.set(name, (counts.get(name) || 0) + 1);
  }
  return collections.map((collection) => ({
    ...collection,
    count: counts.get(key(collection.name)) || 0,
  }));
}

/** Names to start from, shown with 0 until someone has a collection of their own. */
export const STARTER_COLLECTIONS: CollectionItem[] = INITIAL_COLLECTIONS.slice(0, 3).map(
  (collection) => ({ ...collection, count: 0 })
);

export interface VaultGlance {
  saved: number;
  waiting: number;
  explored: number;
  note: string;
}

/** The numbers in "At a glance" on Home, all taken from the links themselves. */
export function getVaultGlance(resources: FigmaResource[], now: Date = new Date()): VaultGlance {
  const saved = resources.length;
  const explored = resources.filter((resource) => resource.status === "Completed").length;
  const waiting = saved - explored;
  const addedThisMonth = resources.filter((resource) => {
    if (!resource.createdAt) return false;
    const added = new Date(resource.createdAt);
    return added.getFullYear() === now.getFullYear() && added.getMonth() === now.getMonth();
  }).length;

  let note = "Nothing new this month yet.";
  if (saved === 0) note = "Save your first link and it will show up here.";
  else if (addedThisMonth > 0) {
    note = `${addedThisMonth} ${addedThisMonth === 1 ? "link" : "links"} added this month.`;
  } else if (waiting === 0) note = "You’ve explored everything you saved.";

  return { saved, waiting, explored, note };
}
