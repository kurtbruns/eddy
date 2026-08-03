# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Eddy is an interactive browser editor for **Spiro splines** (Raph Levien's
curvature-continuous curves), built with vanilla JS + Vite on top of the
[`spiro`](https://github.com/be5invis/spiro-js) library. No framework, no
component tree — it's a single canvas app driven by DOM event handlers.

## Commands

```bash
npm install        # install deps
npm run dev        # Vite dev server (default http://localhost:5173)
npm run dev:demo   # dev server that preloads the demo curve (VITE_START_DEMO)
npm run build      # production build to dist/
npm run preview    # serve the built dist/ locally
```

There is **no test suite and no linter configured yet**. Append `?demo` to any
URL to load the demo curve without the demo dev server.

## Architecture

The entire editor lives in **`src/main.js`** (~1.6k lines, top-to-bottom, no
modules) with styling in `src/style.css` and static chrome in `index.html`.
Read `main.js` in sections — it's organized by banner comments
(`/* --- Selection --- */`, `/* --- Solve --- */`, `/* --- Rendering --- */`,
etc.). The pieces that only make sense together:

- **Document → geometry pipeline.** The document is `state.paths`, an ordered
  list of `{ points: [{x, y, type}], closed }`. On every committed edit each
  path is solved *independently* by `solvePath()` (via `spiro`'s
  `spiroToBezierOnContext`) into bezier "strands", which `render()` strokes to a
  single `<canvas>`. Paths that fail to solve fall back to drawing their control
  polygon plus a warning notice — solving must never crash the app.

- **World vs. screen space.** All geometry is stored in **world** coordinates; a
  `view = {x, y, scale}` transform maps to screen pixels. `screenToWorld` /
  `worldToScreen` are the boundary — hit-testing, cursors, and the grid all go
  through them. Never store screen coordinates in the document.

- **Explicit tool modes.** Exactly one tool is active (`state.tool`): **Draw**
  creates/extends paths, **Select** edits existing points. The active tool
  decides what every canvas gesture means — this is deliberate (see SPEC §3).
  The **draw anchor** (which endpoint you extend from) is persistent state
  *distinct from* the selection; a drag never moves it.

- **Selection is transient.** `state.selection` is a set of `{path, i}`
  references. It is **not** saved and **not** part of undo/redo; after an
  undo/redo it's re-bound to surviving points by position.

- **History = document snapshots.** `commit()` pushes a JSON snapshot of the
  paths onto an undo stack; each entry also records the draw anchor so undo/redo
  returns you to drawing the same spline. Brush changes and pure selection
  changes do **not** create history entries — one entry per discrete gesture.

- **Persistence.** Only the document (`state.paths`) is auto-saved to
  `localStorage` under key `eddy:drawing` (`persist` / `loadSaved`). View,
  selection, tool, brush, and active path are all transient. All storage access
  is guarded so private mode / quota errors can't break editing. A returning
  user with a saved drawing opens in **Select**, not Draw.

## Point types

Three continuity classes, keys **1 / 2 / 3**, stored as `state.paths[].points[].type`:
`"corner"` (G0), `"g2"` (Smooth), `"g4"` (Flowing). Note the stored strings
differ from the UI labels — see `POINT_TYPES` / `TYPE_LABEL` at the top of
`main.js`.

## Authoritative spec — keep it in sync

**`docs/SPEC.md`** is the behavioral contract: every gesture, mode transition,
edge case, and the full keyboard reference. It describes *behavior*, not
implementation, and is the source of truth for how the editor should act.

**Any change to interaction behavior must update SPEC.md in the same change** —
adding a gesture, changing a mode transition, altering a keyboard shortcut, etc.
Code and spec drifting apart is a bug. Update `README.md` too when the change is
visible to users (it's the user-facing subset of the spec).

## Direction

The project is heading toward a **v1.0 public release on Cloudflare** (see the
"v1.0 — Publish to Cloudflare (Eddy)" GitHub milestone): CI-built versioned
deploys, cache-correct static assets, a versioned localStorage schema, demo
scaffolding removed, and Biome for lint/format. Check the milestone for current
work.

## Conventions

- Two-space indentation, double-quoted strings, semicolons (matches existing
  code; Biome will formalize this).
- Keep the single-file structure and banner-comment organization of `main.js`
  unless a change genuinely warrants splitting it.
- The Vite config bridges Claude Code's preview `autoPort` (`.claude/launch.json`)
  into Vite via the `PORT` env var — don't add a hardcoded `--port` flag.
