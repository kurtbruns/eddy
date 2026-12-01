/* --------------------------- Commands ----------------------------- */
// The document-mutating vocabulary — tool switches, draw actions (connect,
// close, cut, retype, delete), and SVG export. Each renders and, when it
// changes the document, commits a history entry.

import { commit } from "./history";
import { decodeDocument, serializeDocument } from "./persistence";
import { flashNotice, refreshCursor, render } from "./render";
import { pointBounds, solvePath } from "./solve";
import {
  allPoints,
  altDeletable,
  clearSelection,
  endpointRole,
  makePoint,
  POINT_TYPES,
  state,
  ui,
  view,
} from "./state";
import type {
  Bounds,
  DecodeReason,
  DrawEnd,
  Path,
  PointRef,
  PointType,
  Strand,
} from "./types";

/* ------------------------------ Tools ----------------------------- */
// Two explicit tools remove the modeless ambiguity: the Pen draws (empty clicks
// extend paths, endpoints resume/join/close, 1-3 set the brush) and Select edits
// (clicks select, drag moves, marquee rubber-bands, 1-3 retype). What a gesture
// means is decided by the active tool, not inferred from what's under the cursor.

/**
 * Switch the active tool ("draw" or "select"), resetting the transient drawing/
 * selection state so a gesture is never inherited across the mode change.
 */
export function setTool(tool: string) {
  if (tool !== "draw" && tool !== "select") {
    return;
  }
  // Choosing a tool leaves edit-background mode — its gestures no longer apply.
  // Do this even when the tool is unchanged, so pressing the active tool's key
  // is still a way out; re-render then to drop the edit frame.
  const wasEditingBg = ui.editingBackground;
  ui.editingBackground = false;
  if (tool === state.tool) {
    if (wasEditingBg) {
      refreshCursor();
      render();
    }
    return;
  }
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
  ui.isMarquee = false;
  state.hoverConnect = null;
  state.hoverDraw = null;
  state.hoverCut = null;
  refreshCursor();
  render();
}

/**
 * The Draw action for a clean click (no drag) on a point `hit`: join/close/
 * switch while anchored, otherwise resume drawing from an open endpoint.
 * Interior points are a no-op.
 */
export function drawClickAction(hit: PointRef) {
  const role = endpointRole(hit);
  if (role) {
    if (role.kind === "close") {
      closeActive();
    } else if (role.kind === "switch") {
      setDrawEnd(hit.i === 0 ? "start" : "end");
    } else if (role.kind === "drawFrom") {
      drawFromEndpoint(hit); // ⌥: draw from it, don't join
    } else {
      connectTo(hit);
    }
    return;
  }
  // ⌥-click deletes an interior point or the point you're drawing from (the
  // anchor); the curve re-solves and heals the gap. Connect-context endpoints
  // are handled by endpointRole above, so ⌥ keeps its meaning there.
  if (ui.altHeld && altDeletable(hit)) {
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

/**
 * Stop appending to the active spline (the next empty click starts a new one)
 * and clear the selection — Escape's "nothing in progress" reset.
 */
export function stopDrawing() {
  if (!state.activePath && state.selection.length === 0) {
    return;
  }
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
  if (!active) {
    return;
  }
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
  if (!state.activePath) {
    return;
  }
  state.activePath.closed = true;
  state.activePath = null; // a loop has no free end to extend
  state.drawEnd = "end";
  clearSelection();
  state.hoverConnect = null;
  refreshCursor();
  render();
  commit();
}

/**
 * Cut the curve at the segment leaving control point `seg` (the edge between
 * points[seg] and points[seg+1], wrapping on a closed loop). The path's topology
 * decides the outcome: cutting a closed loop leaves one open path; cutting an
 * interior edge of an open path splits it into two.
 */
export function cutAt(path: Path, seg: number) {
  const pts = path.points;
  const n = pts.length;
  if (path.closed) {
    if (n < 3) {
      return; // not a real loop; nothing to open
    }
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

/**
 * Switch which end of the active spline new points extend from; the anchor
 * highlight and arrow follow `drawEnd`, so join/close become available there.
 */
export function setDrawEnd(end: DrawEnd) {
  const a = state.activePath;
  if (!a || a.closed || a.points.length < 2) {
    return;
  }
  state.drawEnd = end;
  state.hoverConnect = null;
  refreshCursor();
  render();
}

/**
 * Set the knot type. With the Select tool and points chosen, retype every
 * selected point (an undoable edit); otherwise set the Pen brush for new points.
 * Ignores a value that isn't a known point type.
 */
export function setType(type: string) {
  if (!POINT_TYPES.includes(type as PointType)) {
    return;
  }
  const t = type as PointType; // validated against POINT_TYPES above
  if (state.tool === "select" && state.selection.length) {
    for (const s of state.selection) {
      s.path.points[s.i].type = t;
    }
    render();
    commit();
  } else {
    state.activeType = t;
    render(); // brush change; nothing to undo
  }
}

/**
 * Delete every selected point (Select tool); a path emptied of points is dropped.
 */
export function deleteSelected() {
  if (state.selection.length === 0) {
    return;
  }
  // Group the selected indices by path and splice each path high-to-low so
  // earlier removals don't shift the indices still to be removed.
  const byPath = new Map<Path, number[]>();
  for (const s of state.selection) {
    const idxs = byPath.get(s.path) ?? [];
    if (idxs.length === 0) {
      byPath.set(s.path, idxs);
    }
    idxs.push(s.i);
  }
  for (const [path, idxs] of byPath) {
    idxs.sort((a, b) => b - a);
    for (const i of idxs) {
      path.points.splice(i, 1);
    }
    if (path.points.length === 0) {
      state.paths.splice(state.paths.indexOf(path), 1);
      if (state.activePath === path) {
        state.activePath = null;
      }
    }
  }
  clearSelection();
  render();
  commit();
}

/**
 * Mirror the selected points across an axis through the center of their bounding
 * box, in world space. `axis` is the coordinate reflected: `"x"` flips left↔right
 * (⇧V, a reflection about the vertical axis), `"y"` flips top↔bottom (⇧H, about
 * the horizontal axis). A multi-path selection mirrors as one group about the
 * single shared box. Needs ≥2 selected points — a lone point's box center is
 * itself, so it's a no-op with nothing to undo. Point types and path order are
 * untouched (each path re-solves from the moved control points); one undoable
 * step.
 *
 * The pivot is the bounding-box center, not the centroid (mean position), so a
 * flip lands *in place*: a box is symmetric about its own center, so the mirror
 * keeps identical bounds and only handedness changes. A centroid sits off-center
 * whenever points cluster to one side, which would slide the whole footprint —
 * and it drifts with anchor count, so two visually identical curves drawn with
 * different numbers of control points would flip to different places. The box
 * depends only on what the user sees.
 */
export function flipSelection(axis: "x" | "y") {
  const sel = state.selection;
  if (sel.length < 2) {
    return;
  }
  // Only the flipped coordinate's extent matters — ⇧V reflects x, ⇧H reflects y.
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const s of sel) {
    const p = s.path.points[s.i];
    const v = axis === "x" ? p.x : p.y;
    if (v < min) {
      min = v;
    }
    if (v > max) {
      max = v;
    }
  }
  // Reflection of v about the box center (min + max) / 2 is (min + max) − v.
  const sum = min + max;
  for (const s of sel) {
    const p = s.path.points[s.i];
    if (axis === "x") {
      p.x = sum - p.x;
    } else {
      p.y = sum - p.y;
    }
  }
  render();
  commit();
}

/* ---------------------------- Clipboard --------------------------- */
// Copy and paste whole paths. A path counts as copied when the selection holds
// *every* one of its points (double-click a path, or ⌘A, then ⌘C) — a partial
// point selection copies nothing, so a fragment is never duplicated. The buffer
// carries the lossless *point model* ({ x, y, type } + closed), not the baked
// curve an SVG `d` would, so paste re-solves to an identical spline. It lives in
// memory, session-scoped: no system-clipboard permission and no cross-tab paste
// (a deliberate first step — the system clipboard is a later option).

// One copied path: geometry and knot type only, carrying no point ids — paste
// mints fresh ids so a clone is fully independent of the source it came from.
type ClipPath = {
  closed: boolean;
  points: { x: number; y: number; type: PointType }[];
};

let clipboard: ClipPath[] = [];
// Pastes since the last copy, so repeat pastes of one clipboard cascade instead
// of stacking exactly on top of each other.
let pasteSerial = 0;
// Screen-space nudge each paste applies (divided by scale into world units), so
// a duplicate reads as clearly offset at any zoom rather than hiding under its
// source.
const PASTE_STEP = 16;

/**
 * Copy every *fully selected* path — one whose points are all in the selection —
 * into the in-memory clipboard, as a deep, id-free clone. A partial or empty
 * selection copies nothing (and leaves any prior clipboard intact). Reads the
 * document without mutating it, so it is not an undoable step.
 */
export function copySelection() {
  const selected = new Map<Path, Set<number>>();
  for (const s of state.selection) {
    let idxs = selected.get(s.path);
    if (!idxs) {
      idxs = new Set();
      selected.set(s.path, idxs);
    }
    idxs.add(s.i);
  }
  // Walk state.paths (not the map) so the copied paths keep document order.
  const copied: ClipPath[] = [];
  for (const path of state.paths) {
    const idxs = selected.get(path);
    if (!idxs || !path.points.every((_, i) => idxs.has(i))) {
      continue;
    }
    copied.push({
      closed: path.closed,
      points: path.points.map((p) => ({ x: p.x, y: p.y, type: p.type })),
    });
  }
  if (copied.length === 0) {
    // Points are selected but no path is fully covered. Say so, rather than
    // silently no-op'ing — otherwise a later ⌘V surprises with the *previous*
    // clipboard, which reads as the partial copy having quietly worked.
    if (state.selection.length > 0) {
      flashNotice(
        "To copy, select a whole path — double-click a point, or ⌘/Ctrl+A.",
        "info",
      );
    }
    return;
  }
  clipboard = copied;
  pasteSerial = 0;
  const noun = copied.length === 1 ? "path" : "paths";
  flashNotice(`Copied ${copied.length} ${noun}.`, "info");
}

/**
 * Paste the clipboard as independent new paths — fresh ids, offset from their
 * source so the duplicate is visible (cascading on repeat pastes) — then select
 * them (switching to Select) so they can be dragged at once. One undoable commit
 * that undo removes exactly. A no-op when nothing has been copied.
 */
export function pasteClipboard() {
  if (clipboard.length === 0) {
    return;
  }
  pasteSerial += 1;
  const d = (PASTE_STEP / view.scale) * pasteSerial;
  const pasted: Path[] = clipboard.map((clip) => ({
    closed: clip.closed,
    points: clip.points.map((p) => makePoint(p.x + d, p.y + d, p.type)),
  }));
  state.paths.push(...pasted);
  // Land the paste in a clean Select on the new paths, ready to move — mirrors
  // setTool("select") but keeps the selection we're about to set below.
  state.tool = "select";
  state.activePath = null;
  state.drawEnd = "end";
  state.dragging = null;
  state.marquee = null;
  ui.isMarquee = false;
  state.hoverConnect = null;
  state.hoverDraw = null;
  state.hoverCut = null;
  state.selection = pasted.flatMap((p) =>
    p.points.map((_, i) => ({ path: p, i })),
  );
  refreshCursor();
  render();
  commit();
}

/* ----------------------------- Export ----------------------------- */
// One export that serves two audiences at once: a valid SVG that any renderer
// previews as the *solved* geometry, carrying the *source* document envelope in
// its <metadata> at full precision. A picture to look at, a save file to reopen
// — the same file. The embedded envelope is byte-for-byte the localStorage
// auto-save (via serializeDocument), so a future import reuses decodeDocument on
// the extracted text. See docs/SPEC.md §13.

// Trigger a client-side file download of `data` under `name`. A revoked object
// URL on an off-DOM anchor — no server round-trip, nothing left mounted.
function download(name: string, data: string, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

// Escape the three characters that would break out of XML text content, so the
// document JSON survives inside <metadata> whatever a future field might carry.
// The XML parser reverses this on read, so JSON.parse sees the original bytes.
const xmlText = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const fmt = (n: number): number => Math.round(n * 100) / 100;

function strandBounds(strands: Strand[]): Bounds {
  const pts: { x: number; y: number }[] = [];
  for (const s of strands) {
    pts.push(s.start, s.end);
    if ("c1" in s) {
      pts.push(s.c1);
    }
    if ("c2" in s) {
      pts.push(s.c2);
    }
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

/**
 * Download the drawing as an SVG: the solved beziers cropped tight to their
 * content (independent of pan/zoom) for preview, plus the full-precision source
 * document embedded in <metadata> so the file reopens losslessly later. A no-op
 * only on a truly empty document. The double extension marks it as an
 * importable Eddy project.
 */
export function exportSvg() {
  const subpaths: string[] = [];
  const all: Strand[] = [];
  for (const path of state.paths) {
    const { strands } = solvePath(path.points, path.closed);
    if (!strands.length) {
      continue;
    }
    subpaths.push(toSvgSubpath(strands, path.closed));
    all.push(...strands);
  }
  // The SVG *is* the save file, so gate on the document, not the geometry: a lone
  // point (or any path that doesn't solve into a drawable strand) still has a
  // source worth exporting. Only a document with no points at all has nothing.
  const points = allPoints();
  if (!points.length) {
    return;
  }

  // Frame tight to the content (independent of pan/zoom): the solved geometry
  // when there is any, else the raw control points so an unsolved document still
  // gets a valid viewBox.
  const pad = 8;
  const b = all.length ? strandBounds(all) : pointBounds(points);
  const w = fmt(b.maxx - b.minx + pad * 2);
  const h = fmt(b.maxy - b.miny + pad * 2);
  const vb = `${fmt(b.minx - pad)} ${fmt(b.miny - pad)} ${w} ${h}`;
  // <metadata> carries the source document (ignored by renderers); the <path> is
  // the baked, rounded preview. The two travel together but never merge — and an
  // unsolvable document exports its source with no <path> rather than nothing.
  const doc = xmlText(serializeDocument(state.paths));
  const pathEl = subpaths.length
    ? `\n  <path d="${subpaths.join(" ")}" fill="none" stroke="black" stroke-width="2"/>`
    : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${vb}">
  <metadata id="eddy-document">${doc}</metadata>${pathEl}
</svg>
`;
  download("drawing.eddy.svg", svg, "image/svg+xml");
}

/* ----------------------------- Import ----------------------------- */
// The read side of export: reopen an Eddy drawing. The bytes can arrive two
// ways — inside an exported SVG's <metadata>, or as a bare JSON envelope (a
// hand-authored or legacy save) — but both feed the *same* decodeDocument the
// auto-restore uses, so a file and a localStorage save load through one code
// path and one migration ladder. Two buttons pick the outcome: Open replaces
// the document, Import merges (appends) the file's paths. Either is one commit,
// so undo backs it out.

// Human-facing text for each decode failure. The reason codes exist precisely
// so import can say *why* a file didn't load (auto-restore flattens them all to
// "no save"); `bad-shape` on a stray SVG becomes "not an Eddy drawing".
const IMPORT_REASON: Record<DecodeReason, string> = {
  empty: "That file is empty.",
  "parse-error": "This isn't an Eddy drawing. Its data couldn't be read.",
  "bad-shape": "This isn't an Eddy drawing.",
  "too-new":
    "This drawing was made in a newer version of Eddy. Update and retry.",
  "migration-failed":
    "This drawing couldn't be upgraded to the current format.",
};

// Pull the Eddy envelope text out of an imported file. An SVG carries it in
// <metadata id="eddy-document">; anything else is treated as the raw envelope
// (a bare .eddy.json). Returns null for an SVG whose metadata is gone — the
// mangled case (an optimizer stripped it), distinct from malformed JSON. The
// XML parser reverses the entity-escaping export applied, so JSON.parse sees the
// original bytes. querySelector (not getElementById) is used because a parsed
// SVG XMLDocument doesn't treat `id` as an ID attribute without a DTD.
function extractEnvelope(raw: string): string | null {
  if (!raw.trimStart().startsWith("<")) {
    return raw;
  }
  const doc = new DOMParser().parseFromString(raw, "image/svg+xml");
  const meta = doc.querySelector("#eddy-document");
  return meta?.textContent ?? null;
}

// Decode the extracted envelope and load it, or flash the reason it failed.
function loadImported(raw: string, merge: boolean) {
  const envelope = extractEnvelope(raw);
  if (envelope === null) {
    // An SVG with no metadata — a picture, but not an Eddy source. Name that
    // specifically rather than letting it fall through to a generic reason.
    flashNotice(
      "This SVG has no Eddy drawing data. It may have been optimized away.",
      "error",
    );
    return;
  }
  const result = decodeDocument(envelope);
  if (!result.ok) {
    flashNotice(IMPORT_REASON[result.reason], "error");
    return;
  }
  if (!result.paths.length) {
    flashNotice("That drawing has no paths.", "error");
    return;
  }

  const imported = result.paths;
  state.paths = merge ? state.paths.concat(imported) : imported;
  // Land in Select on existing work (as a returning user does), with a clean
  // slate: no half-drawn stroke inherited, nothing carried in the selection.
  state.activePath = null;
  state.drawEnd = "end";
  state.tool = "select";
  clearSelection();
  refreshCursor();
  render();
  commit();
  const n = imported.length;
  const noun = n === 1 ? "path" : "paths";
  // Match the button verb so the confirmation reads back what was clicked.
  flashNotice(
    merge ? `Imported ${n} ${noun}.` : `Opened ${n} ${noun}.`,
    "info",
  );
}

/**
 * Import a drawing from a chosen file: read it, extract the Eddy envelope (SVG
 * <metadata> or raw JSON), and load it — replacing the document, or appending
 * its paths when `merge`. Failures surface a reason-coded notice; success is one
 * undoable commit.
 */
export function importFile(file: File, merge: boolean) {
  const reader = new FileReader();
  reader.onload = () => {
    loadImported(typeof reader.result === "string" ? reader.result : "", merge);
  };
  reader.onerror = () => flashNotice("Couldn't read that file.", "error");
  reader.readAsText(file);
}
