# Change proposal: plain-language point-type labels + surfacing the keyboard shortcuts

**Status:** proposed (not yet implemented)
**Scope:** UI-label and docs change only. No changes to the curve model, solver,
or the internal `data-type` values.

## Summary

1. Relabel the point-type buttons with plain-language names:
   - **Corner** → *Corner* (unchanged)
   - **G2** → **Smooth transition**
   - **G4** → **Flowing**
2. The keyboard shortcuts already exist (`1` / `2` / `3`). We should **surface**
   them in the UI now that the buttons have longer, friendlier names.

The `data-type` attribute values (`corner`, `g2`, `g4`) **must stay the same** —
they are the knot types passed to libspiro-js and are also used to derive CSS
colour variables (`--corner`, `--g2`, `--g4`) and the `POINT_TYPES` array. This
change is purely about the *display* text.

---

## Part 1 — Rename the buttons

### Rationale

`G2` / `G4` are precise but opaque. "Smooth transition" and "Flowing" describe
what each knot *does*:

| Code | New label          | What it means                                                        |
| ---- | ------------------ | -------------------------------------------------------------------- |
| `corner` | Corner         | G0 — a sharp corner; tangents may differ.                            |
| `g2` | Smooth transition  | Curvature-continuous but *local*; good where a curve meets a straighter section or a corner. |
| `g4` | Flowing            | Higher-order-continuous; the curve flows through as if no knot were there. Best mid-stroke. |

### Where

`index.html`, the `#type-buttons` block (currently ~lines 17–21):

```html
<!-- BEFORE -->
<div class="btn-row" id="type-buttons">
  <button data-type="corner" title="G0 — sharp corner">Corner</button>
  <button data-type="g2" title="G2 — smooth, curvature continuous">G2</button>
  <button data-type="g4" title="G4 — very smooth">G4</button>
</div>
```

```html
<!-- AFTER -->
<div class="btn-col" id="type-buttons">
  <button data-type="corner" title="G0 — sharp corner (press 1)">
    Corner <kbd>1</kbd>
  </button>
  <button data-type="g2" title="G2 — curvature-continuous, local (press 2)">
    Smooth transition <kbd>2</kbd>
  </button>
  <button data-type="g4" title="G4 — higher-order continuity, flowing (press 3)">
    Flowing <kbd>3</kbd>
  </button>
</div>
```

### Layout note (important)

The buttons are currently in a **horizontal** `.btn-row` (three equal-width
buttons via `flex: 1`). "Smooth transition" will not fit in a ~1/3-width button.

**Recommended:** switch this group to the existing **`.btn-col`** class (vertical
stack, full sidebar width), which already exists in `style.css` and is used by
the Document actions. Each button then comfortably fits the name plus a right-
aligned key hint.

If a vertical stack is undesirable, the alternative is to keep `.btn-row` but
allow the label to wrap / shrink — this looks cramped and is not recommended.

### Optional polish: `<kbd>` styling

If we add the `<kbd>1</kbd>` hints above, add a small style so they read as keys
and sit to the right of the label. Suggested addition to `src/style.css`:

```css
#type-buttons.btn-col button {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
#type-buttons kbd {
  font: inherit;
  font-size: 11px;
  color: var(--muted);
  background: var(--panel-2);
  border: 1px solid var(--line);
  border-radius: 4px;
  padding: 0 5px;
}
```

(If we'd rather not show inline key hints, drop the `<kbd>` elements and just
keep the `(press N)` text in the `title` tooltip.)

### Optional: friendly name in the status readout

`src/main.js` `updateStatus()` (~line 293) prints the raw code:

```js
? `point ${state.selected + 1}/${n} · ${sel.type}`
```

For consistency, map the code to the friendly label. Add a small lookup near
`POINT_TYPES` (line 14):

```js
const TYPE_LABEL = { corner: "Corner", g2: "Smooth transition", g4: "Flowing" };
```

and use `TYPE_LABEL[sel.type]` in the status string. This is optional — the
status bar is compact, so the short code may actually be preferable there.

---

## Part 2 — Keyboard shortcuts

### These already exist

`1` / `2` / `3` are already bound to the three knot types. In `src/main.js`:

```js
// line 14
const POINT_TYPES = ["corner", "g2", "g4"];

// inside the keydown handler, ~lines 460–461
} else if (e.key >= "1" && e.key <= "3") {
  setType(POINT_TYPES[+e.key - 1]);
}
```

So:

| Key | Sets active type to |
| --- | ------------------- |
| `1` | Corner              |
| `2` | Smooth transition (`g2`) |
| `3` | Flowing (`g4`)      |

Behaviour of `setType()` (~line 480): it sets `state.activeType` (used for the
*next* points you draw) and, if a point is selected, retypes that point too.
The handler correctly bails when a modifier key is held (`if (mod) return;` at
~line 450), so these don't clash with Cmd/Ctrl shortcuts.

**No new binding is needed.** The only gap is discoverability — the keys aren't
mentioned anywhere in the UI. Part 1's tooltips / `<kbd>` hints close that gap.

### Also surface them in the "How to use" list

`index.html` help list (~lines 43–53). Add a line:

```html
<li>Press <b>1 / 2 / 3</b> to set Corner / Smooth transition / Flowing</li>
```

---

## Don't break

- Keep `data-type` values `corner` / `g2` / `g4` exactly as-is (model + CSS vars).
- Keep `POINT_TYPES` order `["corner", "g2", "g4"]` — the `1/2/3` keys index into it.
- The `#type-buttons` container id must stay `type-buttons` (click handler +
  `updateStatus()` query select on it).

## Files touched

- `index.html` — button labels, tooltips, help list. Swap `btn-row` → `btn-col`
  on `#type-buttons`.
- `src/style.css` — optional `<kbd>` styling / flex layout for the stacked buttons.
- `src/main.js` — optional `TYPE_LABEL` map for the status readout. No logic change.
