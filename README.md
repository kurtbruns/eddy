# Eddy

Eddy is an interactive web editor for drawing **Spiro splines** — Raph Levien's
curvature-continuous curves — in the browser. Built on
[spiro](https://github.com/be5invis/spiro-js), a JavaScript/TypeScript port of
Raph Levien's Spiro.

## Quick start

```bash
npm install
npm run dev
```

Then open the URL Vite prints (default http://localhost:5173). The app opens to
a blank canvas with the **Draw** tool active — click to start drawing.

## Using the editor

Two tools, switched with the bottom-center toolbar or the keyboard:

- **Draw** (`D`) — create and extend paths.
- **Select** (`A`) — choose, move, retype, and delete existing points.

**Draw**

- **Click** empty canvas to add a point; the path extends from the highlighted
  endpoint (an arrow shows where the next point will go).
- **1 / 2 / 3** set the type for *new* points (the brush).
- **Drag** any point to nudge it — you stay anchored where you were drawing.
- **Click an endpoint** to draw from it. Click the **opposite end** of the
  active path to close the loop, or **another path's endpoint** to join the two.
  Hold **⌥** to draw from that endpoint instead of closing/joining.
- **Click the curve** to insert a point; **⌥-click** it to cut (open a loop or
  split a path).
- **⌥-click a point** to delete it (the curve heals) — an interior point, or
  the endpoint you're currently drawing from. Every other endpoint keeps its
  connect / draw-from behavior.
- **Esc** finishes the current stroke.

**Select**

- **Click** a point to select it; **Shift-click** or **drag a box** to select
  several (Shift adds to the selection).
- **Double-click** a point to select its whole path; **⌘/Ctrl+A** selects all.
- **Drag** to move the selection; **1 / 2 / 3** retype it; **⌫ / Delete** removes it.

**Anywhere**

- **Scroll** to pan, **⌘/Ctrl+scroll** (or pinch) to zoom; **Space-drag** or
  middle-drag also pans. The toolbar's **100%** button resets the view.
- **⌘/Ctrl+Z** / **⌘/Ctrl+Shift+Z** undo and redo.

The full interaction model is documented in [docs/SPEC.md](docs/SPEC.md).

### Point types

Each control point carries a continuity class, chosen with **1 / 2 / 3**:

| Key | Label   | Continuity                                              |
| --- | ------- | ------------------------------------------------------- |
| 1   | Corner  | G0 — a sharp corner; the path may break direction here  |
| 2   | Smooth  | G2 — curvature-continuous, matched locally              |
| 3   | Flowing | G4 — higher-order continuity; the curve flows through   |

A path is **open** by default; close it into a loop by clicking its opposite
endpoint while drawing. The **Connect by default** option controls whether a
plain click on a free endpoint connects (closes your own path / joins another)
or just moves the pen there — ⌥ always does the opposite.

## Development

Formatting and linting are handled by [Biome](https://biomejs.dev):

```bash
npm run format   # format all files in place
npm run lint     # report lint problems
npm run check    # format + lint + organize imports, applying safe fixes
npm run ci       # verify formatting and lint without writing (used in CI)
```

For format-on-save, install the Biome editor extension (e.g. the
[VS Code extension](https://biomejs.dev/reference/vscode/)) and set Biome as the
default formatter — it reads `biome.json` automatically.

## How it works

The document is a list of paths, each a plain array of points `{ x, y, type }`.
On every edit, each path is solved independently by spiro
(`spiroToBezierOnContext`) into bezier "strands", which are stroked to a
`<canvas>` and exported as an **SVG** — one that any viewer previews as the
solved geometry, while carrying the full-precision source document in its
`<metadata>` so the file can be re-opened losslessly later. The document (only)
is auto-saved to local storage and restored on load, sharing the same versioned
envelope that rides inside the exported SVG. Local storage is shared across
same-origin tabs, so a tab picks up another tab's save automatically — both live
while it's open and when you switch back to it — as long as it has no unsaved
edits of its own. Whichever tab you look at reflects your latest work without a
manual reload. A tab you're actively editing is never clobbered; it shows an
"updated in another tab" banner with a Reload action instead.

## Deploy

Eddy runs on [Cloudflare Workers](https://developers.cloudflare.com/workers/static-assets/)
as static assets — no server-side code — live at
**[eddy.kurtbruns.workers.dev](https://eddy.kurtbruns.workers.dev)**. The Vite
build output (`./dist`) is served directly; see [`wrangler.jsonc`](wrangler.jsonc).

```bash
npm run deploy   # vite build && wrangler deploy
```

The first deploy prompts a Cloudflare login and publishes to the free
`*.workers.dev` subdomain. To preview the built site through the exact
Cloudflare asset-serving path locally, run `npm run cf:dev`.

## License

This project is licensed under the **MIT License** (see [LICENSE](LICENSE)). It
builds on [spiro](https://github.com/be5invis/spiro-js), which is dual-licensed
MIT / Apache-2.0; the underlying Spiro algorithm is the work of Raph Levien.
