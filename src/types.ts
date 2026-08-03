/* ----------------------------- Types ------------------------------ */
// The document model (see docs/SPEC.md §1). Points live in world space; a Path
// is an ordered list of them plus a `closed` flag. These are the shapes the
// history snapshots and localStorage payload round-trip through JSON.

// The three knot types Eddy exposes (a strict subset of spiro's wider union).
export type PointType = "corner" | "g2" | "g4";

// A bare world/screen coordinate, with no knot type — used for geometry.
export interface Vec {
  x: number;
  y: number;
}

export interface Point extends Vec {
  type: PointType;
}

export interface Path {
  points: Point[];
  closed: boolean;
}

export interface View {
  x: number;
  y: number;
  scale: number;
}

export type Tool = "draw" | "select";
export type DrawEnd = "start" | "end";

// A reference into the document: point `i` of `path`. The selection, the drag
// target, and the draw anchor are all expressed as these.
export interface PointRef {
  path: Path;
  i: number;
}

// What clicking a free endpoint would do while drawing (see endpointRole).
export type EndpointKind = "close" | "switch" | "connect" | "drawFrom";
export interface HoverConnect extends PointRef {
  kind: EndpointKind;
}

// A rubber-band selection rectangle, in world space. `additive` = shift-drag.
export interface Marquee {
  a: Vec;
  b: Vec;
  additive?: boolean;
}

export type NoticeKind = "hint" | "warn" | "error";
export interface Notice {
  text: string;
  kind: NoticeKind;
}

// Solved bezier geometry. spiro emits lines and cubics for us; a strand mirrors
// spiro's own Arc union (line/quad/cubic) plus `seg` — the index of the control
// point its segment starts from, so a curve hit maps back to an insertion index.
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
export type Strand = LineStrand | QuadStrand | CubicStrand;

export interface Bounds {
  minx: number;
  maxx: number;
  miny: number;
  maxy: number;
}

// Where a curve hit lands: the closest curve point to a screen position, with
// the insertion index and the segment a cut would remove.
export interface CurveHit {
  d: number;
  path: Path;
  seg: number;
  index: number;
  world: Vec;
}

// A point pressed in Draw whose click action is deferred to pointerup.
export interface DrawPress extends PointRef {
  isEndpoint: boolean;
}

// A segment reference: the edge leaving control point `seg` of `path`.
export interface CutRef {
  path: Path;
  seg: number;
}

// One undo/redo entry: a JSON snapshot of the paths plus the draw anchor as it
// was, so undo/redo restore where you were drawing (see docs/SPEC.md §9).
export interface HistoryEntry {
  snap: string;
  activeIdx: number;
  drawEnd: DrawEnd;
}

// The persisted document is a versioned envelope (issue #16): the bare paths
// wrapped in `{ version, paths }` so a future schema change can migrate an old
// save instead of discarding it. A migration maps one version's paths forward.
export type PersistedDoc = Path[];
export type Migration = (paths: Path[]) => Path[];

// A single onboarding tip in the top-center banner (issue #38): shown while its
// `when` predicate holds, until dismissed or auto-retired.
export interface Tip {
  id: string;
  text: string;
  when: () => boolean;
}

// One entry in the build-time third-party license manifest (issue #27).
export interface LicenseText {
  text: string;
}
export interface LicenseEntry {
  name?: string;
  version?: string;
  license?: string;
  publisher?: string;
  homepage?: string;
  repository?: string;
  texts?: LicenseText[];
}
export interface LicenseData {
  app?: LicenseEntry;
  thirdParty?: LicenseEntry[];
}

export interface AppState {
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
  hoverCut: CutRef | null;
  notice: Notice | null;
  solveError: boolean;
}

// The transient input flags that cross module boundaries. Kept on one mutable
// object because ES-module bindings are read-only to importers — a plain
// exported `let` couldn't be reassigned from another module, but an object's
// properties can be mutated from anywhere that imports it.
export interface UiState {
  isPanning: boolean;
  spaceHeld: boolean;
  altHeld: boolean; // ⌥/Alt — flips close ⇄ draw-from-this-end on the opposite endpoint
  isMarquee: boolean; // a shift-drag rubber-band selection is in progress
  hoverType: PointType | null; // point-type segment currently hovered, for its description preview
  lastMouse: Vec;
}
