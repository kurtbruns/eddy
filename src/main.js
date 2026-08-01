import { spiroToBezier } from "libspiro-js";
import "./style.css";

/* ------------------------------------------------------------------ *
 * Spline Experiment — an interactive Spiro-curve editor.
 *
 * The model is just an array of control points { x, y, type }, where
 * `type` is one of libspiro's knot types: "corner" (G0), "g2", "g4".
 * On every change we hand a clone of that array to libspiro-js, which
 * solves the Spiro curve and returns a list of bezier "strands" that
 * we stroke onto the canvas.
 * ------------------------------------------------------------------ */

const POINT_TYPES = ["corner", "g2", "g4"];
const TYPE_COLOR = {
  corner: getVar("--corner"),
  g2: getVar("--g2"),
  g4: getVar("--g4"),
};
const HIT_RADIUS = 9; // px, for selecting/dragging a point

const canvas = document.getElementById("canvas");
const ctx = canvas.getContext("2d");

const state = {
  points: [],
  selected: -1,
  closed: false,
  showPolygon: true,
  dragging: -1,
  dragMoved: false,
};

/* ------------------------------ Setup ----------------------------- */

function getVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

let dpr = 1;
function resize() {
  dpr = window.devicePixelRatio || 1;
  const { clientWidth: w, clientHeight: h } = canvas;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  render();
}
// Track the canvas's real size. This also handles the first layout, which in
// Vite dev happens *after* this module runs (CSS is injected via JS), so we
// can't trust the canvas to have a size at import time.
let didInitialDemo = false;
new ResizeObserver(() => {
  const changed = canvas.width !== Math.round(canvas.clientWidth * dpr);
  resize();
  // Place the demo once we actually have a sized canvas to place it on.
  if (changed && !didInitialDemo && canvas.clientWidth > 0) {
    didInitialDemo = true;
    loadDemo();
  }
}).observe(canvas);

/* --------------------------- Geometry ----------------------------- */

function eventPos(e) {
  const r = canvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

function hitTest(pos) {
  // topmost (last drawn) first
  for (let i = state.points.length - 1; i >= 0; i--) {
    const p = state.points[i];
    if (Math.hypot(p.x - pos.x, p.y - pos.y) <= HIT_RADIUS) return i;
  }
  return -1;
}

// Ask libspiro-js to solve the current path into bezier strands.
// Returns [] when there is nothing solvable yet (need >= 2 points).
function solve() {
  if (state.points.length < 2) return [];
  const spiros = state.points.map((p) => ({ x: p.x, y: p.y, type: p.type }));
  try {
    return spiroToBezier(spiros, state.closed) || [];
  } catch (err) {
    console.warn("spiro solve failed:", err);
    return [];
  }
}

/* --------------------------- Rendering ---------------------------- */

function render() {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  ctx.clearRect(0, 0, w, h);
  drawGrid(w, h);

  const strands = solve();
  if (state.showPolygon) drawPolygon();
  drawCurve(strands);
  drawPoints();
  updateStatus();
}

function drawGrid(w, h) {
  const step = 32;
  ctx.strokeStyle = getVar("--grid");
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 0; x <= w; x += step) {
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, h);
  }
  for (let y = 0; y <= h; y += step) {
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(w, y + 0.5);
  }
  ctx.stroke();
}

function drawPolygon() {
  if (state.points.length < 2) return;
  ctx.strokeStyle = getVar("--line");
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  state.points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  if (state.closed) ctx.closePath();
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawCurve(strands) {
  if (!strands.length) return;
  ctx.strokeStyle = getVar("--curve");
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (const s of strands) {
    ctx.moveTo(s.start.x, s.start.y);
    if (s.order === 3) {
      ctx.bezierCurveTo(s.c1.x, s.c1.y, s.c2.x, s.c2.y, s.end.x, s.end.y);
    } else {
      ctx.lineTo(s.end.x, s.end.y);
    }
  }
  ctx.stroke();
}

function drawPoints() {
  state.points.forEach((p, i) => {
    const selected = i === state.selected;
    ctx.beginPath();
    ctx.arc(p.x, p.y, selected ? 6 : 4.5, 0, Math.PI * 2);
    ctx.fillStyle = TYPE_COLOR[p.type] || getVar("--point");
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = selected ? getVar("--point-sel") : "rgba(0,0,0,0.35)";
    ctx.stroke();
  });
}

/* ----------------------------- UI --------------------------------- */

function updateStatus() {
  const n = state.points.length;
  const sel = state.selected >= 0 ? state.points[state.selected] : null;
  const status = document.getElementById("status");
  status.textContent = sel
    ? `point ${state.selected + 1}/${n} · ${sel.type}`
    : `${n} point${n === 1 ? "" : "s"}`;

  document.querySelectorAll("#type-buttons button").forEach((b) => {
    b.classList.toggle("active", sel && b.dataset.type === sel.type);
    b.disabled = !sel;
  });
}

/* -------------------------- Interaction --------------------------- */

canvas.addEventListener("pointerdown", (e) => {
  const pos = eventPos(e);
  const hit = hitTest(pos);
  if (hit >= 0) {
    state.selected = hit;
    state.dragging = hit;
    state.dragMoved = false;
  } else {
    // add a new point of the currently selected type (default corner)
    const type = state.selected >= 0 ? state.points[state.selected].type : "g4";
    state.points.push({ x: pos.x, y: pos.y, type });
    state.selected = state.points.length - 1;
    state.dragging = state.selected;
    state.dragMoved = true;
  }
  canvas.setPointerCapture(e.pointerId);
  render();
});

canvas.addEventListener("pointermove", (e) => {
  if (state.dragging < 0) return;
  const pos = eventPos(e);
  const p = state.points[state.dragging];
  p.x = pos.x;
  p.y = pos.y;
  state.dragMoved = true;
  render();
});

canvas.addEventListener("pointerup", (e) => {
  state.dragging = -1;
  canvas.releasePointerCapture(e.pointerId);
});

window.addEventListener("keydown", (e) => {
  if (e.key === "Backspace" || e.key === "Delete") {
    e.preventDefault();
    deleteSelected();
  } else if (e.key >= "1" && e.key <= "3" && state.selected >= 0) {
    setType(POINT_TYPES[+e.key - 1]);
  }
});

/* --------------------------- Commands ----------------------------- */

function setType(type) {
  if (state.selected < 0) return;
  state.points[state.selected].type = type;
  render();
}

function deleteSelected() {
  if (state.selected < 0) return;
  state.points.splice(state.selected, 1);
  state.selected = Math.min(state.selected, state.points.length - 1);
  render();
}

function loadDemo() {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const cx = w / 2;
  const cy = h / 2;
  const r = Math.min(w, h) * 0.28;
  // a rounded 5-point star-ish loop to show off the smoothing
  state.points = [];
  const n = 6;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 - Math.PI / 2;
    const rad = i % 2 === 0 ? r : r * 0.55;
    state.points.push({
      x: cx + Math.cos(a) * rad,
      y: cy + Math.sin(a) * rad,
      type: "g2",
    });
  }
  state.closed = true;
  document.getElementById("closed-toggle").checked = true;
  state.selected = -1;
  render();
}

/* Build an SVG path "d" string from the solved strands. */
function toSvgPath(strands) {
  if (!strands.length) return "";
  let d = `M ${fmt(strands[0].start.x)} ${fmt(strands[0].start.y)}`;
  for (const s of strands) {
    if (s.order === 3) {
      d += ` C ${fmt(s.c1.x)} ${fmt(s.c1.y)}, ${fmt(s.c2.x)} ${fmt(s.c2.y)}, ${fmt(s.end.x)} ${fmt(s.end.y)}`;
    } else {
      d += ` L ${fmt(s.end.x)} ${fmt(s.end.y)}`;
    }
  }
  if (state.closed) d += " Z";
  return d;
}
const fmt = (n) => Math.round(n * 100) / 100;

function exportSvg() {
  const strands = solve();
  const d = toSvgPath(strands);
  if (!d) return;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <path d="${d}" fill="none" stroke="black" stroke-width="2"/>
</svg>
`;
  const blob = new Blob([svg], { type: "image/svg+xml" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "spline.svg";
  a.click();
  URL.revokeObjectURL(url);
}

/* --------------------------- Wire up UI --------------------------- */

document.getElementById("type-buttons").addEventListener("click", (e) => {
  const t = e.target.closest("button");
  if (t) setType(t.dataset.type);
});
document.getElementById("closed-toggle").addEventListener("change", (e) => {
  state.closed = e.target.checked;
  render();
});
document.getElementById("polygon-toggle").addEventListener("change", (e) => {
  state.showPolygon = e.target.checked;
  render();
});
document.getElementById("delete-btn").addEventListener("click", deleteSelected);
document.getElementById("clear-btn").addEventListener("click", () => {
  state.points = [];
  state.selected = -1;
  render();
});
document.getElementById("demo-btn").addEventListener("click", loadDemo);
document.getElementById("export-btn").addEventListener("click", exportSvg);

// Initial sizing + demo are driven by the ResizeObserver above, which fires
// once the canvas has a real layout size.
