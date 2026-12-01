# Eddy

Eddy is a web editor for drawing **Spiro splines** in the browser, built on a [port of Spiro](https://github.com/be5invis/spiro-js) originally created by [Raph Levien](https://levien.com/).

## Quick start

```bash
npm install
npm run dev
```

Then open the URL Vite prints (default http://localhost:5173). The app opens to a blank canvas with the **Draw** tool active; click to start drawing.

## Using the editor

Two tools, switched with the bottom-center toolbar or the keyboard:

- **Draw** (`D`): create and extend paths.
- **Select** (`A`): choose, move, retype, and delete existing points.

**Draw**

- **Click** empty canvas to add a point; the path extends from the highlighted endpoint (an arrow shows where the next point will go).
- **1 / 2 / 3** set the type for *new* points (the brush).
- **Drag** any point to nudge it; you stay anchored where you were drawing.
- **Click an endpoint** to draw from it. Click the **opposite end** of the active path to close the loop, or **another path's endpoint** to join the two. Hold **⌥** to draw from that endpoint instead of closing/joining.
- **Click the curve** to insert a point; **⌥-click** it to cut (open a loop or split a path).
- **⌥-click a point** to delete it and heal the curve. This works on an interior point or the endpoint you're currently drawing from; every other endpoint keeps its connect / draw-from behavior.
- **Esc** finishes the current stroke.

**Select**

- **Click** a point to select it; **Shift-click** or **drag a box** to select several (Shift adds to the selection).
- **Double-click** a point to select its whole path; **⌘/Ctrl+A** selects all.
- **Drag** to move the selection; **1 / 2 / 3** retype it; **⌫ / Delete** removes it.
- **⌘/Ctrl+C** copies the fully-selected path(s) — those whose every point is selected (reach a whole path with double-click or **⌘/Ctrl+A**) — and **⌘/Ctrl+V** pastes them as independent copies, offset a little so they're easy to grab and drag.
- **⇧V** flips the selection left↔right, **⇧H** top↔bottom — mirrored about the selection's center (needs at least two points selected). The edit toolbar has buttons for both.

**Anywhere**

- **Scroll** to pan, **⌘/Ctrl+scroll** (or pinch) to zoom; **Space-drag** or middle-drag also pans. The toolbar's **100%** button resets the view.
- **⌘/Ctrl+Z** / **⌘/Ctrl+Shift+Z** undo and redo.

**Background (tracing)**

Drop a reference image behind the drawing and trace over it, from the **Background** section:

- **Add image** places an image (**PNG, JPEG, or WebP**) behind everything (above the grid, beneath your splines), centered in the view. Adding another replaces it.
- **Opacity** dims the reference so your spline reads clearly on top.
- **Edit position** (on automatically right after adding) lets you **drag the image to move it** and **drag a corner to resize it**; **Esc** or toggling it off returns to drawing. **Remove** clears it.
- The image is a tracing aid, not part of the drawing: it isn't in undo/redo or the exported SVG, but its position, size, and opacity are remembered across reloads (saved separately from the drawing).

**Saving, exporting & importing**

Your drawing auto-saves to the browser as you work. To keep a copy or share one, use the **Document** section:

- **Export SVG** downloads `drawing.eddy.svg`, a normal SVG that previews the curve anywhere and also carries the full-precision source in its `<metadata>` so it re-opens losslessly.
- **Open** and **Import** both read an exported Eddy SVG. **Open** replaces the current drawing with the file's; **Import** adds the file's paths to it. Each is a single step, so **⌘/Ctrl+Z** undoes it. A file with no Eddy source (e.g. an SVG whose metadata an optimizer stripped) is reported rather than loaded.

The full interaction model is documented in [docs/SPEC.md](docs/SPEC.md).

### Point types

Each control point carries a continuity class, chosen with **1 / 2 / 3**:

| Key | Label   | Continuity                                              |
| --- | ------- | ------------------------------------------------------- |
| 1   | Corner  | G0: a sharp corner; the path may break direction here   |
| 2   | Smooth  | G2: curvature-continuous, matched locally               |
| 3   | Flowing | G4: higher-order continuity; the curve flows through    |

A path is **open** by default; close it into a loop by clicking its opposite endpoint while drawing. The **Connect by default** option controls whether a plain click on a free endpoint connects (closes your own path / joins another) or just moves the pen there; ⌥ always does the opposite.

## Development

Formatting and linting are handled by [Biome](https://biomejs.dev):

```bash
npm run format   # format all files in place
npm run lint     # report lint problems
npm run check    # format + lint + organize imports, applying safe fixes
npm run ci       # verify formatting and lint without writing (used in CI)
```

For format-on-save, install the Biome editor extension (e.g. the [VS Code extension](https://biomejs.dev/reference/vscode/)) and set Biome as the default formatter; it reads `biome.json` automatically.

## How it works

The document is a list of paths, each a plain array of points `{ x, y, type }`. On every edit, spiro solves each path independently (`spiroToBezierOnContext`) into bezier "strands" that are stroked to a `<canvas>`. Exported **SVG** files preview as the solved geometry anywhere, but also embed the full-precision source document in their `<metadata>`, so they re-open losslessly. The document is auto-saved to local storage using that same versioned envelope.

## Deploy

Eddy runs on [Cloudflare Workers](https://developers.cloudflare.com/workers/static-assets/) as static assets, with no server-side code, live at **[eddy.kurtbruns.workers.dev](https://eddy.kurtbruns.workers.dev)**. The Vite build output (`./dist`) is served directly; see [`wrangler.jsonc`](wrangler.jsonc).

```bash
npm run deploy   # vite build && wrangler deploy
```

The first deploy prompts a Cloudflare login and publishes to the free `*.workers.dev` subdomain. To preview the built site through the exact Cloudflare asset-serving path locally, run `npm run cf:dev`.

## License

This project is licensed under the **MIT License** (see [LICENSE](LICENSE)). It builds on [spiro](https://github.com/be5invis/spiro-js), which is dual-licensed MIT / Apache-2.0; the underlying Spiro algorithm is the work of Raph Levien.
