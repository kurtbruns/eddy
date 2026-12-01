/* ---------------------------- Background -------------------------- */
// The tracing image drawn behind the drawing: import, placement, persistence,
// and the geometry the edit-mode frame + handles hit-test against. This is
// *workspace* state, not part of the document — it never enters the paths
// envelope, undo/redo, or SVG export, and it saves under its own storage key so
// a too-large image can never bloat or corrupt the drawing's autosave.
//
// This module owns background data and geometry but paints nothing and triggers
// no repaint itself — render.ts reads state.background to draw it, and callers
// render after a mutation. Keeping render out of here avoids a second import
// cycle: render.ts and input.ts depend on this module's pure geometry, one way.

import { canvas } from "./dom";
import { screenToWorld, state, ui, view, worldToScreen } from "./state";
import { loadJSON, saveJSON } from "./storage";
import type { Background, Vec } from "./types";

const STORAGE_KEY = "eddy:background";

// The opacity a freshly imported image takes — dimmed enough that a traced
// spline reads clearly on top, opaque enough to still make out the reference.
export const DEFAULT_BG_OPACITY = 0.6;

// Half the side of a corner handle, and the grab radius around it — both in
// screen px, so handles stay a constant size at any zoom. Shared with render.ts
// (draws them) and the hit-test below so the two never drift.
export const BG_HANDLE_PX = 5;
const BG_HANDLE_HIT = 11;

/**
 * One resize handle: a corner of the image's bounding box. Dragging it scales
 * the image uniformly about the opposite corner.
 */
export type BgHandle = "nw" | "ne" | "sw" | "se";

// The image's on-screen span in *world* units (naturalWidth is unaffected by
// the view; scale converts source pixels to world units).
const bgWidth = (bg: Background): number => bg.img.naturalWidth * bg.scale;
const bgHeight = (bg: Background): number => bg.img.naturalHeight * bg.scale;

/**
 * The image's four corners in world space, keyed by handle.
 */
export function bgCorners(bg: Background): Record<BgHandle, Vec> {
  const w = bgWidth(bg);
  const h = bgHeight(bg);
  return {
    nw: { x: bg.x, y: bg.y },
    ne: { x: bg.x + w, y: bg.y },
    sw: { x: bg.x, y: bg.y + h },
    se: { x: bg.x + w, y: bg.y + h },
  };
}

/**
 * The corner diagonally opposite `h` — the fixed anchor a resize scales about.
 */
export function oppositeCorner(h: BgHandle): BgHandle {
  return h === "nw" ? "se" : h === "se" ? "nw" : h === "ne" ? "sw" : "ne";
}

/**
 * The resize handle under a screen position (nearest within the grab radius),
 * or null. Corners are checked in screen space so the target is a constant size
 * regardless of zoom.
 */
export function bgHitHandle(bg: Background, screen: Vec): BgHandle | null {
  const corners = bgCorners(bg);
  let best: BgHandle | null = null;
  let bestD = BG_HANDLE_HIT;
  for (const key of ["nw", "ne", "sw", "se"] as BgHandle[]) {
    const s = worldToScreen(corners[key].x, corners[key].y);
    const d = Math.hypot(s.x - screen.x, s.y - screen.y);
    if (d <= bestD) {
      best = key;
      bestD = d;
    }
  }
  return best;
}

/**
 * Whether a world position lies within the image's bounding box.
 */
export function bgContainsWorld(bg: Background, world: Vec): boolean {
  return (
    world.x >= bg.x &&
    world.x <= bg.x + bgWidth(bg) &&
    world.y >= bg.y &&
    world.y <= bg.y + bgHeight(bg)
  );
}

/* --------------------------- Load / decode ------------------------ */

// Read a File as a data URL — the persisted form of the image, so a reload
// rebuilds the exact same bitmap without needing the original file again.
function readAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === "string"
        ? resolve(reader.result)
        : reject(new Error("not text"));
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    reader.readAsDataURL(file);
  });
}

// Decode a data URL into a ready-to-draw image. Rejects on a corrupt or
// unsupported source rather than handing back a broken element.
function decodeImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("decode failed"));
    img.src = src;
  });
}

// The persisted record: everything but the decoded image, which is rebuilt from
// `src`. Written and read as plain JSON under STORAGE_KEY.
type BgRecord = Pick<Background, "src" | "x" | "y" | "scale" | "opacity">;

/**
 * Write the current background to its own storage key (or clear it when none),
 * so a reload restores it. Guarded like every other write: a quota failure on a
 * large image just means it won't survive the reload, never a thrown error.
 */
export function saveBackground() {
  const bg = state.background;
  if (!bg) {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* storage unavailable — nothing to clear */
    }
    return;
  }
  const record: BgRecord = {
    src: bg.src,
    x: bg.x,
    y: bg.y,
    scale: bg.scale,
    opacity: bg.opacity,
  };
  saveJSON(STORAGE_KEY, record);
}

// A stored record is trustworthy only if every field is the right type; a
// partial or hand-mangled entry is treated as no background rather than crashing
// the decode.
function isBgRecord(v: unknown): v is BgRecord {
  if (!v || typeof v !== "object") {
    return false;
  }
  const r = v as Record<string, unknown>;
  return (
    typeof r.src === "string" &&
    typeof r.x === "number" &&
    typeof r.y === "number" &&
    typeof r.scale === "number" &&
    typeof r.opacity === "number"
  );
}

/**
 * Restore a saved background on load: decode its image and install it as
 * state.background, or resolve null when there is none (or it can't be decoded).
 * The caller repaints once this resolves, since the image arrives asynchronously.
 */
export async function loadBackground(): Promise<Background | null> {
  const record = loadJSON<unknown>(STORAGE_KEY, null);
  if (!isBgRecord(record)) {
    return null;
  }
  try {
    const img = await decodeImage(record.src);
    const bg: Background = {
      img,
      src: record.src,
      x: record.x,
      y: record.y,
      scale: record.scale,
      opacity: record.opacity,
    };
    state.background = bg;
    return bg;
  } catch {
    return null;
  }
}

/**
 * Import an image file as the tracing background, replacing any current one:
 * decode it, drop it centered in the current view at a size that fills most of
 * the pane, and persist it. Rejects if the file isn't a decodable image, so the
 * caller can surface the failure.
 */
export async function importBackgroundFile(file: File): Promise<Background> {
  const src = await readAsDataURL(file);
  const img = await decodeImage(src);

  // Fit the longer side to 80% of the viewport, then convert that on-screen
  // size to a world scale for the current zoom, so an image of any resolution
  // lands at a comfortable, ready-to-position size.
  const cw = canvas.clientWidth || 1;
  const ch = canvas.clientHeight || 1;
  const fit = 0.8;
  const screenScale = Math.min(
    (cw * fit) / img.naturalWidth,
    (ch * fit) / img.naturalHeight,
  );
  const scale = screenScale / view.scale;

  const center = screenToWorld(cw / 2, ch / 2);
  const bg: Background = {
    img,
    src,
    x: center.x - (img.naturalWidth * scale) / 2,
    y: center.y - (img.naturalHeight * scale) / 2,
    scale,
    opacity: state.background?.opacity ?? DEFAULT_BG_OPACITY,
  };
  state.background = bg;
  saveBackground();
  return bg;
}

/**
 * Remove the tracing background and its saved copy, and leave edit mode. The
 * caller repaints.
 */
export function removeBackground() {
  state.background = null;
  ui.editingBackground = false;
  saveBackground(); // no background → clears the key
}
