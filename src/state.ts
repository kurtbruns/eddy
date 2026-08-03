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
export const MIN_SCALE = 0.2;
export const MAX_SCALE = 5;

export const state: AppState = {
  paths: [], // [{ points: [{x,y,type}], closed }]
  tool: "draw", // active tool: "draw" | "select" (edit). Transient, like the view.
  activePath: null, // path that empty-clicks append to (null = start a new one)
  drawEnd: "end", // which end of the active path new points extend from: "start" | "end"
  selection: [], // [{ path, i }] — the set of selected points (Select tool)
  activeType: "g2", // knot type given to newly drawn points (the Pen brush)
  showPolygon: false,
  connectByDefault: true, // clicking a free endpoint closes/joins; ⌥ draws from it instead
  dragging: null, // { path, i } being dragged, or null
  marquee: null, // { a, b } world-space rubber-band rect while shift-dragging, or null
  hoverConnect: null, // { path, i, kind } endpoint a click would join/close/switch to
  hoverDraw: null, // { path, i } endpoint a Draw-click would start/resume drawing from
  hoverCut: null, // { path, seg } the segment a ⌥-click would cut out
  notice: null, // { text, kind: "hint" | "warn" | "error" } shown in the canvas corner
  solveError: false, // set each render when any path fails to solve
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

/* ------------------------- Coordinates ---------------------------- */

export function screenToWorld(sx: number, sy: number): Vec {
  return { x: (sx - view.x) / view.scale, y: (sy - view.y) / view.scale };
}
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
  if (idx >= 0) state.selection.splice(idx, 1);
  else state.selection.push({ path, i });
}
export function clearSelection() {
  state.selection = [];
}

/* --------------------- Draw-semantics queries --------------------- */

// The active path's endpoint we're drawing from, or null. Derived from the draw
// end (Pen tool only) — join/close/switch are offered relative to this anchor.
export function drawAnchor(): PointRef | null {
  const a = state.activePath;
  if (state.tool !== "draw" || !a || a.closed || a.points.length === 0)
    return null;
  const i = state.drawEnd === "start" ? 0 : a.points.length - 1;
  return { path: a, i };
}

// Decide what clicking the point `hit` would do, given the current anchor:
//  - "close"    → the endpoint opposite the anchor, joining the active path into a loop
//  - "switch"   → the endpoint opposite the anchor, but draw from it instead of closing
//  - "connect"  → a free endpoint of another open spline (merges the two)
//  - "drawFrom" → a free endpoint of another open spline, but draw from it instead of joining
//  - null       → not a valid target (normal select/drag)
// Only endpoints of open paths qualify; a closed loop has no free ends. One
// setting, "connect by default", governs both cases: clicking a free endpoint
// connects (closes your own path, or joins another), and ⌥ inverts that to "just
// move my pen to this endpoint" (switch to that end, or draw from another
// spline's end). Turning the setting off swaps which of the two ⌥ selects.
export function endpointRole(hit: PointRef): { kind: EndpointKind } | null {
  const anchor = drawAnchor();
  if (!anchor) return null;
  const active = anchor.path; // the active path is the anchor's path (non-null)
  const { path, i } = hit;
  if (path.closed) return null;
  const isEndpoint = i === 0 || i === path.points.length - 1;
  if (!isEndpoint) return null;
  const connect = state.connectByDefault !== ui.altHeld; // default action vs. its ⌥ inverse
  if (path === active) {
    const opposite = anchor.i === 0 ? active.points.length - 1 : 0;
    if (i !== opposite || active.points.length < 3) return null;
    return { kind: connect ? "close" : "switch" };
  }
  return { kind: connect ? "connect" : "drawFrom" };
}

// A point that isn't a free endpoint of an open path. Closed loops have no free
// ends, so every point on one counts as interior.
export function isInteriorPoint(hit: PointRef): boolean {
  const { path, i } = hit;
  if (path.closed) return true;
  return i !== 0 && i !== path.points.length - 1;
}

// The points ⌥-click deletes in Draw: interior points, plus the one endpoint
// you're actively drawing from (the anchor). Every other endpoint keeps its
// connect / draw-from behavior, so ⌥ there still means "move my pen here", not
// delete.
export function altDeletable(hit: PointRef): boolean {
  const a = drawAnchor();
  if (a && a.path === hit.path && a.i === hit.i) return true; // the active anchor
  return isInteriorPoint(hit);
}
