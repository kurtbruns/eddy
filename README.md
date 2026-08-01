# Spline Experiment

An interactive web editor for drawing **Spiro splines** — Raph Levien's
curvature-continuous curves — in the browser. Built on
[libspiro-js](https://github.com/be5invis/libspiro-js), the JavaScript port of
[libspiro](https://github.com/fontforge/libspiro).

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

At the ends of an **open** path, libspiro treats the endpoints as one-sided
automatically. Toggle **Closed loop** to join the first and last points.

## How it works

The app keeps a plain array of points `{ x, y, type }`. On every edit it hands a
copy to `spiroToBezier(points, isClosed)`, which returns a list of bezier
"strands". Those are stroked to a `<canvas>` and can be exported as an SVG path.

## License

This project is licensed under the **GNU GPL v3 or later** (see [LICENSE](LICENSE)),
because it links libspiro-js, which is GPL. Any distributed build is a combined
GPL work — keep the source open when you share it.
