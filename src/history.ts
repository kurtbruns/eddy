/* --------------------------- History ------------------------------ */
// Snapshot-based undo/redo of the document (the paths). Each entry also records
// the draw anchor (active path index + draw end) as it was when committed, so
// undo/redo restore where you were drawing even across structural changes.

import { redoBtn, undoBtn } from "./dom";
import { persist } from "./persistence";
import { render } from "./render";
import { state, ui } from "./state";
import type { HistoryEntry, Path, PointRef } from "./types";

let history: HistoryEntry[] = [];
let histIndex = -1;

const snapshot = (): string => JSON.stringify(state.paths);

// The point id the draw anchor sits on — the active path's draw-end endpoint —
// or null when there's no active path. Recorded per entry so restore() re-finds
// the active spline by identity, immune to the index shifts a join/split/delete
// causes. (Point ids travel inside the JSON snapshot, so the same id resolves on
// the restored graph.) Independent of the current tool, matching the previous
// index-based anchor which was preserved across a tool switch.
function anchorPointId(): string | null {
  const a = state.activePath;
  if (!a || a.points.length === 0) {
    return null;
  }
  const i = state.drawEnd === "start" ? 0 : a.points.length - 1;
  return a.points[i].id;
}

// Find the point carrying `id` across all paths, or null if the snapshot no
// longer holds it (its point was deleted). O(points) — history operations are
// user-paced, so a linear scan is well within budget.
function findById(id: string): PointRef | null {
  for (const path of state.paths) {
    const i = path.points.findIndex((p) => p.id === id);
    if (i >= 0) {
      return { path, i };
    }
  }
  return null;
}

/**
 * Record the current paths as a new history entry and auto-save; a no-op if
 * the paths are unchanged since the last commit.
 */
export function commit() {
  const snap = snapshot();
  if (histIndex >= 0 && history[histIndex].snap === snap) {
    return;
  }
  history = history.slice(0, histIndex + 1);
  history.push({
    snap,
    anchorId: anchorPointId(),
    drawEnd: state.drawEnd,
  });
  histIndex = history.length - 1;
  updateHistoryButtons();
  persist(state.paths); // auto-save on every committed edit
}

function restore(entry: HistoryEntry) {
  // Capture the selected points' ids before swapping the object graph, so we can
  // re-find them by identity in the restored snapshot — indices shift under
  // join/split/delete, ids don't.
  const selIds = state.selection
    .map((s) => s.path.points[s.i]?.id)
    .filter((id): id is string => id !== undefined);

  state.paths = JSON.parse(entry.snap) as Path[];
  state.dragging = null;
  state.marquee = null;
  ui.isMarquee = false;

  // Restore the draw anchor by the id of the point it sat on: whichever path now
  // holds that point is the active spline, whatever index it landed at.
  const anchor = entry.anchorId ? findById(entry.anchorId) : null;
  state.activePath = anchor ? anchor.path : null;
  state.drawEnd = entry.drawEnd;

  // Rebind the selection by id, dropping any point the snapshot no longer has.
  state.selection = [];
  for (const id of selIds) {
    const ref = findById(id);
    if (ref) {
      state.selection.push(ref);
    }
  }

  render();
}

export function undo() {
  if (histIndex <= 0) {
    return;
  }
  restore(history[--histIndex]);
  updateHistoryButtons();
}
export function redo() {
  if (histIndex >= history.length - 1) {
    return;
  }
  restore(history[++histIndex]);
  updateHistoryButtons();
}
function updateHistoryButtons() {
  undoBtn.disabled = histIndex <= 0;
  redoBtn.disabled = histIndex >= history.length - 1;
}
