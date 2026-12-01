/* ------------------------------ State ----------------------------- */
// The mutable singletons (`state`, `view`, `ui`) plus the pure queries over
// them: domain constants, coordinate math, the selection set, and the
// draw-semantics helpers. Everything here is either shared data or a read of it.

import type {
  AppState,
  EndpointKind,
  Path,
  Point,
  PointRef,
  PointType,
  UiState,
  Vec,
  View,
} from "./types";

export const view: View = { x: 0, y: 0, scale: 1 };
// Zoom bounds: 2% out for a whole-drawing overview, 6400% in for fine detail.
// The grid spacing adapts (see drawGrid) so it stays legible across the range.
export const MIN_SCALE = 0.02;
export const MAX_SCALE = 64;

// Field docs live on the AppState interface; these are just the initial values.
export const state: AppState = {
  paths: [],
  tool: "draw",
  activePath: null,
  drawEnd: "end",
  selection: [],
  activeType: "g2",
  showPolygon: false,
  connectByDefault: true,
  dragging: null,
  marquee: null,
  hoverConnect: null,
  hoverDraw: null,
  hoverCut: null,
  notice: null,
  solveError: false,
  syncBehind: false,
  flash: null,
  background: null,
};

// Transient input flags that cross module boundaries (not part of the document
// / not undoable). See UiState — these live on one object so any importing
// module can mutate them.
export const ui: UiState = {
  isPanning: false,
  spaceHeld: false,
  altHeld: false,
  isMarquee: false,
  hoverType: null,
  lastMouse: { x: 0, y: 0 },
  editingBackground: false,
};

export const DRAG_THRESHOLD = 3; // screen px of movement that turns a click into a drag

export const POINT_TYPES: PointType[] = ["corner", "g2", "g4"];
export const TYPE_LABEL: Record<PointType, string> = {
  corner: "Corner",
  g2: "Smooth transition",
  g4: "Flowing",
};
export const TYPE_DESC: Record<PointType, string> = {
  corner: "Sharp corner (G0): the path breaks direction here.",
  g2: "Smooth (G2): curvature matches locally; good next to a corner.",
  g4: "Flowing (G4): the curve carries straight through the point.",
};

export const clamp = (v: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(hi, v));
export const allPoints = (): Point[] => state.paths.flatMap((p) => p.points);

/**
 * A fresh, globally-unique point id. crypto.randomUUID is available in every
 * browser Eddy targets (localhost and https are secure contexts).
 */
export const newPointId = (): string => crypto.randomUUID();

/**
 * Build a control point, stamping it with a fresh id. The single place a
 * document point is minted, so every point carries an id from birth — a missed
 * site would break id-based selection/anchor rebinding.
 */
export const makePoint = (x: number, y: number, type: PointType): Point => ({
  id: newPointId(),
  x,
  y,
  type,
});

/* ------------------------- Coordinates ---------------------------- */

/**
 * Map a screen (CSS-pixel) position to world coordinates through the view.
 */
export function screenToWorld(sx: number, sy: number): Vec {
  return { x: (sx - view.x) / view.scale, y: (sy - view.y) / view.scale };
}
/**
 * Map a world position to screen (CSS-pixel) coordinates through the view.
 */
export function worldToScreen(wx: number, wy: number): Vec {
  return { x: wx * view.scale + view.x, y: wy * view.scale + view.y };
}

/* --------------------------- Selection ---------------------------- */
// The selection is a *set* of points (each { path, i }), edited with the Select
// tool. One point is the common case; two or more is a multi-selection.

export const isSelected = (path: Path, i: number): boolean =>
  state.selection.some((s) => s.path === path && s.i === i);

export function selectSingle(path: Path, i: number) {
  state.selection = [{ path, i }];
}
export function toggleSelection(path: Path, i: number) {
  const idx = state.selection.findIndex((s) => s.path === path && s.i === i);
  if (idx >= 0) {
    state.selection.splice(idx, 1);
  } else {
    state.selection.push({ path, i });
  }
}
export function clearSelection() {
  state.selection = [];
}

/* --------------------- Draw-semantics queries --------------------- */

/**
 * The active path's endpoint we're drawing from, or null. Derived from the draw
 * end (Pen tool only) — join/close/switch are offered relative to this anchor.
 */
export function drawAnchor(): PointRef | null {
  const a = state.activePath;
  if (state.tool !== "draw" || !a || a.closed || a.points.length === 0) {
    return null;
  }
  const i = state.drawEnd === "start" ? 0 : a.points.length - 1;
  return { path: a, i };
}

/**
 * Decide what clicking the endpoint `hit` would do while drawing, or null if
 * it isn't a valid target. Only open-path endpoints qualify (a closed loop has
 * no free ends), and the "connect by default" setting plus ⌥ pick between the
 * kinds.
 */
export function endpointRole(hit: PointRef): { kind: EndpointKind } | null {
  //  - "close"    → the endpoint opposite the anchor, joining the active path into a loop
  //  - "switch"   → the endpoint opposite the anchor, but draw from it instead of closing
  //  - "connect"  → a free endpoint of another open spline (merges the two)
  //  - "drawFrom" → a free endpoint of another open spline, but draw from it instead of joining
  // "connect by default" governs both cases: clicking a free endpoint connects
  // (closes your own path, or joins another), and ⌥ inverts that to "just move my
  // pen to this endpoint". Turning the setting off swaps which of the two ⌥ selects.
  const anchor = drawAnchor();
  if (!anchor) {
    return null;
  }
  const active = anchor.path; // the active path is the anchor's path (non-null)
  const { path, i } = hit;
  if (path.closed) {
    return null;
  }
  const isEndpoint = i === 0 || i === path.points.length - 1;
  if (!isEndpoint) {
    return null;
  }
  const connect = state.connectByDefault !== ui.altHeld; // default action vs. its ⌥ inverse
  if (path === active) {
    const opposite = anchor.i === 0 ? active.points.length - 1 : 0;
    if (i !== opposite || active.points.length < 3) {
      return null;
    }
    return { kind: connect ? "close" : "switch" };
  }
  return { kind: connect ? "connect" : "drawFrom" };
}

// A point that isn't a free endpoint of an open path. Closed loops have no free
// ends, so every point on one counts as interior.
function isInteriorPoint(hit: PointRef): boolean {
  const { path, i } = hit;
  if (path.closed) {
    return true;
  }
  return i !== 0 && i !== path.points.length - 1;
}

/**
 * Whether ⌥-click deletes `hit` in Draw: interior points, plus the one endpoint
 * you're actively drawing from (the anchor). Every other endpoint keeps its
 * connect / draw-from behavior, so ⌥ there means "move my pen here", not delete.
 */
export function altDeletable(hit: PointRef): boolean {
  const a = drawAnchor();
  if (a && a.path === hit.path && a.i === hit.i) {
    return true; // the active anchor
  }
  return isInteriorPoint(hit);
}
