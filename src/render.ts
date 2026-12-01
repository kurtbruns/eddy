/* --------------------------- Rendering ---------------------------- */
// Everything that paints the canvas or reflects state back into the DOM: the
// main render() pass and its draw* helpers, the view transforms (zoom/reset),
// the tool-specific cursor, and the status/notice/toolbar updates.

import {
  BG_HANDLE_PX,
  bgContainsWorld,
  bgCorners,
  bgHitHandle,
} from "./background";
import {
  bgAddBtn,
  bgControls,
  bgEditBtn,
  byId,
  canvas,
  ctx,
  deleteBtn,
  drawEndBtn,
  editDivider,
  emptyHintEl,
  flipHBtn,
  flipVBtn,
  getVar,
  noticeDismissEl,
  noticeEl,
  noticeReloadEl,
  noticeTextEl,
  zoomLabel,
} from "./dom";
import { curveHit, hitTest, pointBounds, solvePath } from "./solve";
import {
  allPoints,
  altDeletable,
  clamp,
  drawAnchor,
  isSelected,
  MAX_SCALE,
  MIN_SCALE,
  screenToWorld,
  state,
  TYPE_DESC,
  TYPE_LABEL,
  ui,
  view,
} from "./state";
import { activeTip, recordTipShown } from "./tips";
import type { DrawEnd, Path, PointType, Strand, Vec } from "./types";

// Colour for a knot type, read live from CSS so it tracks the active theme.
const typeColor = (type: PointType): string =>
  getVar(`--${type}`) || getVar("--point");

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
  "url(\"data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='26' height='26' viewBox='0 0 24 24'><path d='M5 2.5 L5 19.5 L8.7 15.6 L10.9 22.1 L14.4 20.5 L11.3 14.8 L16.8 14.8 Z' fill='%23111' stroke='%23fff' stroke-width='1.5' stroke-linejoin='round'/></svg>\") 5 3, default";
// Trash cursor shown when ⌥-hovering an interior point in Draw, where a click
// would delete it. A white-filled can body with two ribs, over a white halo and
// a black outline, so the middle reads solid on any theme.
const TRASH_CURSOR =
  "url(\"data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'><g fill='none' stroke='%23fff' stroke-width='4' stroke-linecap='round' stroke-linejoin='round'><path d='M4 7h16M9 7V4.5h6V7M6.5 7l1 12.5h9l1-12.5'/></g><path d='M6.5 7l1 12.5h9l1-12.5z' fill='%23fff'/><g fill='none' stroke='%23111' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M4 7h16M9 7V4.5h6V7M6.5 7l1 12.5h9l1-12.5'/></g><g fill='none' stroke='%23111' stroke-width='1.6' stroke-linecap='round'><path d='M10 10.5v6M14 10.5v6'/></g></svg>\") 12 12, auto";

let dpr = 1;
function resize() {
  dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(canvas.clientWidth * dpr);
  canvas.height = Math.round(canvas.clientHeight * dpr);
  render();
}

/**
 * Track the canvas's real size, running `onFirstLayout` once it first has one.
 * In Vite dev the first layout happens *after* modules run (CSS is injected via
 * JS), so the canvas has no size at import time — this is how boot waits for it.
 */
export function observeCanvasSize(onFirstLayout: () => void) {
  let didInit = false;
  new ResizeObserver(() => {
    const changed = canvas.width !== Math.round(canvas.clientWidth * dpr);
    resize();
    if (changed && !didInit && canvas.clientWidth > 0) {
      didInit = true;
      onFirstLayout();
    }
  }).observe(canvas);
}

/**
 * Repaint the whole canvas — grid, curves, control points, and hover previews —
 * and reflect the current state back into the toolbar/status DOM. The single
 * entry point every mutation calls to make its change visible.
 */
export function render() {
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
  drawBackground();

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
    if (state.showPolygon || error) {
      drawPolygon(path);
    }
    drawCurve(strands);
    if (path === state.activePath && !path.closed) {
      activeStrands = strands;
    }
  }

  // Beneath the points: the segment a ⌥-hover would cut, and the connector a
  // pending join/close would draw. Both sit above the curves but under the dots
  // so control points always stay legible on top.
  if (state.hoverCut) {
    drawCutPreview();
  }
  if (state.activePath && state.hoverConnect) {
    drawConnectLine();
  }

  for (const { path } of solved) {
    drawPoints(path);
  }

  // Rings/arrows annotate on top of the points.
  if (state.activePath && state.hoverConnect) {
    drawConnectMarkers(activeStrands);
  } else if (activeStrands) {
    drawContinuationArrow(activeStrands);
  }

  if (state.hoverDraw) {
    drawDrawFromPreview();
  }
  if (state.marquee) {
    drawMarquee();
  }
  // The background's move/scale frame sits on top of everything, so its handles
  // stay grabbable even where a spline crosses the image.
  if (ui.editingBackground && state.background) {
    drawBackgroundFrame();
  }

  // A failed solve is the only hard alert; the top-center banner otherwise
  // shows a dismissible onboarding tip (both resolved in updateNotice).
  state.solveError = anyError;

  updateStatus();
  updateNotice();
  updateViewLabel();
  updatePathControls();
  updateToolButtons();
  updateBackgroundControls();
  emptyHintEl.hidden = allPoints().length > 0;
  // Selection actions live in Select only. Delete needs any selection; flip needs
  // ≥2 points (a lone point can't mirror). Shown together, enabled independently.
  const inSelect = state.tool === "select";
  deleteBtn.hidden = !inSelect;
  deleteBtn.disabled = state.selection.length === 0;
  flipVBtn.hidden = !inSelect;
  flipHBtn.hidden = !inSelect;
  flipVBtn.disabled = state.selection.length < 2;
  flipHBtn.disabled = state.selection.length < 2;
  // The divider only earns its place when a button follows it (⇆ in Draw, or the
  // selection actions in Select — all gated on the same tool as Delete).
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
  if (!state.marquee) {
    return;
  }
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

// Preview for a "draw from this endpoint" hover: a ring on the endpoint plus
// the continuation arrow, the same affordance used when switching draw ends.
function drawDrawFromPreview() {
  if (!state.hoverDraw) {
    return;
  }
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

// Grid drawn in world space, covering the visible region, so it pans and zooms
// with the drawing. The world step is chosen from the 1-2-5 sequence (…, 0.5, 1,
// 2, 5, 10, 20, 50, 100, …) — the smallest whose on-screen cell is at least
// MIN_CELL px. So lines always land on round, ordered magnitudes and nest as you
// zoom (each coarser step is a multiple of the finer one), instead of arbitrary
// spacings; and the density stays bounded, avoiding a gray mush when zoomed far
// out. At 100% zoom the step is 50 units.
function drawGrid() {
  const MIN_CELL = 40; // smallest comfortable on-screen cell, in px
  const ideal = MIN_CELL / view.scale; // world units spanning MIN_CELL px
  const pow = 10 ** Math.floor(Math.log10(ideal));
  const mantissa = ideal / pow; // in [1, 10)
  const step = (mantissa <= 2 ? 2 : mantissa <= 5 ? 5 : 10) * pow;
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

// The tracing image, drawn in world space (so it pans/zooms with the drawing)
// above the grid and beneath every curve. globalAlpha dims it for tracing;
// save/restore keeps that from leaking into the rest of the frame.
function drawBackground() {
  const bg = state.background;
  if (!bg) {
    return;
  }
  ctx.save();
  ctx.globalAlpha = bg.opacity;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(
    bg.img,
    bg.x,
    bg.y,
    bg.img.naturalWidth * bg.scale,
    bg.img.naturalHeight * bg.scale,
  );
  ctx.restore();
}

// The edit-mode overlay: an accent frame around the image with a filled square
// at each corner. Handles are sized in screen px (divided by scale) so they stay
// constant on screen; a click near one scales the image about the far corner.
function drawBackgroundFrame() {
  const bg = state.background;
  if (!bg) {
    return;
  }
  const s = 1 / view.scale;
  const corners = bgCorners(bg);
  ctx.strokeStyle = getVar("--accent");
  ctx.fillStyle = getVar("--accent");
  ctx.lineWidth = 1.5 * s;
  ctx.strokeRect(
    bg.x,
    bg.y,
    bg.img.naturalWidth * bg.scale,
    bg.img.naturalHeight * bg.scale,
  );
  const r = BG_HANDLE_PX * s;
  for (const key of ["nw", "ne", "sw", "se"] as const) {
    const c = corners[key];
    ctx.fillRect(c.x - r, c.y - r, r * 2, r * 2);
  }
}

function drawPolygon(path: Path) {
  if (path.points.length < 2) {
    return;
  }
  ctx.strokeStyle = getVar("--line");
  ctx.lineWidth = 1 / view.scale;
  ctx.setLineDash([4 / view.scale, 4 / view.scale]);
  ctx.beginPath();
  path.points.forEach((p, i) => {
    if (i) {
      ctx.lineTo(p.x, p.y);
    } else {
      ctx.moveTo(p.x, p.y);
    }
  });
  if (path.closed) {
    ctx.closePath();
  }
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawCurve(strands: Strand[]) {
  if (!strands.length) {
    return;
  }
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
  if (state.tool === "select") {
    return isSelected(path, i);
  }
  const a = drawAnchor();
  return !!a && a.path === path && a.i === i;
}

// A small arrow off one end of the active spline, along the curve's outgoing
// tangent there, hinting where the next point would extend it.
function drawEndArrow(strands: Strand[], end: DrawEnd, colorVar: string) {
  if (!strands.length) {
    return;
  }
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
  if (len < 1e-6) {
    return;
  }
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
  if (!hc || hc.kind === "switch") {
    return;
  }
  const anchor = drawAnchor();
  if (!anchor) {
    return;
  }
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
  if (!hc || !anchor) {
    return;
  }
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
    if (strands) {
      drawEndArrow(
        strands,
        state.drawEnd === "start" ? "end" : "start",
        "--accent",
      );
    }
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
  if (!state.hoverCut) {
    return;
  }
  const { path, seg } = state.hoverCut;
  const { strands } = solvePath(path.points, path.closed);
  ctx.strokeStyle = getVar("--accent");
  ctx.lineWidth = 4 / view.scale;
  ctx.lineCap = "round";
  ctx.beginPath();
  for (const s of strands) {
    if (s.seg !== seg) {
      continue;
    }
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
  ctx.lineCap = "butt";
}

/* ------------------------------ View ------------------------------ */

/**
 * Zoom about a screen point by `factor`, keeping the world point under it fixed.
 */
export function zoomAt(sx: number, sy: number, factor: number) {
  const before = screenToWorld(sx, sy);
  view.scale = clamp(view.scale * factor, MIN_SCALE, MAX_SCALE);
  view.x = sx - before.x * view.scale;
  view.y = sy - before.y * view.scale;
  render();
}

/**
 * Reset to 100% zoom and centre all content (or the origin when empty).
 */
export function resetView() {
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

function updateViewLabel() {
  zoomLabel.textContent = `${Math.round(view.scale * 100)}%`;
}

/* ----------------------------- Cursor ----------------------------- */

let currentCursor = "";
function cursorFor(screen: Vec): string {
  if (ui.isPanning) {
    return "grabbing";
  }
  if (ui.spaceHeld) {
    return "grab";
  }
  if (state.dragging) {
    return "grabbing";
  }
  // Editing the background: a resize cursor over a corner handle, a move cursor
  // over the image, the default arrow elsewhere. Takes over from the tool cursors.
  if (ui.editingBackground && state.background) {
    const bg = state.background;
    const handle = bgHitHandle(bg, screen);
    if (handle) {
      return handle === "nw" || handle === "se" ? "nwse-resize" : "nesw-resize";
    }
    return bgContainsWorld(bg, screenToWorld(screen.x, screen.y))
      ? "move"
      : "default";
  }
  // Select: the oversized arrow, grabbing a point on hover. No pen/insert/cut.
  if (state.tool === "select") {
    return hitTest(screenToWorld(screen.x, screen.y)) ? "grab" : "select";
  }
  // Pen: reflect what a click would do — delete a point (⌥ over an interior point
  // or the anchor), join/close, grab an endpoint, insert/cut, or draw.
  if (state.hoverConnect) {
    return "pointer";
  }
  const hit = hitTest(screenToWorld(screen.x, screen.y));
  if (hit) {
    return ui.altHeld && altDeletable(hit) ? "trash" : "grab";
  }
  if (curveHit(screen)) {
    return ui.altHeld ? "cut" : "insert";
  }
  return "pen";
}
/**
 * Update the canvas cursor to reflect what a click would do at the last mouse
 * position (pen/insert/cut/trash/select/grab). A no-op when it's unchanged.
 */
export function refreshCursor() {
  const name = cursorFor(ui.lastMouse);
  if (name === currentCursor) {
    return;
  }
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
  if (text !== null) {
    statusEl.textContent = text;
  }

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
  if (!ui.hoverType) {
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

// Reflect the background state into the sidebar: the Add/Replace label, whether
// the edit/opacity/remove group is shown, and the Edit toggle's active state.
// The opacity slider's *value* is set on import/load/remove (main.ts), not here,
// so a live drag of it isn't yanked back mid-gesture by a re-render.
function updateBackgroundControls() {
  const has = !!state.background;
  bgAddBtn.textContent = has ? "Replace image" : "Add image";
  bgControls.hidden = !has;
  bgEditBtn.classList.toggle("active", ui.editingBackground);
}

// The pending flash's auto-clear timer, so a fresh flash resets the countdown
// and an early dismiss can cancel it. 0 = none scheduled.
let flashTimer = 0;

/**
 * Show a transient banner message — the immediate feedback for a one-off action
 * (an import) — then auto-clear it. Takes precedence over every other banner
 * while it's up, since it answers something the user just did.
 */
export function flashNotice(text: string, tone: "info" | "error") {
  state.flash = { text, tone };
  clearTimeout(flashTimer);
  // Errors linger longer than confirmations — there may be something to read.
  flashTimer = window.setTimeout(
    () => {
      state.flash = null;
      updateNotice();
    },
    tone === "error" ? 7000 : 4000,
  );
  updateNotice();
}

/**
 * Clear the flash immediately (its ×), cancelling the auto-clear timer.
 */
export function dismissFlash() {
  clearTimeout(flashTimer);
  state.flash = null;
  updateNotice();
}

/**
 * Refresh the top-center banner: a transient flash (import result), else a
 * cross-tab sync conflict, else a hard solve alert, else the active onboarding
 * tip, else hidden.
 */
export function updateNotice() {
  // One banner, clear precedence: a flash (the direct answer to what the user
  // just did) outranks the background-edit hint (a live mode), which outranks a
  // sync conflict (another tab saved newer work), which outranks a solve alert
  // (hard, not dismissible), which outranks an onboarding tip (dismissible).
  // Most of the time it's none of them.
  const flash = state.flash;
  const editing = !flash && ui.editingBackground && !!state.background;
  const sync = !flash && !editing && state.syncBehind;
  const warn = !flash && !editing && !sync && state.solveError;
  const tip = flash || editing || sync || warn ? null : activeTip();
  noticeEl.hidden = !(flash || editing || sync || warn || tip);
  // Exactly one tone class at a time: an error flash uses the solid alert fill,
  // an info flash and a sync conflict share the calm accent tint.
  noticeEl.classList.toggle("error", !!flash && flash.tone === "error");
  noticeEl.classList.toggle("warn", warn);
  noticeEl.classList.toggle("sync", sync || (!!flash && flash.tone === "info"));
  // The Reload action belongs only to the sync conflict; the × dismisses a
  // flash, a conflict, and a tip, so main.ts branches on dataset.action.
  noticeReloadEl.hidden = !sync;
  noticeDismissEl.hidden = !(flash || sync || tip);
  if (noticeEl.hidden) {
    delete noticeDismissEl.dataset.action;
    return;
  }
  if (flash) {
    noticeTextEl.textContent = flash.text;
    noticeDismissEl.dataset.action = "flash";
    noticeDismissEl.setAttribute("aria-label", "Dismiss");
    delete noticeDismissEl.dataset.tipId;
    return;
  }
  if (editing) {
    noticeTextEl.textContent =
      "Drag the image to move it, a corner to resize. Esc when done.";
    delete noticeDismissEl.dataset.action;
    delete noticeDismissEl.dataset.tipId;
    return;
  }
  if (sync) {
    noticeTextEl.textContent = "This drawing was updated in another tab.";
    noticeDismissEl.dataset.action = "sync";
    noticeDismissEl.setAttribute("aria-label", "Keep this tab’s version");
    delete noticeDismissEl.dataset.tipId;
    return;
  }
  if (warn) {
    noticeTextEl.textContent =
      "Couldn't solve a spline. Try moving its points apart.";
    delete noticeDismissEl.dataset.action;
    return;
  }
  if (tip) {
    noticeTextEl.textContent = tip.text;
    noticeDismissEl.dataset.action = "tip";
    noticeDismissEl.dataset.tipId = tip.id;
    noticeDismissEl.setAttribute("aria-label", "Dismiss this tip");
    recordTipShown(tip.id);
  }
}
