/* ------------------------------- DOM ------------------------------ */
// The static element handles and the two tiny DOM helpers everything shares.
// `getElementById` runs at module-eval, which is safe because the app's
// <script type="module"> is deferred — the document is fully parsed first.

// Typed element lookup. Every id here is present in index.html, so a missing
// element is a programming error, not a runtime case to branch on.
export const byId = <T extends HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

// A CSS custom property, read live so canvas colours track the active theme.
export function getVar(name: string): string {
  return getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
}

export const canvas = byId<HTMLCanvasElement>("canvas");
export const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
export const noticeEl = byId("notice");
export const noticeTextEl = byId("notice-text");
export const noticeDismissEl = byId<HTMLButtonElement>("notice-dismiss");
export const undoBtn = byId<HTMLButtonElement>("undo-btn");
export const redoBtn = byId<HTMLButtonElement>("redo-btn");
export const deleteBtn = byId<HTMLButtonElement>("delete-btn");
export const connectDefaultToggle = byId<HTMLInputElement>(
  "connect-default-toggle",
);
export const drawEndBtn = byId<HTMLButtonElement>("draw-end-btn");
export const editDivider = byId("edit-divider");
export const zoomLabel = byId("zoom-reset");
export const emptyHintEl = byId("empty-hint");
