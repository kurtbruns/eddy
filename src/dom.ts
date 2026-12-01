/* ------------------------------- DOM ------------------------------ */
// The static element handles and the two tiny DOM helpers everything shares.
// `getElementById` runs at module-eval, which is safe because the app's
// <script type="module"> is deferred — the document is fully parsed first.

/**
 * Typed `getElementById`. Every id here is present in index.html, so a missing
 * element is a programming error — fail fast with a clear message rather than
 * handing back a null typed as a live element that crashes later on first use.
 */
export const byId = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing #${id} in index.html`);
  }
  return el as T;
};

/**
 * A CSS custom property's value, read live so canvas colours track the theme.
 */
export function getVar(name: string): string {
  return getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
}

export const canvas = byId<HTMLCanvasElement>("canvas");
export const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
export const noticeEl = byId("notice");
export const noticeTextEl = byId("notice-text");
export const noticeReloadEl = byId<HTMLButtonElement>("notice-reload");
export const noticeDismissEl = byId<HTMLButtonElement>("notice-dismiss");
export const undoBtn = byId<HTMLButtonElement>("undo-btn");
export const redoBtn = byId<HTMLButtonElement>("redo-btn");
export const deleteBtn = byId<HTMLButtonElement>("delete-btn");
export const flipVBtn = byId<HTMLButtonElement>("flip-v-btn");
export const flipHBtn = byId<HTMLButtonElement>("flip-h-btn");
export const connectDefaultToggle = byId<HTMLInputElement>(
  "connect-default-toggle",
);
export const drawEndBtn = byId<HTMLButtonElement>("draw-end-btn");
export const editDivider = byId("edit-divider");
export const zoomLabel = byId("zoom-reset");
export const emptyHintEl = byId("empty-hint");
export const bgAddBtn = byId<HTMLButtonElement>("bg-add-btn");
export const bgControls = byId("bg-controls");
export const bgEditBtn = byId<HTMLButtonElement>("bg-edit-btn");
export const bgOpacity = byId<HTMLInputElement>("bg-opacity");
export const bgRemoveBtn = byId<HTMLButtonElement>("bg-remove-btn");
export const bgInput = byId<HTMLInputElement>("bg-input");
