/* ------------------------------- Main ----------------------------- */
// Eddy, an interactive spline editor — the entry point.
//
// The document is a list of *paths*, each { points: [{x,y,type}], closed }.
// Points live in world coordinates; a view transform { x, y, scale } maps
// world -> screen so the canvas can be panned and zoomed. One path is "active":
// empty-canvas clicks append points to it. Each path is solved independently by
// spiro into bezier "strands".
//
// The editor is split into modules (types, dom, state, solve, render, history,
// storage, tips, persistence, commands, input). This file owns *only* the side
// effects — every addEventListener, the ResizeObserver, and the boot — so module
// load order stays free of surprises.

import "./style.css";
import {
  importBackgroundFile,
  loadBackground,
  removeBackground,
  saveBackground,
} from "./background";
import {
  deleteSelected,
  exportSvg,
  flipSelection,
  importFile,
  setDrawEnd,
  setTool,
  setType,
} from "./commands";
import {
  bgAddBtn,
  bgEditBtn,
  bgInput,
  bgOpacity,
  bgRemoveBtn,
  byId,
  canvas,
  connectDefaultToggle,
  drawEndBtn,
  noticeDismissEl,
  noticeReloadEl,
  redoBtn,
  undoBtn,
  zoomLabel,
} from "./dom";
import { redo, undo } from "./history";
import {
  onBlur,
  onDblClick,
  onKeyDown,
  onKeyUp,
  onPointerCancel,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onWheel,
  updateHoverConnect,
} from "./input";
import {
  dismissSyncNotice,
  restoreSaved,
  syncFromStorage,
} from "./persistence";
import {
  dismissFlash,
  flashNotice,
  observeCanvasSize,
  refreshCursor,
  render,
  resetView,
  updateNotice,
  zoomAt,
} from "./render";
import { POINT_TYPES, state, TYPE_DESC, ui } from "./state";
import { dismissTip, resetTips } from "./tips";
import type { LicenseData, LicenseEntry, PointType, Tool } from "./types";

/* -------------------------- Canvas events ------------------------- */

canvas.addEventListener("pointerdown", onPointerDown);
canvas.addEventListener("pointermove", onPointerMove);
canvas.addEventListener("pointerup", onPointerUp);
canvas.addEventListener("pointercancel", onPointerCancel);
canvas.addEventListener("dblclick", onDblClick);
canvas.addEventListener("wheel", onWheel, { passive: false });

window.addEventListener("keydown", onKeyDown);
window.addEventListener("keyup", onKeyUp);
window.addEventListener("blur", onBlur);

// Notice when another same-origin tab saves the shared drawing. The `storage`
// event fires live in every other open tab on each autosave; this tab never
// swaps its own document silently — it just raises the "updated in another tab"
// banner so the user can Reload to take it (see persistence.ts).
window.addEventListener("storage", syncFromStorage);

// Re-render when the OS switches between light and dark so the canvas (which
// reads its colours from CSS variables) picks up the new theme immediately.
window
  .matchMedia("(prefers-color-scheme: dark)")
  .addEventListener("change", render);

/* --------------------------- Wire up UI --------------------------- */

const typeButtons = byId("type-buttons");
const typeDescEl = byId("type-desc");
// dataset values on these buttons are authored in index.html as point types /
// tools, so the narrowing cast is safe.
const closestButton = (e: Event): HTMLButtonElement | null =>
  (e.target as HTMLElement | null)?.closest("button") ?? null;
typeButtons.addEventListener("click", (e) => {
  // setType validates the string against POINT_TYPES, so no cast is needed here.
  const t = closestButton(e);
  if (t?.dataset.type) {
    setType(t.dataset.type);
  }
});
// Hovering a segment previews that type's description without committing;
// leaving the control restores the active type's description.
typeButtons.addEventListener("pointerover", (e) => {
  const type = closestButton(e)?.dataset.type;
  // dataset.type is authored in index.html; validate it (like setType) so the
  // hover preview only ever shows a real knot type and the cast is checked.
  if (!type || !POINT_TYPES.includes(type as PointType)) {
    return;
  }
  ui.hoverType = type as PointType;
  typeDescEl.textContent = TYPE_DESC[ui.hoverType];
});
typeButtons.addEventListener("pointerleave", () => {
  ui.hoverType = null;
  typeDescEl.textContent = TYPE_DESC[state.activeType] ?? "";
});
byId<HTMLInputElement>("polygon-toggle").addEventListener("change", (e) => {
  state.showPolygon = (e.target as HTMLInputElement).checked;
  render();
});
connectDefaultToggle.addEventListener("change", (e) => {
  state.connectByDefault = (e.target as HTMLInputElement).checked;
  updateHoverConnect(); // the pending action under the cursor may have flipped
  refreshCursor();
});
// The ⇆ button swaps which end of the active spline new points extend from.
drawEndBtn.addEventListener("click", () =>
  setDrawEnd(state.drawEnd === "end" ? "start" : "end"),
);
byId("tool-seg").addEventListener("click", (e) => {
  const b = closestButton(e);
  if (b) {
    setTool(b.dataset.tool as Tool);
  }
});
byId("delete-btn").addEventListener("click", deleteSelected);
// ⇧V / ⇧H equivalents: mirror the selection left↔right / top↔bottom.
byId("flip-v-btn").addEventListener("click", () => flipSelection("x"));
byId("flip-h-btn").addEventListener("click", () => flipSelection("y"));
byId("export-btn").addEventListener("click", exportSvg);

// Open and Import both open the same hidden file picker; which button was
// clicked sets what happens to the chosen file — Open replaces the document,
// Import merges (appends) its paths. The mode is captured at click time and
// held, since the native picker blocks until a file comes back. Resetting
// `.value` first lets the same file be picked twice in a row.
const importInput = byId<HTMLInputElement>("import-input");
let importMerge = false;
const pickFile = (merge: boolean) => {
  importMerge = merge;
  importInput.value = "";
  importInput.click();
};
byId("open-btn").addEventListener("click", () => pickFile(false));
byId("import-btn").addEventListener("click", () => pickFile(true));
importInput.addEventListener("change", () => {
  const file = importInput.files?.[0];
  if (file) {
    importFile(file, importMerge);
  }
});

/* -------------------------- Background image ---------------------- */
// A tracing reference behind the drawing. Add/Replace opens a picker; the chosen
// image drops in centered and lands straight in edit-background mode so it can be
// positioned. Opacity dims it; Edit position re-enters the move/scale mode;
// Remove clears it. Its position/size/opacity persist under their own key.

// Clearing hover affordances before showing the edit frame keeps a stale draw
// preview from lingering on top of the image.
const clearHovers = () => {
  state.hoverConnect = null;
  state.hoverDraw = null;
  state.hoverCut = null;
};

// Reset .value first so re-picking the same file still fires `change`.
bgAddBtn.addEventListener("click", () => {
  bgInput.value = "";
  bgInput.click();
});
bgInput.addEventListener("change", async () => {
  const file = bgInput.files?.[0];
  if (!file) {
    return;
  }
  try {
    const bg = await importBackgroundFile(file);
    bgOpacity.value = String(Math.round(bg.opacity * 100));
    ui.editingBackground = true; // drop straight into positioning
    clearHovers();
    refreshCursor();
    render();
    flashNotice("Background added — drag to position it.", "info");
  } catch {
    flashNotice("Couldn't load that image.", "error");
  }
});
bgEditBtn.addEventListener("click", () => {
  if (!state.background) {
    return;
  }
  ui.editingBackground = !ui.editingBackground;
  if (ui.editingBackground) {
    clearHovers();
  }
  refreshCursor();
  render();
});
// Live opacity while dragging the slider; persist once it settles (`change`), so
// the image's data URL isn't rewritten to storage on every intermediate value.
bgOpacity.addEventListener("input", () => {
  if (!state.background) {
    return;
  }
  state.background.opacity = +bgOpacity.value / 100;
  render();
});
bgOpacity.addEventListener("change", saveBackground);
bgRemoveBtn.addEventListener("click", () => {
  removeBackground();
  refreshCursor();
  render();
});

undoBtn.addEventListener("click", undo);
redoBtn.addEventListener("click", redo);
byId("zoom-in").addEventListener("click", () =>
  zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 1.2),
);
byId("zoom-out").addEventListener("click", () =>
  zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 1 / 1.2),
);
zoomLabel.addEventListener("click", resetView);

// The tip banner's × retires that tip for good; "Reset tips" (in the How-to-use
// panel) brings them all back. Both just re-render the banner from the updated
// dismissed-set — no full redraw needed, since the drawing itself is unchanged.
// The banner's × does double duty (see updateNotice): dismiss a cross-tab sync
// conflict, or retire an onboarding tip. dataset.action says which is showing.
noticeDismissEl.addEventListener("click", () => {
  if (noticeDismissEl.dataset.action === "flash") {
    dismissFlash();
    return;
  }
  if (noticeDismissEl.dataset.action === "sync") {
    dismissSyncNotice();
    updateNotice();
    return;
  }
  const id = noticeDismissEl.dataset.tipId;
  if (!id) {
    return;
  }
  dismissTip(id);
  updateNotice();
});
// Reload to adopt the other tab's version of the drawing. A plain reload re-runs
// restoreSaved, which loads whatever is now in localStorage — the newer save.
noticeReloadEl.addEventListener("click", () => location.reload());
byId("reset-tips").addEventListener("click", () => {
  resetTips();
  updateNotice();
});

// Build stamp. __APP_VERSION__/__GIT_SHA__/__BUILD_TIME__/__REPO_URL__ are frozen
// in at build time by Vite's `define` (see vite.config.js). Rendered into the
// sidebar footer so a bug report can quote the exact deployed build; the full
// build time rides along in the title tooltip. The SHA deep-links to its commit
// — the true deploy identifier, since continuous deploys run ahead of the last
// release tag — falling back to plain text when there's no repo or git ("dev").
const buildEl = document.getElementById("build");
if (buildEl) {
  buildEl.title = `Eddy v${__APP_VERSION__} (${__GIT_SHA__}) — built ${__BUILD_TIME__}`;
  buildEl.append(`v${__APP_VERSION__} · `);
  if (__REPO_URL__ && __GIT_SHA__ !== "dev") {
    const sha = document.createElement("a");
    sha.className = "build-sha";
    sha.textContent = __GIT_SHA__;
    sha.href = `${__REPO_URL__}/commit/${__GIT_SHA__}`;
    sha.target = "_blank";
    sha.rel = "noopener noreferrer";
    sha.title = "View this commit on GitHub";
    buildEl.append(sha);
  } else {
    buildEl.append(__GIT_SHA__);
  }
}

// Licenses & attribution modal. Eddy's own MIT terms plus the
// copyright + full license text of every third-party dependency bundled into
// the shipped JS. The list is generated at build time from the real module
// graph (see vite-plugin-licenses.js) and fetched lazily the first time the
// modal opens, so it can never drift from what actually ships — and the heavy
// license text stays out of the main bundle.
const licenseBtn = document.getElementById("license-btn");
const licenseDialog = document.getElementById(
  "license-dialog",
) as HTMLDialogElement | null;
if (
  licenseBtn &&
  licenseDialog &&
  typeof licenseDialog.showModal === "function"
) {
  const licenseBody = byId("license-body");
  const el = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string | null,
    text?: string | null,
  ): HTMLElementTagNameMap[K] => {
    const node = document.createElement(tag);
    if (className) {
      node.className = className;
    }
    if (text != null) {
      node.textContent = text;
    }
    return node;
  };
  const link = (label: string, href: string) => {
    const a = el("a", "license-link", label);
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    return a;
  };

  // One dependency (or Eddy itself) → a collapsible entry.
  const renderEntry = (entry: LicenseEntry, open: boolean) => {
    const item = el("details", "license-item");
    if (open) {
      item.open = true;
    }

    const summary = el("summary");
    summary.append(el("span", "license-name", entry.name || "—"));
    const meta = [entry.version && `v${entry.version}`, entry.license]
      .filter(Boolean)
      .join(" · ");
    if (meta) {
      summary.append(el("span", "license-meta", meta));
    }
    item.append(summary);

    if (entry.publisher) {
      item.append(el("p", "license-by", entry.publisher));
    }

    const links = [];
    // Eddy's own entry: a "Home" link would just point back at the running app,
    // so surface only the source repository.
    if (entry.homepage && !entry.self) {
      links.push(link("Home", entry.homepage));
    }
    if (
      entry.repository &&
      (entry.self || entry.repository !== entry.homepage)
    ) {
      links.push(link("Repository", entry.repository));
    }
    if (links.length) {
      const row = el("p", "license-links");
      links.forEach((a, i) => {
        if (i) {
          row.append(document.createTextNode(" · "));
        }
        row.append(a);
      });
      item.append(row);
    }

    if (entry.texts?.length) {
      for (const t of entry.texts) {
        item.append(el("pre", "license-text", t.text));
      }
    } else {
      item.append(
        el(
          "p",
          "license-note",
          `Full license text not bundled by this package — see its homepage. SPDX: ${entry.license}.`,
        ),
      );
    }
    return item;
  };

  const section = (
    heading: string,
    entries: LicenseEntry[],
    openFirst: boolean,
  ) => {
    const sec = el("section", "license-section");
    sec.append(el("h3", null, heading));
    entries.forEach((e, i) => {
      sec.append(renderEntry(e, openFirst && i === 0));
    });
    return sec;
  };

  let loaded = false;
  const load = async () => {
    if (loaded) {
      return;
    }
    try {
      const res = await fetch("./third-party-licenses.json", {
        cache: "no-cache",
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as LicenseData;
      licenseBody.replaceChildren();
      if (data.app) {
        licenseBody.append(section("Eddy", [data.app], true));
      }
      if (data.thirdParty?.length) {
        licenseBody.append(
          section("Bundled third-party code", data.thirdParty, false),
        );
      }
      if (!licenseBody.childElementCount) {
        licenseBody.append(
          el("p", "license-note", "No third-party code is bundled."),
        );
      }
      loaded = true;
    } catch {
      licenseBody.replaceChildren(
        el("p", "license-note", "Couldn’t load license information."),
      );
    }
  };

  licenseBtn.addEventListener("click", () => {
    load();
    licenseDialog.showModal();
  });
  byId("license-close").addEventListener("click", () => licenseDialog.close());
  // Click on the backdrop (outside the dialog box) closes it; Esc is native.
  licenseDialog.addEventListener("click", (e) => {
    if (e.target === licenseDialog) {
      licenseDialog.close();
    }
  });
}

/* ------------------------------ Boot ------------------------------ */
// Initial sizing + first-load restore fire once the canvas has a real layout
// size (in Vite dev that's after this module runs, since CSS is injected by JS).
// The saved tracing image (if any) decodes asynchronously and repaints when it
// arrives — independent of the document restore, since it lives under its own key.
observeCanvasSize(() => {
  restoreSaved();
  loadBackground()
    .then((bg) => {
      if (bg) {
        bgOpacity.value = String(Math.round(bg.opacity * 100));
        render();
      }
    })
    .catch(() => {
      /* no usable saved background — carry on without one */
    });
});
