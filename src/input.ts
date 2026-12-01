/* -------------------------- Interaction --------------------------- */
// The pointer/keyboard/wheel handlers and the hover-affordance computation.
// These are exported as plain functions; main.ts owns the actual
// addEventListener registrations so all side effects live in one place.

import {
  type BgHandle,
  bgContainsWorld,
  bgCorners,
  bgHitHandle,
  oppositeCorner,
  saveBackground,
} from "./background";
import {
  copySelection,
  cutAt,
  deleteSelected,
  drawClickAction,
  flipSelection,
  pasteClipboard,
  setTool,
  setType,
  stopDrawing,
} from "./commands";
import { canvas } from "./dom";
import { commit, redo, undo } from "./history";
import { refreshCursor, render, zoomAt } from "./render";
import { curveHit, hitTest } from "./solve";
import {
  clearSelection,
  DRAG_THRESHOLD,
  drawAnchor,
  endpointRole,
  isSelected,
  makePoint,
  POINT_TYPES,
  screenToWorld,
  selectSingle,
  state,
  toggleSelection,
  ui,
  view,
} from "./state";
import type { CutRef, DrawPress, HoverConnect, PointRef, Vec } from "./types";

// Input flags private to this module (never read from elsewhere).
let panStart: { x: number; y: number; vx: number; vy: number } | null = null;
let dragLast: Vec | null = null; // world position at the previous drag frame, for delta-based moves
let pressScreen: Vec | null = null; // screen position where the current press began (click-vs-drag)
let pointerMoved = false; // has the pointer moved past the drag threshold since press?
let drawPress: DrawPress | null = null; // a point pressed in Pen; its click action is deferred

// The in-progress background move/scale (edit-background mode). A move drags the
// image by a world delta; a scale drags one corner about the opposite (`anchor`)
// corner, kept fixed. `dirX`/`dirY` are the sign of the natural-dimension
// direction from the anchor to the grabbed corner, so scaling and repositioning
// fall out of one projection. Not undoable — the background is workspace state.
type BgDrag =
  | { mode: "move"; startWorld: Vec; startX: number; startY: number }
  | {
      mode: "scale";
      anchor: Vec;
      dirX: 1 | -1;
      dirY: 1 | -1;
      natW: number;
      natH: number;
    };
let bgDrag: BgDrag | null = null;

// Pointer position in screen (CSS) pixels relative to the canvas.
function eventPos(e: MouseEvent): Vec {
  const r = canvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

/**
 * Pointer-down on the canvas: start a pan, or hand off to the active tool's
 * press handler (which arms a drag / point add / marquee).
 */
export function onPointerDown(e: PointerEvent) {
  ui.lastMouse = eventPos(e);
  ui.altHeld = e.altKey;
  pressScreen = { x: ui.lastMouse.x, y: ui.lastMouse.y };
  pointerMoved = false;
  drawPress = null;

  // Pan with space+drag or the middle mouse button.
  if (ui.spaceHeld || e.button === 1) {
    e.preventDefault();
    ui.isPanning = true;
    panStart = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
    canvas.setPointerCapture(e.pointerId);
    refreshCursor();
    return;
  }
  if (e.button !== 0) {
    return;
  }

  const world = screenToWorld(ui.lastMouse.x, ui.lastMouse.y);

  // Edit-background mode claims the gesture before either tool: drag the image
  // to move it, a corner handle to scale it.
  if (ui.editingBackground && state.background) {
    onBackgroundPointerDown(world, ui.lastMouse);
    canvas.setPointerCapture(e.pointerId);
    refreshCursor();
    render();
    return;
  }

  const hit = hitTest(world);

  // The active tool decides what the press means; capture/refresh/render is shared.
  if (state.tool === "draw") {
    onDrawPointerDown(world, hit);
  } else {
    onSelectPointerDown(e, world, hit);
  }

  canvas.setPointerCapture(e.pointerId);
  refreshCursor();
  render();
}

// EDIT BACKGROUND: arm a move (press inside the image) or a scale (press on a
// corner handle). A press outside the image is a no-op — the toggle or Esc, not
// an empty click, leaves edit mode.
function onBackgroundPointerDown(world: Vec, screen: Vec) {
  const bg = state.background;
  if (!bg) {
    return;
  }
  const handle = bgHitHandle(bg, screen);
  if (handle) {
    const anchorKey: BgHandle = oppositeCorner(handle);
    bgDrag = {
      mode: "scale",
      anchor: bgCorners(bg)[anchorKey],
      dirX: handle === "ne" || handle === "se" ? 1 : -1,
      dirY: handle === "sw" || handle === "se" ? 1 : -1,
      natW: bg.img.naturalWidth,
      natH: bg.img.naturalHeight,
    };
    return;
  }
  if (bgContainsWorld(bg, world)) {
    bgDrag = { mode: "move", startWorld: world, startX: bg.x, startY: bg.y };
  }
}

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

  const insert = curveHit(ui.lastMouse);
  if (insert && ui.altHeld) {
    // ⌥-click the curve to cut it: open a closed loop, or split an open path.
    cutAt(insert.path, insert.seg);
    return;
  }
  if (insert) {
    // Insert a point into the curve under the cursor (open or closed path).
    insert.path.points.splice(
      insert.index,
      0,
      makePoint(insert.world.x, insert.world.y, state.activeType),
    );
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
  const pt = makePoint(world.x, world.y, state.activeType);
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
  ui.isMarquee = true;
  state.marquee = { a: { ...world }, b: { ...world }, additive: e.shiftKey };
}

/**
 * Pointer-move on the canvas: drive an active pan/marquee/drag, or (when idle)
 * recompute the hover affordances and cursor.
 */
export function onPointerMove(e: PointerEvent) {
  ui.lastMouse = eventPos(e);
  ui.altHeld = e.altKey;

  if (ui.isPanning && panStart) {
    view.x = panStart.vx + (e.clientX - panStart.x);
    view.y = panStart.vy + (e.clientY - panStart.y);
    render();
    return;
  }
  if (ui.isMarquee && state.marquee) {
    state.marquee.b = screenToWorld(ui.lastMouse.x, ui.lastMouse.y);
    render();
    return;
  }
  if (bgDrag) {
    moveBackground(screenToWorld(ui.lastMouse.x, ui.lastMouse.y));
    return;
  }
  if (state.dragging) {
    const dragging = state.dragging;
    // Ignore sub-threshold jitter so a click stays a click (this is how a Draw
    // point-press decides between "move the point" and "resume/close/join").
    if (!pointerMoved) {
      if (
        pressScreen &&
        Math.hypot(
          ui.lastMouse.x - pressScreen.x,
          ui.lastMouse.y - pressScreen.y,
        ) < DRAG_THRESHOLD
      ) {
        return;
      }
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
      dragLast = screenToWorld(ui.lastMouse.x, ui.lastMouse.y); // start the delta from here — no jump
      render();
      return;
    }
    // Move the dragged point(s) by the pointer delta. In Select the whole
    // selection travels together; in Draw only the grabbed point moves, so the
    // draw anchor's highlight/arrow stay where they are.
    const world = screenToWorld(ui.lastMouse.x, ui.lastMouse.y);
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

  // In edit-background mode neither tool's hover affordances apply; just keep the
  // move/resize cursor current.
  if (ui.editingBackground) {
    refreshCursor();
    return;
  }
  updateHoverConnect();
  updateHoverCut();
  refreshCursor();
}

// Apply the in-progress background move/scale to the current pointer world
// position. A scale projects the pointer's offset from the fixed anchor corner
// onto the image's natural diagonal — that projection *is* the new world scale —
// then repositions so the anchor corner stays put and the aspect ratio holds. A
// floor keeps the image at least a grabbable size on screen.
function moveBackground(world: Vec) {
  const bg = state.background;
  if (!bg || !bgDrag) {
    bgDrag = null;
    return;
  }
  if (bgDrag.mode === "move") {
    bg.x = bgDrag.startX + (world.x - bgDrag.startWorld.x);
    bg.y = bgDrag.startY + (world.y - bgDrag.startWorld.y);
    render();
    return;
  }
  const { anchor, dirX, dirY, natW, natH } = bgDrag;
  const dx = dirX * natW;
  const dy = dirY * natH;
  const proj =
    ((world.x - anchor.x) * dx + (world.y - anchor.y) * dy) /
    (dx * dx + dy * dy);
  const minScale = 16 / view.scale / Math.hypot(natW, natH);
  const scale = Math.max(proj, minScale);
  const w = natW * scale;
  const h = natH * scale;
  bg.scale = scale;
  bg.x = dirX > 0 ? anchor.x : anchor.x - w;
  bg.y = dirY > 0 ? anchor.y : anchor.y - h;
  render();
}

const sameHover = (a: HoverConnect | null, b: HoverConnect | null): boolean =>
  a === b ||
  (!!a && !!b && a.path === b.path && a.i === b.i && a.kind === b.kind);
const samePt = (a: PointRef | null, b: PointRef | null): boolean =>
  a === b || (!!a && !!b && a.path === b.path && a.i === b.i);

/**
 * Recompute the Draw hover affordances: which endpoint a click would join/close/
 * switch to (hoverConnect), and — for an endpoint of a path we're not currently
 * drawing — the "draw from here" endpoint (hoverDraw). Depends on ⌥ and
 * "connect by default", so it also runs on ⌥ changes.
 */
export function updateHoverConnect() {
  let hover: HoverConnect | null = null;
  let hoverDraw: PointRef | null = null;
  if (state.tool === "draw") {
    const hit = hitTest(screenToWorld(ui.lastMouse.x, ui.lastMouse.y));
    if (drawAnchor()) {
      const role = hit && endpointRole(hit);
      // drawFrom previews as the "draw from here" arrow, like a plain resume;
      // the others (close/switch/join) show their own connect markers.
      if (role && role.kind === "drawFrom") {
        hoverDraw = { path: hit.path, i: hit.i };
      } else if (role) {
        hover = { path: hit.path, i: hit.i, kind: role.kind };
      }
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
      if (!a || a.path !== hit.path || a.i !== hit.i) {
        hoverDraw = { path: hit.path, i: hit.i };
      }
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

const sameCut = (a: CutRef | null, b: CutRef | null): boolean =>
  a === b || (!!a && !!b && a.path === b.path && a.seg === b.seg);

// Recompute which segment a ⌥-click would cut out. Only offered while ⌥ is held
// and the cursor is over a curve (not a point), so it also runs on ⌥ changes.
function updateHoverCut() {
  let cut: CutRef | null = null;
  if (
    state.tool === "draw" &&
    ui.altHeld &&
    !state.dragging &&
    !hitTest(screenToWorld(ui.lastMouse.x, ui.lastMouse.y))
  ) {
    const c = curveHit(ui.lastMouse);
    if (c) {
      cut = { path: c.path, seg: c.seg };
    }
  }
  if (!sameCut(cut, state.hoverCut)) {
    state.hoverCut = cut;
    render();
  }
}

/**
 * Pointer-up on the canvas: finish the in-progress pan/marquee/drag, run a
 * clean point-click's deferred pen action, and commit any document change.
 */
export function onPointerUp(e: PointerEvent) {
  ui.lastMouse = eventPos(e);
  if (bgDrag) {
    bgDrag = null;
    saveBackground(); // persist the new position/size once, at the drag's end
    canvas.releasePointerCapture(e.pointerId);
    refreshCursor();
    return;
  }
  if (ui.isPanning) {
    ui.isPanning = false;
  } else if (ui.isMarquee) {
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
}

/**
 * Abort an in-progress gesture cleanly when the pointer stream is canceled
 * (touch interrupted, browser gesture takeover, window losing the pointer) and
 * no pointerup will arrive. The cancel isn't a click, so a deferred draw action
 * is dropped; any point add/move already applied is committed.
 */
export function onPointerCancel(e: PointerEvent) {
  const wasDragging = !!state.dragging;
  if (bgDrag) {
    bgDrag = null;
    saveBackground(); // keep whatever move/scale had been applied
  }
  ui.isPanning = false;
  ui.isMarquee = false;
  state.marquee = null;
  state.dragging = null;
  drawPress = null;
  pointerMoved = false;
  try {
    canvas.releasePointerCapture(e.pointerId);
  } catch {
    /* capture may already be lost when the cancel fires */
  }
  if (wasDragging) {
    commit();
  }
  refreshCursor();
  render();
}

/**
 * Double-click a point (Select tool) to select its whole path.
 */
export function onDblClick(e: MouseEvent) {
  if (state.tool !== "select") {
    return;
  }
  const pos = eventPos(e);
  const hit = hitTest(screenToWorld(pos.x, pos.y));
  if (!hit) {
    return;
  }
  state.selection = hit.path.points.map((_, i) => ({ path: hit.path, i }));
  render();
}

// Resolve a Select-tool rubber-band. A plain marquee replaces the selection with
// the points inside; a Shift-marquee adds them. With no movement (a plain click
// on empty), the plain case clears the selection and the Shift case leaves it be.
// Selection isn't part of the document, so this never touches history.
function finishMarquee() {
  if (!state.marquee) {
    return;
  }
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
        if (p.x >= minx && p.x <= maxx && p.y >= miny && p.y <= maxy) {
          inside.push({ path, i });
        }
      });
    }
  }
  if (additive) {
    for (const s of inside) {
      if (!isSelected(s.path, s.i)) {
        state.selection.push(s);
      }
    }
  } else {
    state.selection = inside;
  }
  ui.isMarquee = false;
  state.marquee = null;
  render();
}

/**
 * Wheel: pan by default; zoom about the cursor with ctrl/cmd or a pinch.
 */
export function onWheel(e: WheelEvent) {
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) {
    const pos = eventPos(e);
    zoomAt(pos.x, pos.y, Math.exp(-e.deltaY * 0.01));
  } else {
    view.x -= e.deltaX;
    view.y -= e.deltaY;
    render();
  }
}

/**
 * Keydown shortcuts: ⌥ affordances, undo/redo, select-all, tool switches,
 * Escape, delete, and 1–3 to set the point type.
 */
export function onKeyDown(e: KeyboardEvent) {
  if (e.key === "Alt") {
    ui.altHeld = true;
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
  if (mod && (e.key === "c" || e.key === "C")) {
    // Defer to the browser while text is selected (e.g. in the license modal), so
    // ⌘C still copies that text; otherwise copy the fully-selected path(s).
    if (window.getSelection()?.toString()) {
      return;
    }
    e.preventDefault();
    copySelection();
    return;
  }
  if (mod && (e.key === "v" || e.key === "V")) {
    e.preventDefault();
    pasteClipboard();
    return;
  }
  if (mod) {
    return; // leave the remaining browser/OS shortcuts alone
  }

  // Select-only flips: ⇧V mirrors the selection left↔right (over the vertical
  // axis), ⇧H top↔bottom (over the horizontal axis). These sit after the `mod`
  // early-return above, so ⌘/Ctrl+⇧V stays paste rather than a flip; each needs
  // Select mode and a real Shift (the `|| "V"` branch also catches Caps Lock).
  if (
    e.shiftKey &&
    state.tool === "select" &&
    (e.key === "v" || e.key === "V")
  ) {
    e.preventDefault();
    flipSelection("x");
    return;
  }
  if (
    e.shiftKey &&
    state.tool === "select" &&
    (e.key === "h" || e.key === "H")
  ) {
    e.preventDefault();
    flipSelection("y");
    return;
  }

  if (e.key === "Escape") {
    // Editing the background takes Escape first (leave that mode); otherwise
    // Draw finishes the active stroke and Select clears the selection.
    if (ui.editingBackground) {
      ui.editingBackground = false;
      refreshCursor();
      render();
    } else if (state.tool === "draw") {
      stopDrawing();
    } else {
      clearSelection();
      render();
    }
  } else if (e.key === "d" || e.key === "D") {
    if (document.activeElement?.tagName === "BUTTON") {
      (document.activeElement as HTMLElement).blur();
    }
    setTool("draw");
  } else if (e.key === "a" || e.key === "A") {
    // Plain A picks the Select tool (⌘/Ctrl+A — select all — is handled above).
    if (document.activeElement?.tagName === "BUTTON") {
      (document.activeElement as HTMLElement).blur();
    }
    setTool("select");
  } else if (e.key === " ") {
    if (document.activeElement?.tagName === "BUTTON") {
      (document.activeElement as HTMLElement).blur();
    }
    e.preventDefault();
    ui.spaceHeld = true;
    refreshCursor();
  } else if (e.key === "Backspace" || e.key === "Delete") {
    e.preventDefault();
    deleteSelected();
  } else if (e.key >= "1" && e.key <= "3") {
    setType(POINT_TYPES[+e.key - 1]);
  }
}

/**
 * Keyup: release the space (pan) and ⌥ modifiers, refreshing affordances.
 */
export function onKeyUp(e: KeyboardEvent) {
  if (e.key === " ") {
    ui.spaceHeld = false;
    refreshCursor();
  } else if (e.key === "Alt") {
    ui.altHeld = false;
    updateHoverConnect();
    updateHoverCut(); // ⌥ up → drop the cut preview
    refreshCursor();
  }
}

/**
 * Clear held modifiers on window blur — a modifier can otherwise get stuck if
 * focus leaves mid-press (e.g. ⌥-Tab).
 */
export function onBlur() {
  if (ui.spaceHeld || ui.altHeld) {
    ui.spaceHeld = false;
    ui.altHeld = false;
    updateHoverConnect();
    updateHoverCut();
    refreshCursor();
  }
}
