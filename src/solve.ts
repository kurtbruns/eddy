/* ------------------------------ Solve ----------------------------- */
// The spiro interop boundary plus the geometry it feeds: sampling strands into
// polyline edges, and hit-testing points and curves against a screen position.

import type { IBezierContext, Knot } from "spiro";
import { spiroToBezierOnContext } from "spiro";
import { state, view, worldToScreen } from "./state";
import type { Bounds, CurveHit, Point, PointRef, Strand, Vec } from "./types";

const HIT_RADIUS = 9; // screen px, for selecting/dragging a point
const INSERT_THRESHOLD = 9; // screen px each side of the line; a point still wins
// near the line because hitTest is checked before curveHit in the cursor/click paths.

const isFinitePt = (p: Vec | null | undefined): boolean =>
  !!p && Number.isFinite(p.x) && Number.isFinite(p.y);
// A strand is any of line (order 1), quadratic (2) or cubic (3); validate
// whichever control points it carries.
const strandOk = (s: Strand): boolean =>
  isFinitePt(s.start) &&
  isFinitePt(s.end) &&
  (!("c1" in s) || isFinitePt(s.c1)) &&
  (!("c2" in s) || isFinitePt(s.c2));

type SolveResult = { strands: Strand[]; error: boolean };

// Memoized solves. solvePath is called many times per frame (render, plus a
// preview or two) and again on every pointer-move (the cursor's curveHit), and
// each call re-runs spiro's iterative solver — the app's dominant cost as a
// drawing grows. The result changes only when a path's geometry does, so cache
// it, keyed by the points array (identity) and validated by a cheap content
// signature: an in-place edit (a moved point) invalidates the entry while every
// untouched path hits. Keyed weakly, so a removed path's entry is collected with
// its array. Callers never mutate returned strands, so sharing a cached result
// is safe.
const solveCache = new WeakMap<Point[], { sig: string; result: SolveResult }>();

// A path's content signature: closure flag plus each point's position and type.
// Cheaper than a solve by far, and exact — two paths share it only when their
// geometry is identical, so a hit can never return the wrong curve.
function solveSignature(points: Point[], closed: boolean): string {
  let sig = closed ? "1" : "0";
  for (const p of points) {
    sig += `|${p.x},${p.y},${p.type}`;
  }
  return sig;
}

/**
 * Solve one path into bezier strands. `error` is true when spiro can't converge
 * (e.g. coincident points produce NaN control points). Each strand is tagged
 * with `seg` — the index of the control point its segment starts from — so a
 * curve hit maps back to an insertion index, even though spiro adaptively
 * subdivides one segment into several strands. Results are memoized per path
 * (see solveCache), so repeated calls on an unchanged path are near-free.
 */
export function solvePath(points: Point[], closed: boolean): SolveResult {
  if (points.length < 2) {
    return { strands: [], error: false };
  }
  const sig = solveSignature(points, closed);
  const cached = solveCache.get(points);
  if (cached && cached.sig === sig) {
    return cached.result;
  }
  const result = computeSolve(points, closed);
  solveCache.set(points, { sig, result });
  return result;
}

// The uncached solve — spiro interop proper. solvePath wraps it with the cache.
function computeSolve(points: Point[], closed: boolean): SolveResult {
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
  if (!strands.length || !strands.every(strandOk)) {
    return { strands: [], error: true };
  }
  return { strands, error: false };
}

// Sample a strand into world-space polyline edges for distance testing.
function strandEdges(s: Strand): [Vec, Vec][] {
  if (s.order === 1) {
    return [[s.start, s.end]];
  }
  const N = 14;
  const pts: Vec[] = [];
  for (let k = 0; k <= N; k++) {
    pts.push(strandAt(s, k / N));
  }
  const edges: [Vec, Vec][] = [];
  for (let k = 0; k < N; k++) {
    edges.push([pts[k], pts[k + 1]]);
  }
  return edges;
}
// Point on a strand at parameter t ∈ [0,1] (de Casteljau for curves, lerp for lines).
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

/**
 * Axis-aligned bounding box of a set of points.
 */
export function pointBounds(pts: readonly Vec[]): Bounds {
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  return {
    minx: Math.min(...xs),
    maxx: Math.max(...xs),
    miny: Math.min(...ys),
    maxy: Math.max(...ys),
  };
}

/**
 * The control point under a *world* position, within a screen-space radius, or
 * null. Searches paths top-most first so the visually front point wins.
 */
export function hitTest(world: Vec): PointRef | null {
  const r = HIT_RADIUS / view.scale;
  for (let p = state.paths.length - 1; p >= 0; p--) {
    const path = state.paths[p];
    for (let i = path.points.length - 1; i >= 0; i--) {
      const pt = path.points[i];
      if (Math.hypot(pt.x - world.x, pt.y - world.y) <= r) {
        return { path, i };
      }
    }
  }
  return null;
}

/**
 * The closest point on any curve to a screen position, if within threshold, or
 * null. The result carries where a click would insert a control point (`index`)
 * and which segment a ⌥-click would cut (`seg`).
 */
export function curveHit(screen: Vec): CurveHit | null {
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
