# Feature spec: insert a point into the path (the "+" cursor)

Status: **planned / not yet implemented**
Owner: _unassigned_
Related files: [`src/main.js`](src/main.js), [`index.html`](index.html), [`src/style.css`](src/style.css)

## Summary

Today, clicking empty canvas **appends** a new control point to the end of the
path (shown by the custom **pen** cursor). This feature adds a second way to add
a point: hovering directly over the drawn curve shows a **"+" cursor**, and
clicking there **inserts** a new control point into that segment of the path
rather than appending to the end. The curve then re-solves through the new point.

This was deliberately deferred while pan/zoom, undo/redo, and the pen/grab
cursors were built. All the plumbing those needed (world/screen coordinate
conversion, a history `commit()`, the `cursorFor()` hook) is now in place, so
this is a clean, self-contained addition.

## User experience

| Where the cursor is | Cursor | Click action |
| --- | --- | --- |
| Over a control point | `grab` | select / drag that point |
| Over the drawn curve (not near a point) | **`+` (insert)** | **insert a point into that segment** |
| Over empty canvas | pen | append a point to the end |
| Space held / middle button / panning | `grab` / `grabbing` | pan |

Precedence when hit-testing (first match wins):

1. **Control point** (`grab`) — a point hit always beats a curve hit, so you can
   still grab a point that sits on top of the curve.
2. **Curve** (`+`) — within a small screen-space threshold of the stroke.
3. **Empty** (pen) — append.

## The core problem: mapping a curve hit to an insertion index

`solve()` returns a flat list of bezier **strands** (`{ order, start, c1, c2, end }`).
The catch: spiro **adaptively subdivides** each control-point segment
(`spiroSegToBPath` → `findSubdivision`), so one segment between control points
`i` and `i+1` can produce **several** strands. The strand's position in the
array therefore does **not** map directly to a control-point index. We need to
know, for a given strand, which control-point segment it came from, so we can
compute the insertion index.

> **Note:** this spec predates the multi-spline refactor. The document is now a
> list of paths, so read `solve()` / `state.points` below as the per-path
> `solvePath(path.points, path.closed)` / `path.points`; `state.selected` is now
> `{ path, i }` and `state.dragging` an object, not an index. The segment-tagging
> mechanism is unaffected — it operates on a single path's points.

### Recommended approach — tag strands via the per-knot `af` callback

spiro exposes a per-knot callback, `af`, that fires each time the output passes
through a control point (knot). It is **preserved through the solver** —
`setup_path` copies it onto each internal knot (`spiro/lib/index.js:103` and
`:110`) and `spiroSegToBPath` invokes it after emitting each segment
(`spiro/lib/index.js:389`; the first knot fires right after `moveTo`, `:464`).
We can exploit this to label every strand with its source segment. (Line numbers
are for spiro 3.0.1's compiled `lib/index.js`.)

Instead of the convenience wrapper `spiroToBezier(points, closed)`, call the
lower-level `spiroToBezierOnContext(points, closed, ctx)` with a **custom bezier
context**. Attach an `af` to each input point that bumps a "current segment"
counter; the context stamps that counter onto every strand it records:

```js
import { spiroToBezierOnContext } from "spiro";

function solveTagged(points, closed) {
  let seg = 0;
  const src = points.map((p, i) => ({
    x: p.x,
    y: p.y,
    type: p.type,
    af() { seg = i; }, // fired as the curve reaches knot i
  }));

  const strands = [];
  let last = null;
  const ctx = {
    // spiro calls beginShape/endShape if present (guarded, so optional).
    beginShape() {},
    endShape() {},
    moveTo(x, y) { last = { x, y }; },
    lineTo(x, y) {
      strands.push({ order: 1, start: last, end: { x, y }, seg });
      last = { x, y };
    },
    // Through spiroToBezier, spiro only ever emits lineTo / cubicTo — no
    // quadratic curveTo — so those two are all the context needs here.
    cubicTo(x1, y1, x2, y2, x, y) {
      strands.push({
        order: 3, start: last,
        c1: { x: x1, y: y1 }, c2: { x: x2, y: y2 },
        end: { x, y }, seg,
      });
      last = { x, y };
    },
  };
  spiroToBezierOnContext(src, closed, ctx);
  return strands; // each strand now carries .seg
}
```

`strand.seg` is the index of the control point the segment **starts** from, so a
hit on that strand inserts at **`seg + 1`**.

> Confirmed against spiro 3.0.1: `af` fires **after** each segment is emitted, so
> the strands of segment `i → i+1` carry `seg = i` (the segment's **start** knot)
> — hence insert at `seg + 1`. The unit test below still pins this down as a guard
> against upstream changes.

### Fallback approach (no library internals)

If the `af` route proves fragile, sample the full curve into a polyline where
each sample also stores the strand it came from, then recover the segment by
noting that the Spiro curve passes exactly through every control point: walk the
polyline and increment the segment index each time it passes within epsilon of
the next control point. This is more code and less precise, so prefer the `af`
approach.

## Curve hit-testing

Work in **screen space** so the pick threshold is constant regardless of zoom
(mirroring how `hitTest()` already divides `HIT_RADIUS` by `view.scale`).

1. Flatten each strand to a short polyline (e.g. 12–16 samples of the cubic via
   De Casteljau, or `order === 1` → the two endpoints).
2. Convert sample points to screen space with `worldToScreen()`.
3. For each polyline edge, compute the distance from the cursor (point-to-segment
   distance). Track the minimum across all strands.
4. If the minimum is within `INSERT_THRESHOLD` (≈ 6 px), it's an insert
   candidate; remember that strand's `.seg` and the projected point.

```js
const INSERT_THRESHOLD = 6; // screen px

// Returns { index, world } for an insert, or null.
function curveHit(screen) {
  const strands = solve(); // or solveTagged(...)
  let best = null;
  for (const s of strands) {
    for (const [a, b] of edgesOf(s)) {          // world-space segment endpoints
      const as = worldToScreen(a.x, a.y);
      const bs = worldToScreen(b.x, b.y);
      const d = distToSegment(screen, as, bs);  // screen-space distance
      if (d <= INSERT_THRESHOLD && (!best || d < best.d)) {
        best = { d, index: s.seg + 1, world: closestWorldPointOnEdge(...) };
      }
    }
  }
  return best;
}
```

Performance is a non-issue at this scale (a handful of control points), and it
only needs to run on `pointermove` when not dragging/panning, and on click.

## Wiring into the existing code

Three integration points, all already factored for it:

- **Cursor** — extend `cursorFor(screen)` in `src/main.js`. After the
  point-hit check and before the empty/pen fallback, test `curveHit(screen)`:

  ```js
  function cursorFor(screen) {
    if (isPanning) return "grabbing";
    if (spaceHeld) return "grab";
    if (state.dragging >= 0) return "grabbing";
    const world = screenToWorld(screen.x, screen.y);
    if (hitTest(world) >= 0) return "grab";      // point wins
    if (curveHit(screen)) return "insert";       // NEW
    return "pen";
  }
  ```

  Add an `INSERT_CURSOR` data-URI constant next to `PEN_CURSOR` and map
  `"insert"` to it in `refreshCursor()`.

- **Click** — in the `pointerdown` handler, before the "append a new point"
  branch, check for a curve hit and insert instead:

  ```js
  const insert = curveHit(lastMouse);
  if (insert) {
    state.points.splice(insert.index, 0, {
      x: insert.world.x,
      y: insert.world.y,
      type: state.activeType,
    });
    state.selected = insert.index;
    state.dragging = insert.index; // allow immediate drag
  } else {
    state.points.push({ x: world.x, y: world.y, type: state.activeType });
    state.selected = state.points.length - 1;
    state.dragging = state.selected;
  }
  ```

  Existing `pointerup` already calls `commit()`, so the insert (and any drag that
  follows) coalesces into **one undo entry** for free.

- **Insert position** — use the projected point on the curve (`insert.world`) so
  the new point lands under the cursor and the curve barely moves. Inheriting
  `state.activeType` keeps the sticky-type behaviour consistent with appending.

## The "+" cursor asset

Follow the `PEN_CURSOR` pattern in `src/main.js`: an inline SVG data URI with a
white halo (so it reads on both themes) and a hotspot at the crosshair centre.

```js
const INSERT_CURSOR =
  "url(\"data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'>" +
  "<path d='M12 5v14M5 12h14' stroke='%23fff' stroke-width='5' stroke-linecap='round'/>" +
  "<path d='M12 5v14M5 12h14' stroke='%23111' stroke-width='2.5' stroke-linecap='round'/></svg>\") 12 12, cell";
```

(`cell` is a reasonable keyword fallback if the data URI ever fails to load.)

## Edge cases

- **Closed loop** — a closed path has an extra wrap strand from the last point
  back to the first; its `.seg` is the last index, so an insert there appends at
  the end (`index === points.length`). `splice` handles that correctly.
- **Point vs. curve overlap** — the point check must run first so you can always
  grab an existing knot even when it sits on the stroke.
- **Unsolved / degenerate curve** — when `solve()` returns `[]` (fewer than two
  points, or a NaN/degenerate result), there are no strands, so `curveHit`
  returns `null` and behaviour falls back to append. No special-casing needed.
- **Zoom invariance** — keep the threshold in screen pixels (as above) so the
  target feels the same at every zoom level.
- **Threshold tuning** — `INSERT_THRESHOLD` (curve) should be *smaller* than
  `HIT_RADIUS` (points) so points remain easy to grab near the line.

## Testing checklist

- [ ] Hover the curve → cursor becomes `+`; hover a point → `grab`; hover empty →
      pen. Boundaries feel right.
- [ ] Click on a segment inserts a point at the correct index; the curve stays
      close to its previous shape.
- [ ] Inserted point takes the active type and can be dragged in the same
      gesture.
- [ ] One undo removes the inserted point; redo restores it.
- [ ] Works on both open and closed paths, including the closing segment.
- [ ] Threshold and cursor behave identically at 20% and 500% zoom.
- [ ] Unit test: for a fixed 3–4 point path, assert `strand.seg` maps to the
      expected control-point interval (pins down the `+1` convention).

## Rough effort

Small–medium. The riskiest ~30 minutes is confirming the `af` segment-tagging
against real output; the rest (hit-testing, cursor, splice, wiring) is
mechanical and reuses existing helpers. Estimate **half a day** including tests
and polish.
