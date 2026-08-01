# Spline Experiment

An interactive web editor for drawing **Spiro splines** — Raph Levien's
curvature-continuous curves — in the browser. Built on
[spiro](https://github.com/be5invis/spiro-js), a JavaScript/TypeScript port of
Raph Levien's Spiro.

## Quick start

```bash
npm install
npm run dev
```

Then open the URL Vite prints (default http://localhost:5173). The app opens
to a blank canvas — click to start drawing.

To open with the demo curve preloaded, either append `?demo` to the URL, or run
the demo dev server (http://localhost:5174):

```bash
npm run dev:demo
```

## Using the editor

- **Click** empty canvas to add a control point.
- **Drag** a point to move it — the curve re-solves live.
- **Click** a point to select it, then choose its knot type.
- **Backspace / Delete** removes the selected point.
- Keys **1 / 2 / 3** set the selected point to Corner / G2 / G4.
- **Scroll** to pan, **⌘/Ctrl+scroll** (or pinch) to zoom; **Space-drag** or
  middle-drag also pans. The toolbar's **100%** button resets the view.
- **⌘/Ctrl+Z** / **⌘/Ctrl+Shift+Z** undo and redo.

### Knot types

Spiro assigns a continuity class to each control point:

| Type   | Meaning                                        |
| ------ | ---------------------------------------------- |
| Corner | G0 — a sharp corner, no smoothing              |
| G2     | Smooth, curvature-continuous                   |
| G4     | Even smoother (higher-order continuity)        |

At the ends of an **open** path, spiro treats the endpoints as one-sided
automatically. Toggle **Closed loop** to join the first and last points.

## How it works

The app keeps a plain array of points `{ x, y, type }`. On every edit it hands a
copy to `spiroToBezier(points, isClosed)`, which returns a list of bezier
"strands". Those are stroked to a `<canvas>` and can be exported as an SVG path.

## License

This project is licensed under the **MIT License** (see [LICENSE](LICENSE)). It
builds on [spiro](https://github.com/be5invis/spiro-js), which is dual-licensed
MIT / Apache-2.0; the underlying Spiro algorithm is the work of Raph Levien.
