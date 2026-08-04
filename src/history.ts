/* --------------------------- History ------------------------------ */
// Snapshot-based undo/redo of the document (the paths). Each entry also records
// the draw anchor (active path index + draw end) as it was when committed, so
// undo/redo restore where you were drawing even across structural changes.

import { redoBtn, undoBtn } from "./dom";
import { persist } from "./persistence";
import { render } from "./render";
import { state, ui } from "./state";
import type { HistoryEntry, Path } from "./types";

let history: HistoryEntry[] = [];
let histIndex = -1;

const snapshot = (): string => JSON.stringify(state.paths);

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
    activeIdx: state.activePath ? state.paths.indexOf(state.activePath) : -1,
    drawEnd: state.drawEnd,
  });
  histIndex = history.length - 1;
  updateHistoryButtons();
  persist(state.paths); // auto-save on every committed edit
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
  ui.isMarquee = false;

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
