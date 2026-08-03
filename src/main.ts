import type { IBezierContext, Knot } from "spiro";
import { spiroToBezierOnContext } from "spiro";
import "./style.css";

/* ------------------------------------------------------------------ *
 * Eddy, an interactive Spiro-curve editor.
 *
 * The document is a list of *paths*, each { points: [{x,y,type}], closed }.
 * Points live in world coordinates; a view transform { x, y, scale } maps
 * world -> screen so the canvas can be panned and zoomed.
 *
 * One path is "active": empty-canvas clicks append points to it. Escape
 * stops drawing, so the next empty click begins a fresh spline. Each path
 * is solved independently by spiro into bezier "strands".
 * ------------------------------------------------------------------ */

/* ----------------------------- Types ------------------------------ */
// The document model (see docs/SPEC.md §1). Points live in world space; a Path
// is an ordered list of them plus a `closed` flag. These are the shapes the
// history snapshots and localStorage payload round-trip through JSON.

// The three knot types Eddy exposes (a strict subset of spiro's wider union).
type PointType = "corner" | "g2" | "g4";

// A bare world/screen coordinate, with no knot type — used for geometry.
interface Vec {
  x: number;
  y: number;
}

interface Point extends Vec {
  type: PointType;
}

interface Path {
  points: Point[];
  closed: boolean;
}

interface View {
  x: number;
  y: number;
  scale: number;
}

type Tool = "draw" | "select";
type DrawEnd = "start" | "end";

// A reference into the document: point `i` of `path`. The selection, the drag
// target, and the draw anchor are all expressed as these.
interface PointRef {
  path: Path;
  i: number;
}

// What clicking a free endpoint would do while drawing (see endpointRole).
type EndpointKind = "close" | "switch" | "connect" | "drawFrom";
interface HoverConnect extends PointRef {
  kind: EndpointKind;
}

// A rubber-band selection rectangle, in world space. `additive` = shift-drag.
interface Marquee {
  a: Vec;
  b: Vec;
  additive?: boolean;
}

type NoticeKind = "hint" | "warn" | "error";
interface Notice {
  text: string;
  kind: NoticeKind;
}

// Solved bezier geometry. spiro emits lines and cubics for us; a strand mirrors
// spiro's own Arc union (line/quad/cubic) plus `seg` — the index of the control
// point its segment starts from, so a curve hit maps back to an insertion index.
interface LineStrand {
  order: 1;
  start: Vec;
  end: Vec;
  seg: number;
}
interface QuadStrand {
  order: 2;
  start: Vec;
  c1: Vec;
  end: Vec;
  seg: number;
}
interface CubicStrand {
  order: 3;
  start: Vec;
  c1: Vec;
  c2: Vec;
  end: Vec;
  seg: number;
}
type Strand = LineStrand | QuadStrand | CubicStrand;

interface Bounds {
  minx: number;
  maxx: number;
  miny: number;
  maxy: number;
}

// Where a curve hit lands: the closest curve point to a screen position, with
// the insertion index and the segment a cut would remove.
interface CurveHit {
  d: number;
  path: Path;
  seg: number;
  index: number;
  world: Vec;
}

// A point pressed in Draw whose click action is deferred to pointerup.
interface DrawPress extends PointRef {
  isEndpoint: boolean;
}

// One undo/redo entry: a JSON snapshot of the paths plus the draw anchor as it
// was, so undo/redo restore where you were drawing (see docs/SPEC.md §9).
interface HistoryEntry {
  snap: string;
  activeIdx: number;
  drawEnd: DrawEnd;
}

// The persisted document is a versioned envelope (issue #16): the bare paths
// wrapped in `{ version, paths }` so a future schema change can migrate an old
// save instead of discarding it. A migration maps one version's paths forward.
type PersistedDoc = Path[];
type Migration = (paths: Path[]) => Path[];

// A single onboarding tip in the top-center banner (issue #38): shown while its
// `when` predicate holds, until dismissed or auto-retired.
interface Tip {
  id: string;
  text: string;
  when: () => boolean;
}

// One entry in the build-time third-party license manifest (issue #27).
interface LicenseText {
  text: string;
}
interface LicenseEntry {
  name?: string;
  version?: string;
  license?: string;
  publisher?: string;
  homepage?: string;
  repository?: string;
  texts?: LicenseText[];
}
interface LicenseData {
  app?: LicenseEntry;
  thirdParty?: LicenseEntry[];
}

interface AppState {
  paths: Path[];
  tool: Tool;
  activePath: Path | null;
  drawEnd: DrawEnd;
  selection: PointRef[];
  activeType: PointType;
  showPolygon: boolean;
  connectByDefault: boolean;
  dragging: PointRef | null;
  marquee: Marquee | null;
  hoverConnect: HoverConnect | null;
  hoverDraw: PointRef | null;
  hoverCut: { path: Path; seg: number } | null;
  notice: Notice | null;
  solveError: boolean;
}

/* --------------------------- Constants ---------------------------- */

const POINT_TYPES: PointType[] = ["corner", "g2", "g4"];
const TYPE_LABEL: Record<PointType, string> = {
  corner: "Corner",
  g2: "Smooth transition",
  g4: "Flowing",
};
const TYPE_DESC: Record<PointType, string> = {
  corner: "Sharp corner (G0): the path breaks direction here.",
  g2: "Smooth (G2): curvature matches locally; good next to a corner.",
  g4: "Flowing (G4): the curve carries straight through the point.",
};
// Colour for a knot type, read live from CSS so it tracks the active theme.
const typeColor = (type: PointType): string =>
  getVar(`--${type}`) || getVar("--point");
const HIT_RADIUS = 9; // screen px, for selecting/dragging a point

// Custom pen cursor (SVG data URI) shown when a click would add a point.
const PEN_CURSOR =
  "url(\"data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'><path d='M3 21 6 13 17 2 22 7 11 18Z' fill='%23111' stroke='%23fff' stroke-width='2' stroke-linejoin='round'/></svg>\") 3 21, crosshair";
// "+" cursor shown when a click would insert a point into the curve under it.
const INSERT_CURSOR =
  "url(\"data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'><path d='M12 5v14M5 12h14' stroke='%23fff' stroke-width='5' stroke-linecap='round'/><path d='M12 5v14M5 12h14' stroke='%23111' stroke-width='2.5' stroke-linecap='round'/></svg>\") 12 12, cell";
// Scissors cursor shown when ⌥-click would cut the curve under it (open a loop
// or split an open path). White under-stroke keeps it visible on any theme.
const CUT_CURSOR =
  "url(\"data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'><g fill='none' stroke='%23fff' stroke-width='4' stroke-linecap='round' stroke-linejoin='round'><circle cx='6' cy='18' r='3'/><circle cx='18' cy='18' r='3'/><path d='M8.5 15.5 20 4M15.5 15.5 4 4'/></g><g fill='none' stroke='%23111' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><circle cx='6' cy='18' r='3'/><circle cx='18' cy='18' r='3'/><path d='M8.5 15.5 20 4M15.5 15.5 4 4'/></g></svg>\") 12 12, crosshair";
// Custom Select arrow — oversized to match the pen cursor's weight, with a white
// under-outline so it reads on any theme. Hotspot at the tip (top-left).
const SELECT_CURSOR =
  "url(\"data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='26' height='26' viewBox='0 0 24 24'><path d='M5 2.5 L5 19.5 L9 15.6 L11.7 21.4 L14 20.4 L11.3 14.8 L16.8 14.8 Z' fill='%23111' stroke='%23fff' stroke-width='1.5' stroke-linejoin='round'/></svg>\") 5 3, default";
// Trash cursor shown when ⌥-hovering an interior point in Draw, where a click
// would delete it. A white-filled can body with two ribs, over a white halo and
// a black outline, so the middle reads solid on any theme.
const TRASH_CURSOR =
  "url(\"data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'><g fill='none' stroke='%23fff' stroke-width='4' stroke-linecap='round' stroke-linejoin='round'><path d='M4 7h16M9 7V4.5h6V7M6.5 7l1 12.5h9l1-12.5'/></g><path d='M6.5 7l1 12.5h9l1-12.5z' fill='%23fff'/><g fill='none' stroke='%23111' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M4 7h16M9 7V4.5h6V7M6.5 7l1 12.5h9l1-12.5'/></g><g fill='none' stroke='%23111' stroke-width='1.6' stroke-linecap='round'><path d='M10 10.5v6M14 10.5v6'/></g></svg>\") 12 12, auto";

// Typed element lookup. Every id here is present in index.html, so a missing
// element is a programming error, not a runtime case to branch on.
const byId = <T extends HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

const canvas = byId<HTMLCanvasElement>("canvas");
const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
const noticeEl = byId("notice");
const noticeTextEl = byId("notice-text");
const noticeDismissEl = byId<HTMLButtonElement>("notice-dismiss");
const undoBtn = byId<HTMLButtonElement>("undo-btn");
const redoBtn = byId<HTMLButtonElement>("redo-btn");
const deleteBtn = byId<HTMLButtonElement>("delete-btn");
const connectDefaultToggle = byId<HTMLInputElement>("connect-default-toggle");
const drawEndBtn = byId<HTMLButtonElement>("draw-end-btn");
const editDivider = byId("edit-divider");
const zoomLabel = byId("zoom-reset");
const emptyHintEl = byId("empty-hint");

const view: View = { x: 0, y: 0, scale: 1 };
const MIN_SCALE = 0.2;
const MAX_SCALE = 5;

const state: AppState = {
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

// Transient input flags (not part of the document / not undoable).
let isPanning = false;
let panStart: { x: number; y: number; vx: number; vy: number } | null = null;
let spaceHeld = false;
let altHeld = false; // ⌥/Alt — flips close ⇄ draw-from-this-end on the opposite endpoint
let hoverType: PointType | null = null; // point-type segment currently hovered, for its description preview
let lastMouse: Vec = { x: 0, y: 0 };
let dragLast: Vec | null = null; // world position at the previous drag frame, for delta-based moves
let isMarquee = false; // a shift-drag rubber-band selection is in progress
let pressScreen: Vec | null = null; // screen position where the current press began (click-vs-drag)
let pointerMoved = false; // has the pointer moved past the drag threshold since press?
let drawPress: DrawPress | null = null; // a point pressed in Pen; its click action is deferred
const DRAG_THRESHOLD = 3; // screen px of movement that turns a click into a drag

/* ------------------------------ Setup ----------------------------- */

function getVar(name: string): string {
  return getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
}
const clamp = (v: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(hi, v));
const allPoints = (): Point[] => state.paths.flatMap((p) => p.points);

/* --------------------------- Selection ---------------------------- */
// The selection is a *set* of points (each { path, i }), edited with the Select
// tool. One point is the common case; two or more is a multi-selection.

const isSelected = (path: Path, i: number): boolean =>
  state.selection.some((s) => s.path === path && s.i === i);

function selectSingle(path: Path, i: number) {
  state.selection = [{ path, i }];
}
function toggleSelection(path: Path, i: number) {
  const idx = state.selection.findIndex((s) => s.path === path && s.i === i);
  if (idx >= 0) state.selection.splice(idx, 1);
  else state.selection.push({ path, i });
}
function clearSelection() {
  state.selection = [];
}

/* ------------------------------ Tools ----------------------------- */
// Two explicit tools remove the modeless ambiguity: the Pen draws (empty clicks
// extend paths, endpoints resume/join/close, 1-3 set the brush) and Select edits
// (clicks select, drag moves, marquee rubber-bands, 1-3 retype). What a gesture
// means is decided by the active tool, not inferred from what's under the cursor.

function setTool(tool: string) {
  if (tool !== "draw" && tool !== "select") return;
  if (tool === state.tool) return;
  if (tool === "select") {
    // Open Select with a clean slate. A selection is a deliberate pick, so
    // entering Select shouldn't fabricate one from where the pen happened to be.
    state.tool = "select";
    clearSelection();
    state.activePath = null;
    state.drawEnd = "end";
  } else {
    // A selected open-path endpoint *is* a deliberate pick, so start drawing from
    // it; anything else (interior, closed, or multi) starts fresh.
    const sel = state.selection.length === 1 ? state.selection[0] : null;
    const endpoint =
      sel &&
      !sel.path.closed &&
      (sel.i === 0 || sel.i === sel.path.points.length - 1);
    state.tool = "draw";
    clearSelection(); // Draw highlights the anchor, not a selection
    state.activePath = endpoint ? sel.path : null;
    state.drawEnd =
      endpoint && sel.i === 0 && sel.path.points.length > 1 ? "start" : "end";
  }
  state.dragging = null;
  state.marquee = null;
  isMarquee = false;
  state.hoverConnect = null;
  state.hoverDraw = null;
  state.hoverCut = null;
  refreshCursor();
  render();
}

let dpr = 1;
function resize() {
  dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(canvas.clientWidth * dpr);
  canvas.height = Math.round(canvas.clientHeight * dpr);
  render();
}

// Track the canvas's real size. This also handles the first layout, which in
// Vite dev happens *after* this module runs (CSS is injected via JS), so we
// can't trust the canvas to have a size at import time.
let didInit = false;
new ResizeObserver(() => {
  const changed = canvas.width !== Math.round(canvas.clientWidth * dpr);
  resize();
  if (changed && !didInit && canvas.clientWidth > 0) {
    didInit = true;
    restoreSaved(); // reload the auto-saved drawing, or seed an empty baseline
  }
}).observe(canvas);

/* ------------------------- Coordinates ---------------------------- */

// Pointer position in screen (CSS) pixels relative to the canvas.
function eventPos(e: MouseEvent): Vec {
  const r = canvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}
function screenToWorld(sx: number, sy: number): Vec {
  return { x: (sx - view.x) / view.scale, y: (sy - view.y) / view.scale };
}
function worldToScreen(wx: number, wy: number): Vec {
  return { x: wx * view.scale + view.x, y: wy * view.scale + view.y };
}

// The point under a *world* position, within a screen-space radius. Searches
// paths top-most first. Returns { path, i } or null.
function hitTest(world: Vec): PointRef | null {
  const r = HIT_RADIUS / view.scale;
  for (let p = state.paths.length - 1; p >= 0; p--) {
    const path = state.paths[p];
    for (let i = path.points.length - 1; i >= 0; i--) {
      const pt = path.points[i];
      if (Math.hypot(pt.x - world.x, pt.y - world.y) <= r) return { path, i };
    }
  }
  return null;
}

// The active path's endpoint we're drawing from, or null. Derived from the draw
// end (Pen tool only) — join/close/switch are offered relative to this anchor.
function drawAnchor(): PointRef | null {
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
function endpointRole(hit: PointRef): { kind: EndpointKind } | null {
  const anchor = drawAnchor();
  if (!anchor) return null;
  const active = anchor.path; // the active path is the anchor's path (non-null)
  const { path, i } = hit;
  if (path.closed) return null;
  const isEndpoint = i === 0 || i === path.points.length - 1;
  if (!isEndpoint) return null;
  const connect = state.connectByDefault !== altHeld; // default action vs. its ⌥ inverse
  if (path === active) {
    const opposite = anchor.i === 0 ? active.points.length - 1 : 0;
    if (i !== opposite || active.points.length < 3) return null;
    return { kind: connect ? "close" : "switch" };
  }
  return { kind: connect ? "connect" : "drawFrom" };
}

// A point that isn't a free endpoint of an open path. Closed loops have no free
// ends, so every point on one counts as interior.
function isInteriorPoint(hit: PointRef): boolean {
  const { path, i } = hit;
  if (path.closed) return true;
  return i !== 0 && i !== path.points.length - 1;
}

// The points ⌥-click deletes in Draw: interior points, plus the one endpoint
// you're actively drawing from (the anchor). Every other endpoint keeps its
// connect / draw-from behavior, so ⌥ there still means "move my pen here", not
// delete.
function altDeletable(hit: PointRef): boolean {
  const a = drawAnchor();
  if (a && a.path === hit.path && a.i === hit.i) return true; // the active anchor
  return isInteriorPoint(hit);
}

/* ----------------------------- Solve ------------------------------ */

const isFinitePt = (p: Vec | null | undefined): boolean =>
  !!p && Number.isFinite(p.x) && Number.isFinite(p.y);
// A strand is any of line (order 1), quadratic (2) or cubic (3); validate
// whichever control points it carries.
const strandOk = (s: Strand): boolean =>
  isFinitePt(s.start) &&
  isFinitePt(s.end) &&
  (!("c1" in s) || isFinitePt(s.c1)) &&
  (!("c2" in s) || isFinitePt(s.c2));

// Solve one path into bezier strands. { strands, error } — error is true when
// spiro can't converge (e.g. coincident points produce NaN control points).
//
// Each strand is tagged with `seg`, the index of the control point its segment
// starts from — spiro adaptively subdivides a segment into several strands, so
// this is how a curve hit maps back to an insertion index (`seg + 1`). It comes
// from a per-knot `af` callback that spiro fires as the output reaches each knot.
function solvePath(
  points: Point[],
  closed: boolean,
): { strands: Strand[]; error: boolean } {
  if (points.length < 2) return { strands: [], error: false };

  let seg = 0;
  // Knots spiro solves: our narrow PointType is a subset of spiro's wider one,
  // and the per-knot `af` callback fires as output reaches each knot so we can
  // tag the strands it emits with the source control-point index.
  const src: Knot<IBezierContext>[] = points.map((p, i) => ({
    x: p.x,
    y: p.y,
    type: p.type,
    af() {
      seg = i;
    },
  }));

  const strands: Strand[] = [];
  let last: Vec | null = null;
  // The bezier sink spiro drives. It only ever calls moveTo/lineTo/cubicTo, so
  // `last` is set before any strand references it.
  const sink: IBezierContext = {
    beginShape() {},
    endShape() {},
    moveTo(x, y) {
      last = { x, y };
    },
    lineTo(x, y) {
      strands.push({ order: 1, start: last as Vec, end: { x, y }, seg });
      last = { x, y };
    },
    cubicTo(x1, y1, x2, y2, x, y) {
      strands.push({
        order: 3,
        start: last as Vec,
        c1: { x: x1, y: y1 },
        c2: { x: x2, y: y2 },
        end: { x, y },
        seg,
      });
      last = { x, y };
    },
  };
  try {
    spiroToBezierOnContext(src, closed, sink);
  } catch (err) {
    console.warn("spiro solve failed:", err);
    return { strands: [], error: true };
  }
  if (!strands.length || !strands.every(strandOk))
    return { strands: [], error: true };
  return { strands, error: false };
}

const INSERT_THRESHOLD = 9; // screen px each side of the line; a point still wins
// near the line because hitTest is checked before curveHit in the cursor/click paths.

// Sample a strand into world-space polyline edges for distance testing.
function strandEdges(s: Strand): [Vec, Vec][] {
  if (s.order === 1) return [[s.start, s.end]];
  const N = 14;
  const pts: Vec[] = [];
  for (let k = 0; k <= N; k++) pts.push(strandAt(s, k / N));
  const edges: [Vec, Vec][] = [];
  for (let k = 0; k < N; k++) edges.push([pts[k], pts[k + 1]]);
  return edges;
}
function strandAt(s: Strand, t: number): Vec {
  const u = 1 - t;
  if (s.order === 3) {
    const a = u * u * u,
      b = 3 * u * u * t,
      c = 3 * u * t * t,
      d = t * t * t;
    return {
      x: a * s.start.x + b * s.c1.x + c * s.c2.x + d * s.end.x,
      y: a * s.start.y + b * s.c1.y + c * s.c2.y + d * s.end.y,
    };
  }
  if (s.order === 2) {
    const a = u * u,
      b = 2 * u * t,
      c = t * t; // quadratic
    return {
      x: a * s.start.x + b * s.c1.x + c * s.end.x,
      y: a * s.start.y + b * s.c1.y + c * s.end.y,
    };
  }
  // Line: plain interpolation (strandEdges never routes lines here, but keep it
  // total so the type stays exhaustive).
  return {
    x: s.start.x + t * (s.end.x - s.start.x),
    y: s.start.y + t * (s.end.y - s.start.y),
  };
}
// Distance from point p to segment ab, plus the clamped parameter t. Screen space.
function projToSeg(p: Vec, a: Vec, b: Vec): { d: number; t: number } {
  const abx = b.x - a.x,
    aby = b.y - a.y;
  const len2 = abx * abx + aby * aby || 1e-9;
  const t = Math.max(
    0,
    Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2),
  );
  return { d: Math.hypot(p.x - (a.x + t * abx), p.y - (a.y + t * aby)), t };
}

// The closest point on any curve to a screen position, if within threshold.
// Returns { path, seg, index, world } — where a click would insert a control
// point (`index`) or ⌥-click would cut (the segment leaving control point `seg`).
function curveHit(screen: Vec): CurveHit | null {
  let best: CurveHit | null = null;
  for (const path of state.paths) {
    const { strands } = solvePath(path.points, path.closed);
    for (const s of strands) {
      for (const [a, b] of strandEdges(s)) {
        const as = worldToScreen(a.x, a.y);
        const bs = worldToScreen(b.x, b.y);
        const { d, t } = projToSeg(screen, as, bs);
        if (d <= INSERT_THRESHOLD && (!best || d < best.d)) {
          best = {
            d,
            path,
            seg: s.seg,
            index: s.seg + 1,
            world: { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) },
          };
        }
      }
    }
  }
  return best;
}

/* --------------------------- Rendering ---------------------------- */

function render() {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  // Clear in device space, then draw everything in world space.
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.setTransform(
    dpr * view.scale,
    0,
    0,
    dpr * view.scale,
    dpr * view.x,
    dpr * view.y,
  );

  drawGrid();

  const solved = state.paths.map((path) => ({
    path,
    ...solvePath(path.points, path.closed),
  }));
  let anyError = false;
  let activeStrands: Strand[] | null = null;

  // Curves and polygons first, so the control points sit on top of them.
  for (const { path, strands, error } of solved) {
    anyError = anyError || error;
    // Surface a failing path's control polygon even if the toggle is off, so
    // it's clear which points to move apart.
    if (state.showPolygon || error) drawPolygon(path);
    drawCurve(strands);
    if (path === state.activePath && !path.closed) activeStrands = strands;
  }

  // Beneath the points: the segment a ⌥-hover would cut, and the connector a
  // pending join/close would draw. Both sit above the curves but under the dots
  // so control points always stay legible on top.
  if (state.hoverCut) drawCutPreview();
  if (state.activePath && state.hoverConnect) drawConnectLine();

  for (const { path } of solved) drawPoints(path);

  // Rings/arrows annotate on top of the points.
  if (state.activePath && state.hoverConnect) drawConnectMarkers(activeStrands);
  else if (activeStrands) drawContinuationArrow(activeStrands);

  if (state.hoverDraw) drawDrawFromPreview();
  if (state.marquee) drawMarquee();

  // A failed solve is the only hard alert; the top-center banner otherwise
  // shows a dismissible onboarding tip (both resolved in updateNotice).
  state.solveError = anyError;

  updateStatus();
  updateNotice();
  updateViewLabel();
  updatePathControls();
  updateToolButtons();
  emptyHintEl.hidden = allPoints().length > 0;
  // Delete is a Select-tool action on the selection: show it only in Select,
  // enabled when something is selected.
  deleteBtn.hidden = state.tool !== "select";
  deleteBtn.disabled = state.selection.length === 0;
  // The divider only earns its place when a button follows it (⇆ in Draw, or
  // Delete in Select).
  editDivider.hidden = deleteBtn.hidden && drawEndBtn.hidden;
}

// Reflect the active tool on the bottom-center switcher.
function updateToolButtons() {
  document.querySelectorAll<HTMLElement>("#tool-seg button").forEach((b) => {
    b.classList.toggle("active", b.dataset.tool === state.tool);
  });
}

// The rubber-band rectangle for a shift-drag marquee, in world space so it
// tracks pan/zoom like the rest of the scene.
function drawMarquee() {
  if (!state.marquee) return;
  const { a, b } = state.marquee;
  const x = Math.min(a.x, b.x),
    y = Math.min(a.y, b.y);
  const w = Math.abs(a.x - b.x),
    h = Math.abs(a.y - b.y);
  const s = 1 / view.scale;
  ctx.fillStyle = getVar("--accent");
  ctx.globalAlpha = 0.08;
  ctx.fillRect(x, y, w, h);
  ctx.globalAlpha = 1;
  ctx.strokeStyle = getVar("--accent");
  ctx.lineWidth = 1 * s;
  ctx.setLineDash([4 * s, 3 * s]);
  ctx.strokeRect(x, y, w, h);
  ctx.setLineDash([]);
}

// Preview for a "draw from this endpoint" hover (#3): a ring on the endpoint plus
// the continuation arrow, the same affordance used when switching draw ends.
function drawDrawFromPreview() {
  if (!state.hoverDraw) return;
  const { path, i } = state.hoverDraw;
  const { strands } = solvePath(path.points, path.closed);
  const s = 1 / view.scale;
  const pt = path.points[i];
  ctx.strokeStyle = getVar("--accent");
  ctx.fillStyle = getVar("--accent");
  ctx.lineWidth = 1.5 * s;
  ctx.beginPath();
  ctx.arc(pt.x, pt.y, 7 * s, 0, Math.PI * 2);
  ctx.stroke();
  drawEndArrow(strands, i === 0 ? "start" : "end", "--accent");
}

// Grid drawn in world space, covering the visible region, so it pans and
// zooms with the drawing. Scale is clamped, keeping line density reasonable.
function drawGrid() {
  const step = 32;
  const tl = screenToWorld(0, 0);
  const br = screenToWorld(canvas.clientWidth, canvas.clientHeight);
  const x0 = Math.floor(tl.x / step) * step;
  const y0 = Math.floor(tl.y / step) * step;
  ctx.strokeStyle = getVar("--grid");
  ctx.lineWidth = 1 / view.scale;
  ctx.beginPath();
  for (let x = x0; x <= br.x; x += step) {
    ctx.moveTo(x, tl.y);
    ctx.lineTo(x, br.y);
  }
  for (let y = y0; y <= br.y; y += step) {
    ctx.moveTo(tl.x, y);
    ctx.lineTo(br.x, y);
  }
  ctx.stroke();
}

function drawPolygon(path: Path) {
  if (path.points.length < 2) return;
  ctx.strokeStyle = getVar("--line");
  ctx.lineWidth = 1 / view.scale;
  ctx.setLineDash([4 / view.scale, 4 / view.scale]);
  ctx.beginPath();
  path.points.forEach((p, i) => {
    if (i) ctx.lineTo(p.x, p.y);
    else ctx.moveTo(p.x, p.y);
  });
  if (path.closed) ctx.closePath();
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawCurve(strands: Strand[]) {
  if (!strands.length) return;
  ctx.strokeStyle = getVar("--curve");
  ctx.lineWidth = 2 / view.scale;
  ctx.beginPath();
  for (const s of strands) {
    ctx.moveTo(s.start.x, s.start.y);
    if (s.order === 3) {
      ctx.bezierCurveTo(s.c1.x, s.c1.y, s.c2.x, s.c2.y, s.end.x, s.end.y);
    } else if (s.order === 2) {
      ctx.quadraticCurveTo(s.c1.x, s.c1.y, s.end.x, s.end.y);
    } else {
      ctx.lineTo(s.end.x, s.end.y);
    }
  }
  ctx.stroke();
}

function drawPoints(path: Path) {
  const rBase = 4.5 / view.scale;
  const rSel = 6 / view.scale;
  ctx.lineWidth = 2 / view.scale;
  path.points.forEach((p, i) => {
    const hi = isHighlighted(path, i);
    ctx.beginPath();
    ctx.arc(p.x, p.y, hi ? rSel : rBase, 0, Math.PI * 2);
    ctx.fillStyle = typeColor(p.type);
    ctx.fill();
    ctx.strokeStyle = hi ? getVar("--point-sel") : getVar("--point-outline");
    ctx.stroke();
  });
}

// A point is highlighted when it's part of the Select selection, or — in Draw —
// when it's the anchor we're extending from. In Draw the highlight follows the
// anchor, never a point being nudged, so a move reads as temporary.
function isHighlighted(path: Path, i: number): boolean {
  if (state.tool === "select") return isSelected(path, i);
  const a = drawAnchor();
  return !!a && a.path === path && a.i === i;
}

// A small arrow off one end of the active spline, along the curve's outgoing
// tangent there, hinting where the next point would extend it.
function drawEndArrow(strands: Strand[], end: DrawEnd, colorVar: string) {
  if (!strands.length) return;
  let tip: Vec, from: Vec;
  if (end === "start") {
    const first = strands[0];
    tip = first.start;
    from = "c1" in first ? first.c1 : first.end; // first control after the head, or the line's end
  } else {
    const last = strands[strands.length - 1];
    tip = last.end;
    from = "c2" in last ? last.c2 : "c1" in last ? last.c1 : last.start;
  }
  let tx = tip.x - from.x;
  let ty = tip.y - from.y;
  const len = Math.hypot(tx, ty);
  if (len < 1e-6) return;
  tx /= len;
  ty /= len;

  const s = 1 / view.scale; // keep sizes constant on screen
  const gap = 8 * s; // clear the endpoint dot
  const shaft = 20 * s;
  const head = 8 * s;
  const halfW = 5 * s;
  const nx = -ty;
  const ny = tx;
  const sx = tip.x + tx * gap;
  const sy = tip.y + ty * gap;
  const bx = tip.x + tx * (gap + shaft); // base of the arrowhead
  const by = tip.y + ty * (gap + shaft);

  const col = getVar(colorVar);
  ctx.strokeStyle = col;
  ctx.fillStyle = col;
  ctx.lineWidth = 1.5 * s;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(sx, sy);
  ctx.lineTo(bx, by);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(bx + tx * head, by + ty * head); // tip
  ctx.lineTo(bx + nx * halfW, by + ny * halfW);
  ctx.lineTo(bx - nx * halfW, by - ny * halfW);
  ctx.closePath();
  ctx.fill();
  ctx.lineCap = "butt";
}

// The active spline's continuation arrow, at whichever end we're drawing from.
function drawContinuationArrow(strands: Strand[]) {
  drawEndArrow(strands, state.drawEnd, "--point");
}

// The connector a click would draw — from the active spline's drawing end to
// the target endpoint. Drawn beneath the control points. A "switch" (moving the
// pen to the opposite end) draws no connector, only markers.
function drawConnectLine() {
  const hc = state.hoverConnect;
  if (!hc || hc.kind === "switch") return;
  const anchor = drawAnchor();
  if (!anchor) return;
  const active = anchor.path;
  const s = 1 / view.scale;
  const from = active.points[anchor.i];
  const opposite = anchor.i === 0 ? active.points.length - 1 : 0;
  const to =
    hc.kind === "close" ? active.points[opposite] : hc.path.points[hc.i];
  ctx.strokeStyle = getVar("--accent");
  ctx.lineWidth = 1.5 * s;
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.stroke();
}

// Ring marking the endpoint a pending join/close targets — or, for a "switch",
// a ring plus the continuation arrow at the opposite end. Drawn over the points.
function drawConnectMarkers(strands: Strand[] | null) {
  const hc = state.hoverConnect;
  const anchor = drawAnchor();
  if (!hc || !anchor) return;
  const active = anchor.path;
  const s = 1 / view.scale;
  ctx.strokeStyle = getVar("--accent");
  ctx.fillStyle = getVar("--accent");
  ctx.lineWidth = 1.5 * s;

  if (hc.kind === "switch") {
    const at = active.points[hc.i];
    ctx.beginPath();
    ctx.arc(at.x, at.y, 7 * s, 0, Math.PI * 2);
    ctx.stroke();
    if (strands)
      drawEndArrow(
        strands,
        state.drawEnd === "start" ? "end" : "start",
        "--accent",
      );
    return;
  }

  const opposite = anchor.i === 0 ? active.points.length - 1 : 0;
  const to =
    hc.kind === "close" ? active.points[opposite] : hc.path.points[hc.i];
  ctx.beginPath();
  ctx.arc(to.x, to.y, 7 * s, 0, Math.PI * 2);
  ctx.stroke();
}

// Preview the cut a ⌥-click would make by highlighting the whole segment that
// would be removed — the curve piece between points[seg] and points[seg+1]. A
// cut deletes that entire edge, so we light up the edge, not a single spot.
// The segment is every solved strand tagged with this `seg` (spiro subdivides
// one segment into several strands).
function drawCutPreview() {
  if (!state.hoverCut) return;
  const { path, seg } = state.hoverCut;
  const { strands } = solvePath(path.points, path.closed);
  ctx.strokeStyle = getVar("--accent");
  ctx.lineWidth = 4 / view.scale;
  ctx.lineCap = "round";
  ctx.beginPath();
  for (const s of strands) {
    if (s.seg !== seg) continue;
    ctx.moveTo(s.start.x, s.start.y);
    if (s.order === 3)
      ctx.bezierCurveTo(s.c1.x, s.c1.y, s.c2.x, s.c2.y, s.end.x, s.end.y);
    else if (s.order === 2)
      ctx.quadraticCurveTo(s.c1.x, s.c1.y, s.end.x, s.end.y);
    else ctx.lineTo(s.end.x, s.end.y);
  }
  ctx.stroke();
  ctx.lineCap = "butt";
}

/* ------------------------------ View ------------------------------ */

// Zoom about a screen point, keeping the world point under it fixed.
function zoomAt(sx: number, sy: number, factor: number) {
  const before = screenToWorld(sx, sy);
  view.scale = clamp(view.scale * factor, MIN_SCALE, MAX_SCALE);
  view.x = sx - before.x * view.scale;
  view.y = sy - before.y * view.scale;
  render();
}

// Reset to 100% and centre all content (or the origin when empty).
function resetView() {
  view.scale = 1;
  const pts = allPoints();
  if (pts.length) {
    const b = pointBounds(pts);
    view.x = canvas.clientWidth / 2 - (b.minx + b.maxx) / 2;
    view.y = canvas.clientHeight / 2 - (b.miny + b.maxy) / 2;
  } else {
    view.x = 0;
    view.y = 0;
  }
  render();
}

function pointBounds(pts: readonly Vec[]): Bounds {
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  return {
    minx: Math.min(...xs),
    maxx: Math.max(...xs),
    miny: Math.min(...ys),
    maxy: Math.max(...ys),
  };
}

function updateViewLabel() {
  zoomLabel.textContent = `${Math.round(view.scale * 100)}%`;
}

/* ----------------------------- Cursor ----------------------------- */

let currentCursor = "";
function cursorFor(screen: Vec): string {
  if (isPanning) return "grabbing";
  if (spaceHeld) return "grab";
  if (state.dragging) return "grabbing";
  // Select: the oversized arrow, grabbing a point on hover. No pen/insert/cut.
  if (state.tool === "select") {
    return hitTest(screenToWorld(screen.x, screen.y)) ? "grab" : "select";
  }
  // Pen: reflect what a click would do — delete a point (⌥ over an interior point
  // or the anchor), join/close, grab an endpoint, insert/cut, or draw.
  if (state.hoverConnect) return "pointer";
  const hit = hitTest(screenToWorld(screen.x, screen.y));
  if (hit) return altHeld && altDeletable(hit) ? "trash" : "grab";
  if (curveHit(screen)) return altHeld ? "cut" : "insert";
  return "pen";
}
function refreshCursor() {
  const name = cursorFor(lastMouse);
  if (name === currentCursor) return;
  currentCursor = name;
  canvas.style.cursor =
    name === "pen"
      ? PEN_CURSOR
      : name === "insert"
        ? INSERT_CURSOR
        : name === "cut"
          ? CUT_CURSOR
          : name === "trash"
            ? TRASH_CURSOR
            : name === "select"
              ? SELECT_CURSOR
              : name;
}

/* ----------------------------- UI --------------------------------- */

function updateStatus() {
  const sel = state.selection;
  const statusEl = byId("status");
  // The readout earns its place only when it has something actionable to say:
  // a multi-selection count, or the single focused point (a selection, or the
  // draw anchor). An idle canvas reports nothing — the box hides rather than
  // narrating an ambient "N splines · M points" total the user rarely acts on.
  let text: string | null = null;
  if (state.tool === "select" && sel.length > 1) {
    text = `${sel.length} points selected`;
  } else {
    const focus = state.tool === "select" ? sel[0] : drawAnchor();
    if (focus) {
      const { path, i } = focus;
      const n = state.paths.indexOf(path) + 1;
      text = `spline ${n} · pt ${i + 1}/${path.points.length} · ${TYPE_LABEL[path.points[i].type] ?? path.points[i].type}`;
    }
  }
  statusEl.hidden = text === null;
  if (text !== null) statusEl.textContent = text;

  // In Select with points chosen, the toggle reflects the selection's type — the
  // shared type if they all match, otherwise nothing (a mixed selection is
  // indeterminate). Otherwise it reflects the brush (the type given to new points).
  const editing = state.tool === "select" && sel.length > 0;
  let shownType: PointType | null = state.activeType;
  if (editing) {
    const types = new Set(sel.map((s) => s.path.points[s.i].type));
    shownType = types.size === 1 ? [...types][0] : null;
  }
  document
    .querySelectorAll<HTMLElement>("#type-buttons button")
    .forEach((b) => {
      b.classList.toggle("active", b.dataset.type === shownType);
    });

  // Context line spells out the current role of the type control: retype the
  // selection (Select) or set the brush for new points (Pen).
  byId("type-context").textContent = editing
    ? sel.length > 1
      ? `Editing ${sel.length} points; changing type retypes them.`
      : `Editing point ${sel[0].i + 1}; changing type retypes it.`
    : "Sets the type for new points.";
  // Plain-language description of the active type (unless hovering a segment).
  if (!hoverType) {
    byId("type-desc").textContent = TYPE_DESC[state.activeType] ?? "";
  }
}

function updatePathControls() {
  // The draw-end swap (⇆) lives in the edit toolbar; it only applies while
  // drawing an open spline with 2+ points (two ends to choose between). Its
  // tooltip names the end a click would switch to.
  const a = state.activePath;
  const usable =
    state.tool === "draw" && a && !a.closed && a.points.length >= 2;
  drawEndBtn.hidden = !usable;
  if (usable) {
    drawEndBtn.title =
      state.drawEnd === "end" ? "Draw from the start" : "Draw from the end";
  }
}

/* ------------------------------- Tips ----------------------------- */
// A single onboarding hint in the top-center banner: ⌥ (Option) is the pen's
// hidden modifier — ⌥-click to delete a point, cut the curve, or draw from an
// endpoint — and nothing else in the UI reveals it. It waits for a real curve
// to act on, and the scissors/trash cursors teach the specifics once the user
// holds ⌥. It retires two ways: the × dismisses it immediately and for good, or
// it auto-retires after being shown in TIP_MAX_SHOWS separate sessions, so a
// returning user is never nagged. "Reset tips" brings it back. (The list is
// priority-ordered, leaving room to add more tips later.)
const TIPS_KEY = "eddy:dismissedTips";
const TIP_SHOWS_KEY = "eddy:tipShows";
const TIP_MAX_SHOWS = 2;
const TIPS: Tip[] = [
  {
    id: "option-modifier",
    text: "Hold ⌥ (Option) to change what the pen does.",
    when: () => state.tool === "draw" && allPoints().length >= 2,
  },
];

function loadJSON<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? "null") as T) ?? fallback;
  } catch {
    return fallback;
  }
}
function saveJSON(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable — the preference just won't survive a reload */
  }
}

const savedDismissed = loadJSON<string[]>(TIPS_KEY, []);
const dismissedTips = new Set<string>(
  Array.isArray(savedDismissed) ? savedDismissed : [],
);
const tipShows = loadJSON<Record<string, number>>(TIP_SHOWS_KEY, {}); // { [id]: session-show count }

// Snapshot the used-up tips at load. Judging retirement from this snapshot (not
// the live count) means bumping a tip's count when it shows never yanks it away
// mid-session — the bump only takes effect on the next visit.
const retiredTips = new Set(
  TIPS.filter((t) => (tipShows[t.id] ?? 0) >= TIP_MAX_SHOWS).map((t) => t.id),
);
const countedTips = new Set<string>(); // tips already counted once this session

function persistDismissedTips() {
  saveJSON(TIPS_KEY, [...dismissedTips]);
}

// The tip to show now: the first whose context holds that the user hasn't
// dismissed and that hasn't auto-retired from earlier sessions.
function activeTip(): Tip | null {
  return (
    TIPS.find(
      (t) => !dismissedTips.has(t.id) && !retiredTips.has(t.id) && t.when(),
    ) ?? null
  );
}

// Count a tip as shown at most once per session; the running total is what
// eventually auto-retires it.
function recordTipShown(id: string) {
  if (countedTips.has(id)) return;
  countedTips.add(id);
  tipShows[id] = (tipShows[id] ?? 0) + 1;
  saveJSON(TIP_SHOWS_KEY, tipShows);
}

function updateNotice() {
  // One banner, clear precedence: a solve alert (hard, not dismissible) wins
  // over an onboarding tip (dismissible), and most of the time it's neither.
  const warn = state.solveError;
  const tip = warn ? null : activeTip();
  noticeEl.hidden = !(warn || tip);
  noticeEl.classList.toggle("warn", warn);
  noticeDismissEl.hidden = !tip;
  if (noticeEl.hidden) return;
  noticeTextEl.textContent = warn
    ? "Couldn't solve a spline. Try moving its points apart."
    : (tip?.text ?? "");
  if (tip) {
    noticeDismissEl.dataset.tipId = tip.id;
    recordTipShown(tip.id);
  }
}

// Re-render when the OS switches between light and dark so the canvas (which
// reads its colours from CSS variables) picks up the new theme immediately.
window
  .matchMedia("(prefers-color-scheme: dark)")
  .addEventListener("change", render);

/* ------------------------- Persistence ---------------------------- */
// Silently auto-save the current drawing to localStorage so it survives a
// reload. Only the document (state.paths) is stored — the same JSON the history
// system snapshots, wrapped in a version envelope so a future schema change can
// migrate an old save instead of discarding it. View, selection, and tool state
// are transient.

const STORAGE_KEY = "eddy:drawing";
// A save we can't read (corrupt, from a newer deploy, or unmigratable) is
// stashed here before startup overwrites the main key, so a bad schema guess
// never silently destroys a returning user's in-progress work.
const BACKUP_KEY = "eddy:drawing:backup";

// Current document schema version. The persisted payload is a version envelope
// — { version, paths } — so a future deploy that changes the document shape can
// migrate a returning user's drawing instead of discarding it. Bump this
// whenever the shape of `paths` changes, and add the matching MIGRATIONS step.
const SCHEMA_VERSION = 1;

// Ordered migrations: MIGRATIONS[n] takes a v(n) `paths` value and returns the
// v(n+1) shape. loadSaved() replays them in order, so a future shape change is
// a one-function addition here rather than a rewrite of the loader.
//
// v0 is the legacy bare-array payload (no envelope) shipped before versioning;
// the shape was identical to v1, so the step only re-labels it. When the shape
// next changes, bump SCHEMA_VERSION to 2 and add a `1:` entry that upgrades it.
const MIGRATIONS: Record<number, Migration> = {
  0: (paths) => paths,
};

// Persist a JSON snapshot of the paths inside the version envelope. Guarded
// because localStorage can be unavailable (private mode) or throw on quota; a
// failed save must never break editing. `snap` is already valid JSON (the same
// string the history system snapshots), so it's spliced in directly rather than
// re-parsed on every commit.
function persist(snap: string) {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      `{"version":${SCHEMA_VERSION},"paths":${snap}}`,
    );
  } catch {
    /* storage unavailable or full — carry on without saving */
  }
}

// Preserve an unreadable payload under the backup key, then report "no save".
// Best-effort: if the backup write itself fails we still fail safe by returning
// null rather than clobbering nothing we could keep.
function backupAndDiscard(raw: string): null {
  try {
    localStorage.setItem(BACKUP_KEY, raw);
  } catch {
    /* can't back up — nothing more we can do */
  }
  return null;
}

// The saved paths (migrated up to the current schema), or null if nothing
// usable is stored. Any parse error, unexpected shape, newer-than-known
// version, or failed migration is treated as "no save" — the offending payload
// is stashed rather than restored — so startup never crashes or loses work.
function loadSaved(): PersistedDoc | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return backupAndDiscard(raw);
  }

  // Unwrap the envelope. A legacy save is a bare array with no envelope — treat
  // it as version 0. Anything else must carry a numeric version and a paths
  // array; a shape we don't recognise is not something we can safely restore.
  let version: number;
  let paths: Path[];
  if (Array.isArray(data)) {
    version = 0;
    paths = data;
  } else if (
    data &&
    typeof data === "object" &&
    typeof (data as Record<string, unknown>).version === "number" &&
    Array.isArray((data as Record<string, unknown>).paths)
  ) {
    version = (data as { version: number }).version;
    paths = (data as { paths: Path[] }).paths;
  } else {
    return backupAndDiscard(raw);
  }

  // A save from a newer deploy (version ahead of ours) predates the migrations
  // that would understand it — don't guess at its shape.
  if (version > SCHEMA_VERSION) return backupAndDiscard(raw);

  // Replay migrations up to the current schema. A missing step (should never
  // happen) or one that throws means the data can't be upgraded safely.
  try {
    for (let v = version; v < SCHEMA_VERSION; v++) {
      const migrate = MIGRATIONS[v];
      if (!migrate) return backupAndDiscard(raw);
      paths = migrate(paths);
    }
  } catch {
    return backupAndDiscard(raw);
  }

  return Array.isArray(paths) ? paths : null;
}

// First-load entry point: restore the auto-saved drawing if there is
// one, otherwise seed an empty history baseline. Either way commit() runs, which
// establishes history[0] and re-saves (a no-op write for the restored case).
function restoreSaved() {
  const saved = loadSaved();
  if (saved?.length) {
    state.paths = saved;
    state.activePath = null;
    clearSelection();
    // A returning user is editing existing work, not starting a new stroke — open
    // in Select so a stray first click doesn't silently append a point.
    state.tool = "select";
    render();
  }
  commit();
}

/* --------------------------- History ------------------------------ */
// Snapshot-based undo/redo of the document (the paths). Each entry also records
// the draw anchor (active path index + draw end) as it was when committed, so
// undo/redo restore where you were drawing even across structural changes.

let history: HistoryEntry[] = [];
let histIndex = -1;

const snapshot = (): string => JSON.stringify(state.paths);

// Record the current state as a new history entry (no-op if the paths are unchanged).
function commit() {
  const snap = snapshot();
  if (histIndex >= 0 && history[histIndex].snap === snap) return;
  history = history.slice(0, histIndex + 1);
  history.push({
    snap,
    activeIdx: state.activePath ? state.paths.indexOf(state.activePath) : -1,
    drawEnd: state.drawEnd,
  });
  histIndex = history.length - 1;
  updateHistoryButtons();
  persist(snap); // auto-save on every committed edit
}

function restore(entry: HistoryEntry) {
  // Keep the *current* selection across undo/redo by re-binding it by index.
  const selRefs = state.selection.map((s) => ({
    pathIdx: state.paths.indexOf(s.path),
    i: s.i,
  }));

  state.paths = JSON.parse(entry.snap) as Path[];
  state.dragging = null;
  state.marquee = null;
  isMarquee = false;

  // Restore the draw anchor from the entry's own recorded index/end — not by
  // remapping the current activePath, whose index can have shifted since (e.g. a
  // join removes a path, sliding every later path's index down by one).
  state.activePath =
    entry.activeIdx >= 0 && entry.activeIdx < state.paths.length
      ? state.paths[entry.activeIdx]
      : null;
  state.drawEnd = entry.drawEnd;

  state.selection = [];
  for (const r of selRefs) {
    const path =
      r.pathIdx >= 0 && r.pathIdx < state.paths.length
        ? state.paths[r.pathIdx]
        : null;
    if (path && r.i >= 0 && r.i < path.points.length) {
      state.selection.push({ path, i: r.i });
    }
  }

  render();
}

function undo() {
  if (histIndex <= 0) return;
  restore(history[--histIndex]);
  updateHistoryButtons();
}
function redo() {
  if (histIndex >= history.length - 1) return;
  restore(history[++histIndex]);
  updateHistoryButtons();
}
function updateHistoryButtons() {
  undoBtn.disabled = histIndex <= 0;
  redoBtn.disabled = histIndex >= history.length - 1;
}

/* -------------------------- Interaction --------------------------- */

canvas.addEventListener("pointerdown", (e) => {
  lastMouse = eventPos(e);
  altHeld = e.altKey;
  pressScreen = { x: lastMouse.x, y: lastMouse.y };
  pointerMoved = false;
  drawPress = null;

  // Pan with space+drag or the middle mouse button.
  if (spaceHeld || e.button === 1) {
    e.preventDefault();
    isPanning = true;
    panStart = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
    canvas.setPointerCapture(e.pointerId);
    refreshCursor();
    return;
  }
  if (e.button !== 0) return;

  const world = screenToWorld(lastMouse.x, lastMouse.y);
  const hit = hitTest(world);

  // The active tool decides what the press means; capture/refresh/render is shared.
  if (state.tool === "draw") onDrawPointerDown(world, hit);
  else onSelectPointerDown(e, world, hit);

  canvas.setPointerCapture(e.pointerId);
  refreshCursor();
  render();
});

// DRAW: create and extend paths. The highlight + arrow track the draw anchor
// (the endpoint we extend from), never the point you happen to press — so
// nudging a point is a transient edit that doesn't disturb where you're drawing.
function onDrawPointerDown(world: Vec, hit: PointRef | null) {
  if (hit) {
    // Arm a drag on the pressed point; defer its click action to pointerup so a
    // drag moves the point while a clean click still resumes/closes/joins.
    const isEndpoint =
      !hit.path.closed && (hit.i === 0 || hit.i === hit.path.points.length - 1);
    state.dragging = { path: hit.path, i: hit.i };
    dragLast = world;
    drawPress = { path: hit.path, i: hit.i, isEndpoint };
    return;
  }

  const insert = curveHit(lastMouse);
  if (insert && altHeld) {
    // ⌥-click the curve to cut it: open a closed loop, or split an open path.
    cutAt(insert.path, insert.seg);
    return;
  }
  if (insert) {
    // Insert a point into the curve under the cursor (open or closed path).
    insert.path.points.splice(insert.index, 0, {
      x: insert.world.x,
      y: insert.world.y,
      type: state.activeType,
    });
    state.dragging = { path: insert.path, i: insert.index };
    dragLast = world;
    return;
  }
  // Empty canvas: append to the active open path (at the draw end), or start a new one.
  let path = state.activePath;
  if (!path || path.closed) {
    path = { points: [], closed: false };
    state.paths.push(path);
    state.activePath = path;
    state.drawEnd = "end";
  }
  const pt: Point = { x: world.x, y: world.y, type: state.activeType };
  let i: number;
  if (state.drawEnd === "start") {
    path.points.unshift(pt);
    i = 0;
  } else {
    path.points.push(pt);
    i = path.points.length - 1;
  }
  state.dragging = { path, i }; // the new point is the anchor; drag to position it
  dragLast = world;
}

// SELECT: choose and move points. Never arms drawing.
function onSelectPointerDown(e: MouseEvent, world: Vec, hit: PointRef | null) {
  if (hit) {
    if (e.shiftKey) {
      toggleSelection(hit.path, hit.i); // add or remove from a multi-selection
    } else if (!isSelected(hit.path, hit.i)) {
      selectSingle(hit.path, hit.i); // plain click replaces the selection…
    } // …but a plain click on an already-selected point keeps the set, to drag it.

    if (isSelected(hit.path, hit.i)) {
      state.dragging = { path: hit.path, i: hit.i };
      dragLast = world;
    } else {
      state.dragging = null; // shift-clicked it off — nothing to drag
    }
    return;
  }
  // Empty press → marquee. Plain replaces the selection, Shift adds to it. A curve
  // press counts as empty (insert/cut are Pen-only), so nothing else claims it.
  isMarquee = true;
  state.marquee = { a: { ...world }, b: { ...world }, additive: e.shiftKey };
}

// The Draw action for a clean click (no drag) on a point `hit`: join/close/switch
// while anchored, otherwise resume drawing from an open endpoint. Interior points
// are a no-op.
function drawClickAction(hit: PointRef) {
  const role = endpointRole(hit);
  if (role) {
    if (role.kind === "close") closeActive();
    else if (role.kind === "switch") setDrawEnd(hit.i === 0 ? "start" : "end");
    else if (role.kind === "drawFrom")
      drawFromEndpoint(hit); // ⌥: draw from it, don't join
    else connectTo(hit);
    return;
  }
  // ⌥-click deletes an interior point or the point you're drawing from (the
  // anchor); the curve re-solves and heals the gap. Connect-context endpoints
  // are handled by endpointRole above, so ⌥ keeps its meaning there.
  if (altHeld && altDeletable(hit)) {
    deletePointAt(hit.path, hit.i);
    return;
  }
  if (
    !hit.path.closed &&
    (hit.i === 0 || hit.i === hit.path.points.length - 1)
  ) {
    drawFromEndpoint(hit);
  }
}

// Remove one point (⌥-click in Draw). The remaining points re-solve, so the
// curve heals through the gap; a path emptied of points is dropped.
function deletePointAt(path: Path, i: number) {
  path.points.splice(i, 1);
  if (path.points.length === 0) {
    state.paths.splice(state.paths.indexOf(path), 1);
    if (state.activePath === path) {
      state.activePath = null;
      state.drawEnd = "end";
    }
  }
  state.hoverConnect = null;
  state.hoverDraw = null;
  refreshCursor();
  render();
  commit();
}

// Make `hit` (an open endpoint) the active anchor and draw from it.
function drawFromEndpoint(hit: PointRef) {
  state.activePath = hit.path;
  state.drawEnd = hit.i === 0 && hit.path.points.length > 1 ? "start" : "end";
  render();
}

canvas.addEventListener("pointermove", (e) => {
  lastMouse = eventPos(e);
  altHeld = e.altKey;

  if (isPanning && panStart) {
    view.x = panStart.vx + (e.clientX - panStart.x);
    view.y = panStart.vy + (e.clientY - panStart.y);
    render();
    return;
  }
  if (isMarquee && state.marquee) {
    state.marquee.b = screenToWorld(lastMouse.x, lastMouse.y);
    render();
    return;
  }
  if (state.dragging) {
    const dragging = state.dragging;
    // Ignore sub-threshold jitter so a click stays a click (this is how a Draw
    // point-press decides between "move the point" and "resume/close/join").
    if (!pointerMoved) {
      if (
        pressScreen &&
        Math.hypot(lastMouse.x - pressScreen.x, lastMouse.y - pressScreen.y) <
          DRAG_THRESHOLD
      )
        return;
      pointerMoved = true;
      state.hoverConnect = null; // it's a drag, not a click-to-connect
      // With nothing being drawn, grabbing an endpoint starts drawing from it
      // (so you can reposition it and keep going). Grabbing an interior point,
      // or dragging while already drawing, leaves the anchor untouched.
      if (
        state.tool === "draw" &&
        drawPress &&
        drawPress.isEndpoint &&
        !drawAnchor()
      ) {
        state.activePath = drawPress.path;
        state.drawEnd =
          drawPress.i === 0 && drawPress.path.points.length > 1
            ? "start"
            : "end";
      }
      dragLast = screenToWorld(lastMouse.x, lastMouse.y); // start the delta from here — no jump
      render();
      return;
    }
    // Move the dragged point(s) by the pointer delta. In Select the whole
    // selection travels together; in Draw only the grabbed point moves, so the
    // draw anchor's highlight/arrow stay where they are.
    const world = screenToWorld(lastMouse.x, lastMouse.y);
    const dx = world.x - (dragLast?.x ?? world.x);
    const dy = world.y - (dragLast?.y ?? world.y);
    const moving: PointRef[] =
      state.tool === "select" ? state.selection : [dragging];
    for (const s of moving) {
      const p = s.path.points[s.i];
      p.x += dx;
      p.y += dy;
    }
    dragLast = world;
    render();
    return;
  }

  updateHoverConnect();
  updateHoverCut();
  refreshCursor();
});

const sameHover = (a: HoverConnect | null, b: HoverConnect | null): boolean =>
  a === b ||
  (!!a && !!b && a.path === b.path && a.i === b.i && a.kind === b.kind);
const samePt = (a: PointRef | null, b: PointRef | null): boolean =>
  a === b || (!!a && !!b && a.path === b.path && a.i === b.i);

// Recompute the Draw hover affordances: which endpoint a click would join/close/
// switch to (hoverConnect), and — for an endpoint of a path we're not currently
// drawing — the "draw from here" endpoint (hoverDraw, #3). Depends on ⌥ and
// "connect by default", so it also runs on ⌥ changes.
function updateHoverConnect() {
  let hover: HoverConnect | null = null;
  let hoverDraw: PointRef | null = null;
  if (state.tool === "draw") {
    const hit = hitTest(screenToWorld(lastMouse.x, lastMouse.y));
    if (drawAnchor()) {
      const role = hit && endpointRole(hit);
      // drawFrom previews as the "draw from here" arrow, like a plain resume;
      // the others (close/switch/join) show their own connect markers.
      if (role && role.kind === "drawFrom")
        hoverDraw = { path: hit.path, i: hit.i };
      else if (role) hover = { path: hit.path, i: hit.i, kind: role.kind };
    }
    // A free endpoint that isn't a join/close/switch target and isn't the current
    // anchor: a click there starts/resumes drawing, previewed with the arrow.
    if (
      !hover &&
      !hoverDraw &&
      hit &&
      !hit.path.closed &&
      (hit.i === 0 || hit.i === hit.path.points.length - 1)
    ) {
      const a = drawAnchor();
      if (!a || a.path !== hit.path || a.i !== hit.i)
        hoverDraw = { path: hit.path, i: hit.i };
    }
  }
  if (
    !sameHover(hover, state.hoverConnect) ||
    !samePt(hoverDraw, state.hoverDraw)
  ) {
    state.hoverConnect = hover;
    state.hoverDraw = hoverDraw;
    render();
  }
}

type CutRef = { path: Path; seg: number };
const sameCut = (a: CutRef | null, b: CutRef | null): boolean =>
  a === b || (!!a && !!b && a.path === b.path && a.seg === b.seg);

// Recompute which segment a ⌥-click would cut out. Only offered while ⌥ is held
// and the cursor is over a curve (not a point), so it also runs on ⌥ changes.
function updateHoverCut() {
  let cut: CutRef | null = null;
  if (
    state.tool === "draw" &&
    altHeld &&
    !state.dragging &&
    !hitTest(screenToWorld(lastMouse.x, lastMouse.y))
  ) {
    const c = curveHit(lastMouse);
    if (c) cut = { path: c.path, seg: c.seg };
  }
  if (!sameCut(cut, state.hoverCut)) {
    state.hoverCut = cut;
    render();
  }
}

canvas.addEventListener("pointerup", (e) => {
  lastMouse = eventPos(e);
  if (isPanning) {
    isPanning = false;
  } else if (isMarquee) {
    finishMarquee();
  } else if (state.dragging) {
    state.dragging = null;
    if (state.tool === "draw" && drawPress && !pointerMoved) {
      drawClickAction(drawPress); // a clean click on a point → the deferred pen action
    } else {
      commit(); // an add/insert/move gesture — no-op if nothing actually changed
    }
    drawPress = null;
    // A drag clears the connect/draw-from affordance mid-move; recompute it at the
    // release point so it re-surfaces immediately (no pointermove fires until the
    // mouse actually moves again — e.g. after nudging another spline's endpoint).
    updateHoverConnect();
    updateHoverCut();
  }
  canvas.releasePointerCapture(e.pointerId);
  refreshCursor();
});

// A canceled pointer stream (touch interrupted, browser gesture takeover, the
// window losing the pointer) never delivers a pointerup, which would otherwise
// leave a pan/marquee/drag half-open. Abort the in-progress gesture cleanly. A
// cancel isn't a click, so the deferred draw action is dropped, not performed;
// any point add/move already applied is committed (a no-op if nothing changed).
canvas.addEventListener("pointercancel", (e) => {
  const wasDragging = !!state.dragging;
  isPanning = false;
  isMarquee = false;
  state.marquee = null;
  state.dragging = null;
  drawPress = null;
  pointerMoved = false;
  try {
    canvas.releasePointerCapture(e.pointerId);
  } catch {
    /* capture may already be lost when the cancel fires */
  }
  if (wasDragging) commit();
  refreshCursor();
  render();
});

// Double-click a point (Select tool) to select its whole path (#5).
canvas.addEventListener("dblclick", (e) => {
  if (state.tool !== "select") return;
  const pos = eventPos(e);
  const hit = hitTest(screenToWorld(pos.x, pos.y));
  if (!hit) return;
  state.selection = hit.path.points.map((_, i) => ({ path: hit.path, i }));
  render();
});

// Resolve a Select-tool rubber-band. A plain marquee replaces the selection with
// the points inside; a Shift-marquee adds them. With no movement (a plain click
// on empty), the plain case clears the selection and the Shift case leaves it be.
// Selection isn't part of the document, so this never touches history.
function finishMarquee() {
  if (!state.marquee) return;
  const { a, b, additive } = state.marquee;
  const minx = Math.min(a.x, b.x),
    maxx = Math.max(a.x, b.x);
  const miny = Math.min(a.y, b.y),
    maxy = Math.max(a.y, b.y);
  const moved = maxx - minx > 0.01 || maxy - miny > 0.01;
  const inside: PointRef[] = [];
  if (moved) {
    for (const path of state.paths) {
      path.points.forEach((p, i) => {
        if (p.x >= minx && p.x <= maxx && p.y >= miny && p.y <= maxy)
          inside.push({ path, i });
      });
    }
  }
  if (additive) {
    for (const s of inside)
      if (!isSelected(s.path, s.i)) state.selection.push(s);
  } else {
    state.selection = inside;
  }
  isMarquee = false;
  state.marquee = null;
  render();
}

// Wheel: pan by default; zoom (about the cursor) with ctrl/cmd or a pinch.
canvas.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const pos = eventPos(e);
      zoomAt(pos.x, pos.y, Math.exp(-e.deltaY * 0.01));
    } else {
      view.x -= e.deltaX;
      view.y -= e.deltaY;
      render();
    }
  },
  { passive: false },
);

window.addEventListener("keydown", (e) => {
  if (e.key === "Alt") {
    altHeld = true;
    updateHoverConnect(); // re-preview close ⇄ switch under the cursor
    updateHoverCut(); // ⌥ down over a curve → preview the cut
    refreshCursor();
    return;
  }
  const mod = e.metaKey || e.ctrlKey;
  if (mod && (e.key === "z" || e.key === "Z")) {
    e.preventDefault();
    e.shiftKey ? redo() : undo();
    return;
  }
  if (mod && (e.key === "y" || e.key === "Y")) {
    e.preventDefault();
    redo();
    return;
  }
  if (mod && (e.key === "a" || e.key === "A")) {
    // Switch to Select first (it may seed the selection from the draw anchor),
    // then override with every point across all paths.
    e.preventDefault();
    setTool("select");
    state.selection = state.paths.flatMap((p) =>
      p.points.map((_, i) => ({ path: p, i })),
    );
    render();
    return;
  }
  if (mod) return; // leave other shortcuts (copy/paste/etc.) alone

  if (e.key === "Escape") {
    // Draw: finish the active stroke. Select: clear the selection.
    if (state.tool === "draw") stopDrawing();
    else {
      clearSelection();
      render();
    }
  } else if (e.key === "d" || e.key === "D") {
    if (document.activeElement?.tagName === "BUTTON")
      (document.activeElement as HTMLElement).blur();
    setTool("draw");
  } else if (e.key === "a" || e.key === "A") {
    // Plain A picks the Select tool (⌘/Ctrl+A — select all — is handled above).
    if (document.activeElement?.tagName === "BUTTON")
      (document.activeElement as HTMLElement).blur();
    setTool("select");
  } else if (e.key === " ") {
    if (document.activeElement?.tagName === "BUTTON")
      (document.activeElement as HTMLElement).blur();
    e.preventDefault();
    spaceHeld = true;
    refreshCursor();
  } else if (e.key === "Backspace" || e.key === "Delete") {
    e.preventDefault();
    deleteSelected();
  } else if (e.key >= "1" && e.key <= "3") {
    setType(POINT_TYPES[+e.key - 1]);
  }
});

window.addEventListener("keyup", (e) => {
  if (e.key === " ") {
    spaceHeld = false;
    refreshCursor();
  } else if (e.key === "Alt") {
    altHeld = false;
    updateHoverConnect();
    updateHoverCut(); // ⌥ up → drop the cut preview
    refreshCursor();
  }
});

// A held modifier can get stuck if focus leaves mid-press (e.g. ⌥-Tab).
window.addEventListener("blur", () => {
  if (spaceHeld || altHeld) {
    spaceHeld = false;
    altHeld = false;
    updateHoverConnect();
    updateHoverCut();
    refreshCursor();
  }
});

/* --------------------------- Commands ----------------------------- */

// Stop appending to the active spline (next empty click starts a new one) and
// clear the selection — Escape returns to a clean "nothing in progress" state.
function stopDrawing() {
  if (!state.activePath && state.selection.length === 0) return;
  state.activePath = null;
  state.drawEnd = "end";
  clearSelection();
  state.hoverConnect = null;
  state.hoverDraw = null;
  state.hoverCut = null;
  refreshCursor();
  render();
}

// Merge the clicked spline into the active one at the drawing end. The other
// spline's points are oriented so its clicked endpoint meets our anchor, then
// spliced on; its far endpoint becomes the merged spline's new drawing end.
function connectTo(hit: PointRef) {
  const active = state.activePath;
  if (!active) return;
  const other = hit.path;
  const clickedHead = hit.i === 0;
  if (state.drawEnd === "end") {
    // Append after our tail; clicked endpoint must come first.
    const seq = clickedHead
      ? other.points.slice()
      : other.points.slice().reverse();
    active.points = active.points.concat(seq);
  } else {
    // Prepend before our head; clicked endpoint must come last.
    const seq = clickedHead
      ? other.points.slice().reverse()
      : other.points.slice();
    active.points = seq.concat(active.points);
  }
  state.paths.splice(state.paths.indexOf(other), 1);
  state.hoverConnect = null;
  refreshCursor();
  render();
  commit();
}

// Close the active spline into a loop by clicking its own start point.
function closeActive() {
  if (!state.activePath) return;
  state.activePath.closed = true;
  state.activePath = null; // a loop has no free end to extend
  state.drawEnd = "end";
  clearSelection();
  state.hoverConnect = null;
  refreshCursor();
  render();
  commit();
}

// Cut the curve at the segment leaving control point `seg` (the edge between
// points[seg] and points[seg+1], wrapping on a closed loop). Removing one edge
// from a closed loop (a cycle) leaves a single open path; removing an interior
// edge from an open path (a chain) splits it into two. Same operation, and the
// path's topology decides the outcome.
function cutAt(path: Path, seg: number) {
  const pts = path.points;
  const n = pts.length;
  if (path.closed) {
    if (n < 3) return; // not a real loop; nothing to open
    // Rotate so the point after the cut becomes the new start, then drop closure.
    // Cutting the wrap edge (seg === n-1) rotates by 0 — just opens in place.
    const cut = (seg + 1) % n;
    path.points = pts.slice(cut).concat(pts.slice(0, cut));
    path.closed = false;
    // Reopened — make it the active spline so drawing can continue from the tail.
    state.activePath = path;
    state.drawEnd = "end";
  } else {
    // Split into two open paths at the edge; both halves keep at least one point.
    const a = { points: pts.slice(0, seg + 1), closed: false };
    const b = { points: pts.slice(seg + 1), closed: false };
    state.paths.splice(state.paths.indexOf(path), 1, a, b);
    state.activePath = null; // a plain cut — not extending either half
    clearSelection();
  }
  state.dragging = null;
  state.hoverConnect = null;
  state.hoverCut = null;
  refreshCursor();
  render();
  commit();
}

// Switch which end of the active spline new points extend from (the anchor
// highlight + arrow follow drawEnd, so join/close become available from that end).
function setDrawEnd(end: DrawEnd) {
  const a = state.activePath;
  if (!a || a.closed || a.points.length < 2) return;
  state.drawEnd = end;
  state.hoverConnect = null;
  refreshCursor();
  render();
}

function setType(type: PointType) {
  // The tool decides the role: with the Select tool and points chosen, retype
  // every selected point (leaving the brush alone); otherwise set the Pen brush
  // for new points without rewriting anything already placed.
  if (state.tool === "select" && state.selection.length) {
    for (const s of state.selection) s.path.points[s.i].type = type;
    render();
    commit();
  } else {
    state.activeType = type;
    render(); // brush change; nothing to undo
  }
}

function deleteSelected() {
  if (state.selection.length === 0) return;
  // Group the selected indices by path and splice each path high-to-low so
  // earlier removals don't shift the indices still to be removed.
  const byPath = new Map<Path, number[]>();
  for (const s of state.selection) {
    const idxs = byPath.get(s.path) ?? [];
    if (idxs.length === 0) byPath.set(s.path, idxs);
    idxs.push(s.i);
  }
  for (const [path, idxs] of byPath) {
    idxs.sort((a, b) => b - a);
    for (const i of idxs) path.points.splice(i, 1);
    if (path.points.length === 0) {
      state.paths.splice(state.paths.indexOf(path), 1);
      if (state.activePath === path) state.activePath = null;
    }
  }
  clearSelection();
  render();
  commit();
}

/* ----------------------------- Export ----------------------------- */

const fmt = (n: number): number => Math.round(n * 100) / 100;

function strandBounds(strands: Strand[]): Bounds {
  const pts: Vec[] = [];
  for (const s of strands) {
    pts.push(s.start, s.end);
    if ("c1" in s) pts.push(s.c1);
    if ("c2" in s) pts.push(s.c2);
  }
  return pointBounds(pts);
}

function toSvgSubpath(strands: Strand[], closed: boolean): string {
  let d = `M ${fmt(strands[0].start.x)} ${fmt(strands[0].start.y)}`;
  for (const s of strands) {
    if (s.order === 3) {
      d += ` C ${fmt(s.c1.x)} ${fmt(s.c1.y)}, ${fmt(s.c2.x)} ${fmt(s.c2.y)}, ${fmt(s.end.x)} ${fmt(s.end.y)}`;
    } else if (s.order === 2) {
      d += ` Q ${fmt(s.c1.x)} ${fmt(s.c1.y)}, ${fmt(s.end.x)} ${fmt(s.end.y)}`;
    } else {
      d += ` L ${fmt(s.end.x)} ${fmt(s.end.y)}`;
    }
  }
  return closed ? `${d} Z` : d;
}

function exportSvg() {
  const subpaths: string[] = [];
  const all: Strand[] = [];
  for (const path of state.paths) {
    const { strands } = solvePath(path.points, path.closed);
    if (!strands.length) continue;
    subpaths.push(toSvgSubpath(strands, path.closed));
    all.push(...strands);
  }
  if (!all.length) return;

  // Export tight to the content, independent of the current pan/zoom.
  const pad = 8;
  const b = strandBounds(all);
  const w = fmt(b.maxx - b.minx + pad * 2);
  const h = fmt(b.maxy - b.miny + pad * 2);
  const vb = `${fmt(b.minx - pad)} ${fmt(b.miny - pad)} ${w} ${h}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${vb}">
  <path d="${subpaths.join(" ")}" fill="none" stroke="black" stroke-width="2"/>
</svg>
`;
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "spline.svg";
  a.click();
  URL.revokeObjectURL(url);
}

/* --------------------------- Wire up UI --------------------------- */

const typeButtons = byId("type-buttons");
const typeDescEl = byId("type-desc");
// dataset values on these buttons are authored in index.html as point types /
// tools, so the narrowing cast is safe.
const closestButton = (e: Event): HTMLButtonElement | null =>
  (e.target as HTMLElement | null)?.closest("button") ?? null;
typeButtons.addEventListener("click", (e) => {
  const t = closestButton(e);
  if (t) setType(t.dataset.type as PointType);
});
// Hovering a segment previews that type's description without committing;
// leaving the control restores the active type's description.
typeButtons.addEventListener("pointerover", (e) => {
  const t = closestButton(e);
  if (!t) return;
  hoverType = t.dataset.type as PointType;
  typeDescEl.textContent = TYPE_DESC[hoverType] ?? "";
});
typeButtons.addEventListener("pointerleave", () => {
  hoverType = null;
  typeDescEl.textContent = TYPE_DESC[state.activeType] ?? "";
});
byId<HTMLInputElement>("polygon-toggle").addEventListener("change", (e) => {
  state.showPolygon = (e.target as HTMLInputElement).checked;
  render();
});
connectDefaultToggle.addEventListener("change", (e) => {
  state.connectByDefault = (e.target as HTMLInputElement).checked;
  updateHoverConnect(); // the pending action under the cursor may have flipped
  refreshCursor();
});
// The ⇆ button swaps which end of the active spline new points extend from.
drawEndBtn.addEventListener("click", () =>
  setDrawEnd(state.drawEnd === "end" ? "start" : "end"),
);
byId("tool-seg").addEventListener("click", (e) => {
  const b = closestButton(e);
  if (b) setTool(b.dataset.tool as Tool);
});
byId("delete-btn").addEventListener("click", deleteSelected);
byId("export-btn").addEventListener("click", exportSvg);

undoBtn.addEventListener("click", undo);
redoBtn.addEventListener("click", redo);
byId("zoom-in").addEventListener("click", () =>
  zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 1.2),
);
byId("zoom-out").addEventListener("click", () =>
  zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 1 / 1.2),
);
zoomLabel.addEventListener("click", resetView);

// The tip banner's × retires that tip for good; "Reset tips" (in the How-to-use
// panel) brings them all back. Both just re-render the banner from the updated
// dismissed-set — no full redraw needed, since the drawing itself is unchanged.
noticeDismissEl.addEventListener("click", () => {
  const id = noticeDismissEl.dataset.tipId;
  if (!id) return;
  dismissedTips.add(id);
  persistDismissedTips();
  updateNotice();
});
byId("reset-tips").addEventListener("click", () => {
  dismissedTips.clear();
  persistDismissedTips();
  // Bring auto-retired tips back too: wipe the counts and this session's state.
  for (const id of Object.keys(tipShows)) delete tipShows[id];
  retiredTips.clear();
  countedTips.clear();
  saveJSON(TIP_SHOWS_KEY, tipShows);
  updateNotice();
});

// Build stamp (issue #17). __APP_VERSION__/__GIT_SHA__/__BUILD_TIME__ are frozen
// in at build time by Vite's `define` (see vite.config.js). Rendered into the
// sidebar footer so a bug report can quote the exact deployed build; the full
// build time rides along in the title tooltip.
const buildEl = document.getElementById("build");
if (buildEl) {
  buildEl.textContent = `v${__APP_VERSION__} · ${__GIT_SHA__}`;
  buildEl.title = `Eddy v${__APP_VERSION__} (${__GIT_SHA__}) — built ${__BUILD_TIME__}`;
}

// Licenses & attribution modal (issue #27). Eddy's own MIT terms plus the
// copyright + full license text of every third-party dependency bundled into
// the shipped JS. The list is generated at build time from the real module
// graph (see vite-plugin-licenses.js) and fetched lazily the first time the
// modal opens, so it can never drift from what actually ships — and the heavy
// license text stays out of the main bundle.
const licenseBtn = document.getElementById("license-btn");
const licenseDialog = document.getElementById(
  "license-dialog",
) as HTMLDialogElement | null;
if (
  licenseBtn &&
  licenseDialog &&
  typeof licenseDialog.showModal === "function"
) {
  const licenseBody = byId("license-body");
  const el = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string | null,
    text?: string | null,
  ): HTMLElementTagNameMap[K] => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };
  const link = (label: string, href: string) => {
    const a = el("a", "license-link", label);
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    return a;
  };

  // One dependency (or Eddy itself) → a collapsible entry.
  const renderEntry = (entry: LicenseEntry, open: boolean) => {
    const item = el("details", "license-item");
    if (open) item.open = true;

    const summary = el("summary");
    summary.append(el("span", "license-name", entry.name || "—"));
    const meta = [entry.version && `v${entry.version}`, entry.license]
      .filter(Boolean)
      .join(" · ");
    if (meta) summary.append(el("span", "license-meta", meta));
    item.append(summary);

    if (entry.publisher) item.append(el("p", "license-by", entry.publisher));

    const links = [];
    if (entry.homepage) links.push(link("Home", entry.homepage));
    if (entry.repository && entry.repository !== entry.homepage)
      links.push(link("Repository", entry.repository));
    if (links.length) {
      const row = el("p", "license-links");
      links.forEach((a, i) => {
        if (i) row.append(document.createTextNode(" · "));
        row.append(a);
      });
      item.append(row);
    }

    if (entry.texts?.length) {
      for (const t of entry.texts)
        item.append(el("pre", "license-text", t.text));
    } else {
      item.append(
        el(
          "p",
          "license-note",
          `Full license text not bundled by this package — see its homepage. SPDX: ${entry.license}.`,
        ),
      );
    }
    return item;
  };

  const section = (
    heading: string,
    entries: LicenseEntry[],
    openFirst: boolean,
  ) => {
    const sec = el("section", "license-section");
    sec.append(el("h3", null, heading));
    entries.forEach((e, i) => {
      sec.append(renderEntry(e, openFirst && i === 0));
    });
    return sec;
  };

  let loaded = false;
  const load = async () => {
    if (loaded) return;
    try {
      const res = await fetch("./third-party-licenses.json", {
        cache: "no-cache",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as LicenseData;
      licenseBody.replaceChildren();
      if (data.app) licenseBody.append(section("Eddy", [data.app], true));
      if (data.thirdParty?.length) {
        licenseBody.append(
          section("Bundled third-party code", data.thirdParty, false),
        );
      }
      if (!licenseBody.childElementCount) {
        licenseBody.append(
          el("p", "license-note", "No third-party code is bundled."),
        );
      }
      loaded = true;
    } catch {
      licenseBody.replaceChildren(
        el("p", "license-note", "Couldn’t load license information."),
      );
    }
  };

  licenseBtn.addEventListener("click", () => {
    load();
    licenseDialog.showModal();
  });
  byId("license-close").addEventListener("click", () => licenseDialog.close());
  // Click on the backdrop (outside the dialog box) closes it; Esc is native.
  licenseDialog.addEventListener("click", (e) => {
    if (e.target === licenseDialog) licenseDialog.close();
  });
}

// Initial sizing + first-load restore are driven by the ResizeObserver above,
// which fires once the canvas has a real layout size.
