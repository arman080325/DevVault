import type { EdgeId, NodeId } from "./story-data";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MapLayout {
  name: "wide" | "tall";
  w: number;
  h: number;
  window: Box;
  server: Box;
  cloud: Box;
  nodes: Record<NodeId, Box>;
  edges: Record<EdgeId, string>;
}

/** Desktop: the browser in the middle, the server on the left, the vault on the right. */
export const WIDE: MapLayout = {
  name: "wide",
  w: 1200,
  h: 552,
  window: { x: 392, y: 16, w: 416, h: 520 },
  server: { x: 32, y: 40, w: 268, h: 304 },
  cloud: { x: 900, y: 40, w: 268, h: 372 },
  nodes: {
    app: { x: 408, y: 68, w: 384, h: 320 },
    pages: { x: 52, y: 88, w: 228, h: 64 },
    reader: { x: 52, y: 172, w: 228, h: 64 },
    safety: { x: 52, y: 264, w: 228, h: 64 },
    web: { x: 52, y: 412, w: 228, h: 96 },
    copy: { x: 408, y: 448, w: 184, h: 64 },
    queue: { x: 608, y: 448, w: 184, h: 64 },
    signin: { x: 920, y: 88, w: 228, h: 64 },
    vault: { x: 920, y: 196, w: 228, h: 196 },
  },
  edges: {
    "app-pages": "M408 120 H280",
    "app-reader": "M408 204 H280",
    "reader-safety": "M166 236 V264",
    "safety-web": "M166 328 V412",
    "app-copy": "M500 388 V448",
    "app-queue": "M700 388 V448",
    "queue-vault": "M792 480 H1018 Q1034 480 1034 464 V392",
    "app-signin": "M792 120 H920",
    "app-vault": "M792 292 H920",
  },
};

/** Phone: the same parts stacked, read from top to bottom. */
export const TALL: MapLayout = {
  name: "tall",
  w: 360,
  h: 1148,
  window: { x: 12, y: 336, w: 336, h: 452 },
  server: { x: 12, y: 104, w: 336, h: 188 },
  cloud: { x: 12, y: 832, w: 336, h: 304 },
  nodes: {
    app: { x: 24, y: 384, w: 312, h: 304 },
    web: { x: 24, y: 8, w: 176, h: 60 },
    safety: { x: 24, y: 144, w: 160, h: 56 },
    reader: { x: 24, y: 224, w: 160, h: 56 },
    pages: { x: 192, y: 224, w: 144, h: 56 },
    copy: { x: 24, y: 720, w: 152, h: 56 },
    queue: { x: 196, y: 720, w: 140, h: 56 },
    signin: { x: 24, y: 872, w: 152, h: 56 },
    vault: { x: 24, y: 948, w: 312, h: 176 },
  },
  edges: {
    "app-pages": "M264 336 V280",
    "app-reader": "M104 336 V280",
    "reader-safety": "M104 224 V200",
    "safety-web": "M104 144 V68",
    "app-copy": "M100 688 V720",
    "app-queue": "M266 688 V720",
    "queue-vault": "M266 776 V948",
    "app-signin": "M186 688 V892 Q186 900 178 900 H176",
    "app-vault": "M186 688 V948",
  },
};
