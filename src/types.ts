/* ----------------------------- Types ------------------------------ */
// The document model (see docs/SPEC.md §1). Points live in world space; a Path
// is an ordered list of them plus a `closed` flag. These are the shapes the
// history snapshots and localStorage payload round-trip through JSON.

/**
 * The three knot types Eddy exposes (a strict subset of spiro's wider union).
 */
export type PointType = "corner" | "g2" | "g4";

/**
 * A bare world/screen coordinate, with no knot type — used for geometry.
 */
export interface Vec {
  x: number;
  y: number;
}

/**
 * A control point: a coordinate plus its knot type.
 */
export interface Point extends Vec {
  /** Stable identity, preserved across serialize/deserialize so undo/redo and autosave rebind the selection and draw anchor by id, never by a shifting array index. */
  id: string;

  type: PointType;
}

/**
 * A single spline: an ordered list of points and whether it forms a loop.
 */
export interface Path {
  points: Point[];
  closed: boolean;
}

/**
 * The pan/zoom transform mapping world coordinates to screen pixels.
 */
export interface View {
  x: number;
  y: number;
  scale: number;
}

/**
 * A tracing image drawn behind the drawing. Workspace state, not document: it
 * persists under its own storage key and never enters the paths envelope, undo/
 * redo, or SVG export.
 */
export interface Background {
  /** The decoded image, ready to draw. Rebuilt from `src` on load, so it is never itself serialized. */
  img: HTMLImageElement;

  /** The image's own bytes as a data URL — the persisted form the bitmap is rebuilt from. */
  src: string;

  /** World x of the image's top-left corner. */
  x: number;

  /** World y of the image's top-left corner. */
  y: number;

  /** World units per source pixel: the image spans naturalWidth·scale × naturalHeight·scale. Uniform, so aspect ratio is fixed. */
  scale: number;

  /** Draw opacity in [0,1]; lower dims the reference so the traced spline reads on top. */
  opacity: number;
}

/**
 * The active editing tool: Draw creates/extends paths, Select edits points.
 */
export type Tool = "draw" | "select";
/**
 * Which end of the active path new points extend from.
 */
export type DrawEnd = "start" | "end";

/**
 * A reference into the document: point `i` of `path`. The selection, the drag
 * target, and the draw anchor are all expressed as these.
 */
export interface PointRef {
  path: Path;
  i: number;
}

/**
 * What clicking a free endpoint would do while drawing (see endpointRole).
 */
export type EndpointKind = "close" | "switch" | "connect" | "drawFrom";
/**
 * A hovered endpoint plus the action a click on it would take.
 */
export interface HoverConnect extends PointRef {
  kind: EndpointKind;
}

/**
 * A rubber-band selection rectangle, in world space. `additive` = shift-drag.
 */
export interface Marquee {
  a: Vec;
  b: Vec;
  additive?: boolean;
}

/**
 * The severity of a banner message, worst-first in precedence.
 */
export type NoticeKind = "hint" | "warn" | "error";
/**
 * A message shown in the top-center banner.
 */
export interface Notice {
  text: string;
  kind: NoticeKind;
}

/**
 * Solved bezier geometry. spiro emits lines and cubics for us; a strand mirrors
 * spiro's own Arc union (line/quad/cubic) plus `seg` — the index of the control
 * point its segment starts from, so a curve hit maps back to an insertion index.
 */
export interface LineStrand {
  order: 1;
  start: Vec;
  end: Vec;
  seg: number;
}
export interface QuadStrand {
  order: 2;
  start: Vec;
  c1: Vec;
  end: Vec;
  seg: number;
}
export interface CubicStrand {
  order: 3;
  start: Vec;
  c1: Vec;
  c2: Vec;
  end: Vec;
  seg: number;
}
/**
 * One solved bezier segment: a line, quadratic, or cubic.
 */
export type Strand = LineStrand | QuadStrand | CubicStrand;

/**
 * An axis-aligned bounding box in world space.
 */
export interface Bounds {
  minx: number;
  maxx: number;
  miny: number;
  maxy: number;
}

/**
 * Where a curve hit lands: the closest curve point to a screen position, with
 * the insertion index and the segment a cut would remove.
 */
export interface CurveHit {
  d: number;
  path: Path;
  seg: number;
  index: number;
  world: Vec;
}

/**
 * A point pressed in Draw whose click action is deferred to pointerup.
 */
export interface DrawPress extends PointRef {
  isEndpoint: boolean;
}

/**
 * A segment reference: the edge leaving control point `seg` of `path`.
 */
export interface CutRef {
  path: Path;
  seg: number;
}

/**
 * One undo/redo entry: a JSON snapshot of the paths plus the draw anchor as it
 * was, so undo/redo restore where you were drawing (see docs/SPEC.md §9). The
 * anchor is recorded as the *id* of the point it sat on, so restore re-finds the
 * active spline by identity even after a join/split/delete reorders the paths.
 */
export interface HistoryEntry {
  snap: string;

  /** Id of the point the draw anchor sat on, or null when no path was active. */
  anchorId: string | null;

  drawEnd: DrawEnd;
}

/**
 * A restored document: the paths recovered from a saved drawing, migrated up to
 * the current schema and unwrapped from the on-disk `{ version, paths }`
 * envelope. The envelope is a runtime JSON shape read by loadSaved(), not a type.
 */
export type PersistedDoc = Path[];
/**
 * A migration mapping one schema version's paths forward to the next.
 */
export type Migration = (paths: Path[]) => Path[];

/**
 * Why decodeDocument rejected a payload. localStorage restore flattens every
 * code to "no save"; a file import speaks them as user-facing reasons — `empty`
 * (nothing there), `parse-error` (not JSON), `bad-shape` (not our envelope),
 * `too-new` (version ahead of this build), `migration-failed` (can't upgrade).
 */
export type DecodeReason =
  | "empty"
  | "parse-error"
  | "bad-shape"
  | "too-new"
  | "migration-failed";

/**
 * The result of reading a document envelope: the migrated paths on success, or
 * a reason on failure. A discriminated result rather than paths-or-null so a
 * caller (import) can explain *why* a file didn't load; storage ignores the why.
 */
export type DecodeResult =
  | { ok: true; paths: Path[] }
  | { ok: false; reason: DecodeReason };

/**
 * A transient banner message — the immediate feedback for a one-off action like
 * an import, shown briefly and then auto-cleared. `info` reports success (a calm
 * accent tint), `error` a failure (a solid alert fill).
 */
export interface Flash {
  text: string;
  tone: "info" | "error";
}

/**
 * A single onboarding tip in the top-center banner: shown while its `when`
 * predicate holds, until dismissed or auto-retired.
 */
export interface Tip {
  id: string;
  text: string;
  when: () => boolean;
}

/**
 * One license-text block in the build-time third-party license manifest.
 */
export interface LicenseText {
  text: string;
}
/**
 * One dependency (or Eddy itself) in the license manifest: its metadata plus
 * any bundled license texts.
 */
export interface LicenseEntry {
  name?: string;
  version?: string;
  license?: string;
  publisher?: string;
  homepage?: string;
  repository?: string;
  texts?: LicenseText[];

  /** True for Eddy's own entry, so the modal can suppress a self-referential "Home" link. */
  self?: boolean;
}
/**
 * The parsed third-party license manifest fetched by the attribution modal.
 */
export interface LicenseData {
  app?: LicenseEntry;
  thirdParty?: LicenseEntry[];
}

/**
 * The mutable app-state singleton (see `state` in state.ts). Holds the document
 * plus all the transient editing state that isn't part of undo/redo.
 */
export interface AppState {
  /** The document: an ordered list of splines. */
  paths: Path[];

  /** Active tool. Transient, like the view. */
  tool: Tool;

  /** Path that empty-clicks append to (null = start a new one). */
  activePath: Path | null;

  /** Which end of the active path new points extend from. */
  drawEnd: DrawEnd;

  /** The set of selected points (Select tool). */
  selection: PointRef[];

  /** Knot type given to newly drawn points (the Pen brush). */
  activeType: PointType;

  /** Whether to draw each path's control polygon. */
  showPolygon: boolean;

  /** Clicking a free endpoint closes/joins; ⌥ draws from it instead. */
  connectByDefault: boolean;

  /** The point being dragged, or null. */
  dragging: PointRef | null;

  /** World-space rubber-band rect while shift-dragging, or null. */
  marquee: Marquee | null;

  /** Endpoint a click would join/close/switch to. */
  hoverConnect: HoverConnect | null;

  /** Endpoint a Draw-click would start/resume drawing from. */
  hoverDraw: PointRef | null;

  /** The segment a ⌥-click would cut out. */
  hoverCut: CutRef | null;

  /** The banner message shown in the canvas corner. */
  notice: Notice | null;

  /** Set each render when any path fails to solve. */
  solveError: boolean;

  /** Another tab saved a newer drawing this tab declined to adopt (has local edits). */
  syncBehind: boolean;

  /** A transient banner message (import result), shown briefly above all else. */
  flash: Flash | null;

  /** The tracing image drawn behind everything, or null. Workspace state — saved under its own key, never part of the document, undo, or export. */
  background: Background | null;
}

/**
 * The transient input flags that cross module boundaries. Kept on one mutable
 * object because ES-module bindings are read-only to importers — a plain
 * exported `let` couldn't be reassigned from another module, but an object's
 * properties can be mutated from anywhere that imports it.
 */
export interface UiState {
  /** A space/middle-button pan drag is in progress. */
  isPanning: boolean;

  /** The space bar is held (arms panning). */
  spaceHeld: boolean;

  /** ⌥/Alt — flips close ⇄ draw-from-this-end on the opposite endpoint. */
  altHeld: boolean;

  /** A shift-drag rubber-band selection is in progress. */
  isMarquee: boolean;

  /** Point-type segment currently hovered, for its description preview. */
  hoverType: PointType | null;

  /** Last known pointer position, in screen (CSS) pixels. */
  lastMouse: Vec;

  /** "Edit background" mode: canvas gestures move/scale the tracing image instead of drawing or selecting. */
  editingBackground: boolean;
}
