# Eddy: Behavioral Specification

The minimum set of instructions needed to build a drawing app that behaves like this one: an interactive editor for **Spiro** splines (curvature-continuous curves) over a pannable, zoomable canvas, with two explicit tools — a **Draw** tool and a **Select** tool.

This document describes *behavior*, not implementation. Coordinates are in a **world** space mapped to the screen by a view transform `{ x, y, scale }`.

---

## 1. Document model

- The document is an ordered list of **paths**. A path is `{ points: [...], closed: bool }`.
- A **point** is `{ x, y, type }` in world coordinates. `type` is one of the three point types.
- A path with `closed: true` is a loop (its last point connects back to its first).
- At most one path is the **active path** — the one the Draw tool is currently extending.
- Each path is solved independently into rendered curve geometry. Two or fewer points draw as a straight segment; three or more solve as a Spiro curve.

## 2. Point types

Three knot types, each with a color and a glyph, chosen with keys **1 / 2 / 3**:

| Key | Name    | Meaning                                                             |
|-----|---------|--------------------------------------------------------------------|
| 1   | Corner  | G0 — the path may break direction here (a sharp corner).           |
| 2   | Smooth  | G2 — curvature matches locally; good next to a corner.             |
| 3   | Flowing | G4 — higher-order continuity; the curve carries through the point. |

New points take the current **brush** type. The brush defaults to Smooth.

## 3. Tools & modes

The app is **explicitly moded**. Exactly one tool is active; it decides what every canvas gesture means. This removes the ambiguity of a modeless editor (where clicking an endpoint would have to mean both "edit it" and "resume drawing").

- **Draw** — creates and extends paths. Selects nothing for editing.
- **Select** — chooses, moves, retypes, and deletes existing points. Never draws.

**Switching:** press **D** (Draw) or **A** (Select), or click the tool in the bottom-center toolbar (which highlights the active tool). D and A sit under adjacent left-hand fingers, for fast toggling while drawing right-handed. (A also matches the "direct selection / edit anchor points" tool in Illustrator, Photoshop, and Affinity, which is what this Select tool is.)

- **Default tool is Draw** on a blank document. If a saved drawing is restored on load, open in **Select** (a returning user is editing existing work, not starting a stroke).
- **Draw → Select:** the active stroke is finished (no active path) and Select opens with nothing selected — a clean slate to choose what to edit. (A selection is a deliberate pick; entering Select shouldn't fabricate one from where the pen happened to be. This is deliberately asymmetric with Select → Draw, where a selected endpoint *is* an explicit choice to carry over.)
- **Select → Draw:** if a single open-path endpoint is selected, drawing resumes from it (the symmetric inverse of the handoff above); otherwise the selection is cleared and the next empty-canvas click starts a fresh path (or click an endpoint to draw from it).
- Switching tools never creates an undo entry.

## 4. Draw-mode gestures

- **Empty canvas → add a point.** Extends the active path at its current draw end, or starts a new path if there is none (or the active one is closed). The new point takes the brush type.
- **1 / 2 / 3 → set the brush** for subsequent points. This never rewrites existing points — including the point just placed. (To retype it, switch to Select.)
- **The draw anchor** — the endpoint you extend from — is always highlighted and shows the continuation arrow. It is a persistent state, distinct from any selection.
- **Drag any point → move it** — a *transient* edit that preserves the draw anchor: the highlight and arrow stay put, they never jump to the point being nudged. (A drag is distinct from a click, so this is unambiguous while drawing; a click below the threshold keeps its click meaning.) Exception: when nothing is being drawn, grabbing an *endpoint* starts drawing from it (grabbing an interior point just moves it and stays not-drawing).
- **Click a path endpoint → resume drawing** from that end (it becomes the active path/draw end).
- **Hovering an endpoint of a path you're not drawing** previews the "draw from here" arrow (the same affordance as switching draw ends), so it's clear a click will start drawing from it.
- **Click a free endpoint → connect** (the default). Clicking the active path's **opposite end** (3+ points) **closes** it into a loop; clicking **another open path's** free endpoint **joins** the two into one (drawing continues from the far end of the merged path). With ⌥ held, the action inverts to "just move my pen to this endpoint" — **switch** the draw end (own path) or **draw from** that endpoint (another path), without connecting. A single **"Connect by default"** option governs both cases; turning it off swaps which action ⌥ selects.
- **Click the curve → insert a point** into that segment.
- **⌥-click the curve → cut** it: opening a closed loop into one open path, or splitting an open path into two at that segment.
- **⌥-click a point → delete** it (the curve re-solves and heals through the gap). Two kinds of point qualify: an **interior point** (anything that isn't a free endpoint of an open path; on a closed loop every point is interior), and the **endpoint you're actively drawing from** (the anchor). Every *other* endpoint keeps its connect / draw-from behavior, so ⌥ there still means "move my pen here" — the anchor is the one endpoint ⌥ deletes. (⌥ over a deletable point shows a trash cursor. To delete some other endpoint, use Select.)
- **Draw-end swap** (⇆, in the edit toolbar while drawing an open 2+ point path): flip which end of the active spline new points extend from.
- **Continuation arrow** is shown at the active draw end, indicating where the next point attaches.
- **Esc** finishes the active stroke (clears the active path); the next empty click starts new.

## 5. Select-mode gestures

- **Click a point → select** just that point. Nothing is armed for drawing.
- **1 / 2 / 3 → retype** every selected point (leaving the brush unchanged). A selection whose points have differing types shows the type control as indeterminate.
- **Drag a point → move** it. If multiple points are selected, they all move together by the same delta.
- **Shift-click a point** → add it to / remove it from the selection.
- **Drag on empty canvas → marquee** (rubber-band). A plain marquee **replaces** the selection with the points inside; a **Shift**-marquee **adds** them.
- **Empty click** (no drag) → **clear** the selection (plain) or leave it unchanged (Shift).
- **Double-click a point → select its whole path.**
- **⌘/Ctrl+A → select all** points across every path (and switch to Select if needed).
- **⌘/Ctrl+C → copy** the **fully-selected** path(s) — those whose every point is in the selection (reach a whole path with double-click or ⌘A). A partial selection (some but not all of a path's points) or an empty selection copies nothing, so a fragment is never duplicated. Copy reads the document and is **not** an undoable step.
- **⌘/Ctrl+V → paste** the copied path(s) as independent clones — identical geometry, point types, and open/closed state — offset slightly from their source so the duplicate is visible (repeat pastes cascade rather than stacking). The clones become the selection (switching to Select) so they can be dragged at once, and paste is a **single undoable step** (undo removes exactly the pasted path(s)). Paste is available from either tool; it always lands in Select.
- **⇧V → flip** the selection **left↔right** (reflect over the vertical axis); **⇧H → flip** it **top↔bottom** (over the horizontal axis). The axis passes through the **center of the selection's bounding box**; a multi-path selection mirrors as one group about that shared box, so the flip lands in place (identical bounds, only handedness reversed). Needs **≥2** selected points (a lone point's box center is itself) and is a no-op in Draw — neither creates a history entry. Point types are preserved; each flip is one undoable step. Also available as two buttons in the edit toolbar (shown in Select).
- **⌫ / Delete → remove** every selected point; a path emptied of points is removed.
- **Esc** clears the selection.

## 6. Selection model

- The selection is a **set** of points (`{ path, i }` references), independent of the document.
- A selected point is drawn enlarged with a distinct outline color.
- The selection is **transient**: it is not saved and not part of undo/redo. Across an undo/redo it is re-bound to the restored points by identity — each control point carries a stable id — where they still exist, and otherwise dropped. So a structural edit that reorders or removes paths (a join, a split, a delete) never leaves the selection pointing at the wrong point.
- There is no dedicated "whole-path selected" mode; a path counts as **fully selected** when every one of its points is in the selection. This is the unit **copy** (§5) operates on — inferred from the point selection rather than a separate selection state.

## 7. Editing operations (topology)

- **Insert** — add a point on a curve between two existing points (Draw).
- **Cut** — remove one edge: opens a closed loop into an open path, or splits an open path into two open paths (Draw, ⌥).
- **Join** — merge two open paths end-to-end into one (Draw, during drawing).
- **Close** — connect an open path's ends into a loop (Draw).
- **Retype** — change selected points' types (Select) or the brush (Draw / empty Select).
- **Move** — reposition the selection (Select).
- **Flip** — mirror the selection about its bounding-box center, left↔right (⇧V) or top↔bottom (⇧H) (Select).
- **Delete** — remove points; empty paths disappear. In Select, ⌫/Delete removes the whole selection; in Draw, ⌥-click removes a single point (an interior point or the draw anchor).

## 8. View & navigation (tool-independent)

- **Pan:** scroll, Space-drag, or middle-mouse-drag.
- **Zoom:** ⌘/Ctrl+scroll about the cursor, or the +/−/100% controls. Scale is clamped.
- **Reset view** (click the zoom percentage): 100% and center the content (or the origin if empty).
- A world-space **grid** pans and zooms with the drawing; its spacing steps through a 1-2-5 sequence (…, 1, 2, 5, 10, 20, 50, …) so lines fall on round, consistently-ordered magnitudes that nest as you zoom, staying legible across the full zoom range rather than packing solid or thinning to nothing.

## 9. Persistence & history

- The **document only** (`paths`) is auto-saved to local storage on every committed edit and restored on load. View, selection, active path, brush, and tool are **not** persisted.
- **Multiple tabs.** Local storage is shared per origin, so multiple tabs open to Eddy share one saved drawing, and the last tab to autosave wins that key. A tab **never** swaps its own document to another tab's automatically — that silent change is deliberately avoided. When another tab saves a drawing different from what this tab shows, this tab surfaces a dismissible **"updated in another tab"** banner with a **Reload** action: reload to take the other tab's version, or keep editing and this tab's next save wins the shared key. The × keeps this tab's version (the banner reappears only if another tab saves again). No merging of two independently-edited drawings.
- **Undo/redo** (⌘Z / ⌘⇧Z / ⌘Y, and toolbar buttons) snapshot the document. One history entry per discrete gesture (a point add, a move, a retype, a cut, a delete, etc.). Brush changes and pure selection changes do not create history entries. Each entry also records the draw anchor (which path and end you were extending) so undo/redo return you to drawing the same spline — even across a structural change like a join that reorders paths.
- The **tracing background** (§10) is workspace state, not document: it saves under its own separate storage key, so it is never part of the `paths` envelope, undo/redo, or a cross-tab sync conflict.

## 10. Background image (tracing)

A single **background image** can be placed behind the drawing to trace over. It is **workspace state, not part of the document**: it never enters the `paths` envelope, undo/redo, or SVG export, and it saves under its own storage key (so a large image can't bloat or corrupt the drawing's autosave).

- **Add image** (the Background section) opens a picker for a raster image (**PNG, JPEG, or WebP**). The chosen image drops in **centered in the current view**, scaled to fill most of the pane, and the app enters **edit-background mode** so it can be positioned right away. Adding another image **replaces** the first (at most one background exists).
- The image **draws behind everything** — above the grid, beneath every curve and control point — at an adjustable **opacity** (a slider dims it so the traced spline reads on top). Its position and size are in **world space**, so it pans and zooms with the drawing.
- **Edit-background mode** (the **Edit position** toggle, or automatically just after adding) takes over canvas gestures from the active tool: **drag the image to move it**, **drag a corner handle to scale it** (uniform — the aspect ratio is fixed — about the opposite corner). An accent frame with corner handles marks the image while editing. **Esc**, toggling it off, or **switching tool** leaves the mode; a click outside the image does not. Moving, scaling, and changing opacity are **not undoable** (workspace state, like pan/zoom).
- **Remove image** clears it, and its saved copy.
- Position, size, and opacity **persist across reloads** under the background's own key; the image itself is kept as its data URL and re-decoded on load, so a returning drawing reopens with its tracing image in place. A too-large image may exceed the storage quota and simply not persist — the drawing is unaffected.

## 11. Visual feedback

- **Cursors** are tool-specific: Draw shows a pen (draw), a grab over a point, an insert "+" over a curve, scissors with ⌥ over a curve, a trash icon with ⌥ over a deletable point (an interior point or the draw anchor); Select shows an arrow, a grab over a point. Editing the background shows a move cursor over the image and a resize cursor over a corner handle. Pan shows a grabbing hand.
- **Continuation arrow** at the active draw end (Draw). **Connect/close/switch markers** preview a pending join/close/switch. **Cut preview** highlights the segment a ⌥-click would remove. **Editing the background** draws an accent frame with corner handles around the image.
- **Marquee** draws a dashed rubber-band rectangle. **Selected points** are enlarged/outlined.
- Optional **control polygon** overlay (toggle); it is force-shown for any path that fails to solve.
- A corner **notice** surfaces state, in precedence order: a transient action result (import/copy), a **background-positioning hint** while editing the tracing image, an "updated in another tab" banner (with a Reload action), an unsolvable-path warning, or a "press Esc to finish" onboarding tip while drawing. An empty document shows a "click to add your first point" prompt.

## 12. Keyboard reference

| Key(s)              | Action                                             |
|---------------------|----------------------------------------------------|
| D / A               | Draw tool / Select tool                             |
| 1 / 2 / 3           | Corner / Smooth / Flowing (brush in Draw, retype in Select) |
| ⌘/Ctrl + A          | Select all points (switches to Select)             |
| ⌘/Ctrl + C          | Copy the fully-selected path(s) (Select)           |
| ⌘/Ctrl + V          | Paste the copied path(s) as clones (lands in Select) |
| ⇧V / ⇧H             | Flip the selection left↔right / top↔bottom (Select) |
| ⌫ / Delete          | Delete the selection (Select)                      |
| ⌥ + click a point   | Draw: delete an interior point or the draw anchor  |
| Esc                 | Edit background: leave positioning · Draw: finish the stroke · Select: clear selection |
| ⌘/Ctrl + Z          | Undo                                               |
| ⌘/Ctrl + ⇧Z / Y     | Redo                                               |
| Space (hold) + drag | Pan                                                |
| ⌥ (hold)            | Draw: cut over a curve; delete over an interior point or the draw anchor; flip close⇄switch (opposite end) and join⇄draw-from (another spline's end) |

## 13. Export & import

**Export** downloads a single **SVG** (`drawing.eddy.svg`) that serves two purposes at once, and is a no-op on an empty document:

- **A picture.** The *solved* geometry of all paths as one `<path>`, sized to a tight bounding box of the content (independent of the current pan/zoom). Any viewer or browser previews it.
- **A save file.** The *source* document — the versioned `{ version, paths }` envelope at full precision (no rounding), byte-for-byte the auto-saved payload — is embedded in the SVG's `<metadata>` element, which renderers ignore. This makes the file losslessly re-openable; it self-identifies with a `format` tag. The double extension marks it as an importable Eddy project.

The embedded source is the same envelope produced by the codec that writes the localStorage auto-save, so the two can never drift. Caveat: an SVG optimizer that strips `<metadata>` (e.g. SVGO's defaults) removes the source while leaving a valid picture — keep the original to re-open.

**Open** and **Import** (the Document section's two buttons) reopen a drawing from a file picker:

- **Accepts** an exported Eddy SVG, reading the envelope from its `<metadata id="eddy-document">`. The picker advertises SVG only — the sole format Export writes — but the importer feeds whatever it extracts to the *same* decoder and migration ladder the auto-restore uses, so a bare JSON envelope (hand-authored, or a future JSON export) decodes too, and a file loads identically to a localStorage save, including migrating an older schema version forward.
- **Open** replaces the current document with the file's paths; **Import** **merges** them (appends the file's paths to the current ones). Both land in **Select** with a clean selection, and each is a single undoable commit — one **⌘/Ctrl+Z** backs the whole thing out. (On an empty document the two are equivalent.)
- **On failure** a transient banner names the reason: a stray SVG with no embedded source ("no Eddy drawing data"), a non-Eddy file ("this isn't an Eddy drawing"), a file from a newer build ("made in a newer version"), or an unreadable/unmigratable payload. Nothing in the document changes.

## 14. Edge cases

- A path that cannot be solved (e.g. coincident points) renders its control polygon and raises a warning notice instead of crashing.
- A closed loop needs at least 3 points; cutting the "wrap" edge just opens it in place.
- An empty document shows the first-point prompt and disables selection-dependent controls.
- Held modifiers (Space/⌥) are released if the window loses focus, so they can't get stuck.
