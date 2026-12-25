import type { TechName } from "./tech-logo";

export type NodeId = "app" | "pages" | "reader" | "safety" | "web" | "copy" | "queue" | "signin" | "vault";

export type EdgeId =
  | "app-pages"
  | "app-reader"
  | "reader-safety"
  | "safety-web"
  | "app-copy"
  | "app-queue"
  | "queue-vault"
  | "app-signin"
  | "app-vault";

export type PacketIcon = "link" | "page" | "key" | "check" | "search" | "rows" | "app";

/** What the small DevVault screen shows. */
export type ScreenId =
  | "library"
  | "paste"
  | "reading"
  | "filled"
  | "saving"
  | "saved"
  | "offline-form"
  | "waiting"
  | "searching"
  | "found"
  | "blank"
  | "shell"
  | "loading"
  | "copy";

export interface World {
  screen: ScreenId;
  /** The new link has reached the database. */
  inVault: boolean;
  /** The new link is on the waiting list. */
  queued: boolean;
  /** The browser has no connection. */
  offline: boolean;
}

export interface Hop {
  edge: EdgeId;
  label: string;
  icon: PacketIcon;
  /** Travels against the direction in which the edge is drawn. */
  back?: boolean;
}

export interface Step {
  title: string;
  text: string;
  hops: Hop[];
  tech: { logo: TechName; name: string; role: string };
  /** The scene while data is moving, and once it has arrived. */
  before: World;
  after: World;
}

export interface Story {
  id: "save" | "offline" | "search" | "open";
  name: string;
  steps: Step[];
}

/** Which nodes each edge joins, in drawing order. */
export const EDGE_ENDS: Record<EdgeId, [NodeId, NodeId]> = {
  "app-pages": ["app", "pages"],
  "app-reader": ["app", "reader"],
  "reader-safety": ["reader", "safety"],
  "safety-web": ["safety", "web"],
  "app-copy": ["app", "copy"],
  "app-queue": ["app", "queue"],
  "queue-vault": ["queue", "vault"],
  "app-signin": ["app", "signin"],
  "app-vault": ["app", "vault"],
};

const world = (screen: ScreenId, rest: Partial<World> = {}): World => ({
  screen,
  inVault: false,
  queued: false,
  offline: false,
  ...rest,
});

const TECH = {
  next: { logo: "nextjs", name: "Next.js", role: "runs the small DevVault server" },
  react: { logo: "react", name: "React", role: "draws everything you see on screen" },
  postgres: {
    logo: "postgresql",
    name: "PostgreSQL",
    role: "the database that holds your vault, hosted by Supabase",
  },
  auth: { logo: "supabase", name: "Supabase Auth", role: "handles accounts and passwords" },
  idb: { logo: "device", name: "IndexedDB", role: "storage built into your browser" },
  web: { logo: "globe", name: "The public web", role: "GitHub, YouTube, Instagram and ordinary pages" },
  guard: { logo: "shield", name: "Safe fetch", role: "DevVault’s own guard for opening links" },
} satisfies Record<string, Step["tech"]>;

export const STORIES: Story[] = [
  {
    id: "save",
    name: "Save a link",
    steps: [
      {
        title: "You paste a link",
        text: "A browser isn’t allowed to read other websites by itself, so DevVault passes the link to its own small server.",
        hops: [{ edge: "app-reader", label: "your link", icon: "link" }],
        tech: TECH.next,
        before: world("paste"),
        after: world("reading"),
      },
      {
        title: "The link is checked first",
        text: "Links that point into private networks are refused before anything is opened.",
        hops: [{ edge: "reader-safety", label: "your link", icon: "link" }],
        tech: TECH.guard,
        before: world("reading"),
        after: world("reading"),
      },
      {
        title: "The page is read",
        text: "DevVault opens the page and picks out its title, description and image.",
        hops: [
          { edge: "safety-web", label: "request", icon: "link" },
          { edge: "safety-web", label: "the page", icon: "page", back: true },
        ],
        tech: TECH.web,
        before: world("reading"),
        after: world("reading"),
      },
      {
        title: "The form fills itself in",
        text: "The details come back to your screen. You can change any of them before you save.",
        hops: [
          { edge: "reader-safety", label: "details", icon: "page", back: true },
          { edge: "app-reader", label: "title + image", icon: "page", back: true },
        ],
        tech: TECH.react,
        before: world("reading"),
        after: world("filled"),
      },
      {
        title: "You save it",
        text: "Your browser sends the link straight to your vault. The link, its tags and its shelf are saved together, or not at all.",
        hops: [{ edge: "app-vault", label: "link + tags", icon: "link" }],
        tech: TECH.postgres,
        before: world("saving"),
        after: world("saving", { inVault: true }),
      },
      {
        title: "It’s in your vault",
        text: "The database confirms, and your link appears at the top of your library.",
        hops: [{ edge: "app-vault", label: "saved", icon: "check", back: true }],
        tech: TECH.react,
        before: world("saving", { inVault: true }),
        after: world("saved", { inVault: true }),
      },
    ],
  },
  {
    id: "offline",
    name: "Save while offline",
    steps: [
      {
        title: "You save without a connection",
        text: "The link goes onto a waiting list inside your browser, so closing the tab doesn’t lose it.",
        hops: [{ edge: "app-queue", label: "your link", icon: "link" }],
        tech: TECH.idb,
        before: world("offline-form", { offline: true }),
        after: world("offline-form", { offline: true, queued: true }),
      },
      {
        title: "You see it right away",
        text: "A copy is kept on this device and marked as waiting to sync.",
        hops: [{ edge: "app-copy", label: "a copy", icon: "link" }],
        tech: TECH.react,
        before: world("offline-form", { offline: true, queued: true }),
        after: world("waiting", { offline: true, queued: true }),
      },
      {
        title: "Your connection returns",
        text: "DevVault picks up where it stopped. One tab takes the job, so two open tabs don’t send the same link.",
        hops: [{ edge: "queue-vault", label: "your link", icon: "link" }],
        tech: TECH.postgres,
        before: world("waiting", { queued: true }),
        after: world("waiting", { queued: true, inVault: true }),
      },
      {
        title: "Now it’s in the cloud too",
        text: "The link leaves the waiting list only after the database confirms it.",
        hops: [{ edge: "queue-vault", label: "confirmed", icon: "check", back: true }],
        tech: TECH.idb,
        before: world("waiting", { queued: true, inVault: true }),
        after: world("saved", { inVault: true }),
      },
    ],
  },
  {
    id: "search",
    name: "Search your vault",
    steps: [
      {
        title: "You type a few words",
        text: "Your words, tags and filters travel together as one question.",
        hops: [{ edge: "app-vault", label: "“react”", icon: "search" }],
        tech: TECH.postgres,
        before: world("searching", { inVault: true }),
        after: world("searching", { inVault: true }),
      },
      {
        title: "The matches come back",
        text: "The database looks only through links that belong to you.",
        hops: [{ edge: "app-vault", label: "matches", icon: "rows", back: true }],
        tech: TECH.react,
        before: world("searching", { inVault: true }),
        after: world("found", { inVault: true }),
      },
    ],
  },
  {
    id: "open",
    name: "Open DevVault",
    steps: [
      {
        title: "You open DevVault",
        text: "Your browser asks for the app, and the server sends it over an encrypted connection.",
        hops: [
          { edge: "app-pages", label: "open", icon: "app" },
          { edge: "app-pages", label: "the app", icon: "app", back: true },
        ],
        tech: TECH.next,
        before: world("blank"),
        after: world("shell"),
      },
      {
        title: "Your sign-in is confirmed",
        text: "Supabase keeps you signed in and renews your session when it’s needed.",
        hops: [
          { edge: "app-signin", label: "session", icon: "key" },
          { edge: "app-signin", label: "it’s you", icon: "check", back: true },
        ],
        tech: TECH.auth,
        before: world("shell"),
        after: world("loading"),
      },
      {
        title: "Your last copy appears first",
        text: "Links kept on this device show before the cloud has answered.",
        hops: [{ edge: "app-copy", label: "saved copy", icon: "rows", back: true }],
        tech: TECH.react,
        before: world("loading"),
        after: world("copy"),
      },
      {
        title: "Then the latest version",
        text: "The database returns your newest links, and they replace the copy.",
        hops: [
          { edge: "app-vault", label: "what’s new?", icon: "search" },
          { edge: "app-vault", label: "your links", icon: "rows", back: true },
        ],
        tech: TECH.postgres,
        before: world("copy"),
        after: world("library"),
      },
    ],
  },
];
