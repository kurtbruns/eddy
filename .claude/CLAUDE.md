# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Eddy is an interactive browser editor for **Spiro splines** (Raph Levien's curvature-continuous curves), built with **TypeScript** + Vite on top of the [`spiro`](https://github.com/be5invis/spiro-js) library. No framework, no component tree — a single `<canvas>` app driven by DOM event handlers. It ships as a static site on Cloudflare Workers Static Assets.

## Commands

```bash
npm install        # install deps
npm run dev        # Vite dev server (default http://localhost:5173)
npm run build      # production build to dist/
npm run preview    # serve the built dist/ locally

npm run typecheck  # tsc --noEmit (strict) — no test suite yet
npm run check      # Biome: lint + format, writing fixes
npm run ci         # Biome: lint + format check, no writes (what CI runs)
npm run lint       # Biome lint only
npm run format     # Biome format only, writing fixes
```

Push and PR run `npm run ci` + `npm run typecheck` + `npm run build` as the quality gate (`.github/workflows/deploy.yml`); a push to `main` then deploys to Cloudflare via `wrangler-action`. `npm run deploy` builds and publishes by hand. There is a linter and type-checker but **no test suite**.

Changes land on a **linear history** (`main`'s ruleset forbids merge commits), so the choice is **squash vs rebase**. Default to **squash**: the usual short-lived `claude/*` branch is one logical change whose intermediate commits (WIP, lint fixups) are noise, and a single squashed commit captures it. Prefer **rebase** when the branch is a curated series of self-contained commits each worth standing alone on `main` — independent refactors, or a sequence you'd want to bisect or revert one at a time. Either way the ruleset needs the branch current with base and `check` green, so skip the manual update-and-wait dance: queue with `gh pr merge --squash --auto` (or `--rebase --auto`) and GitHub lands it once both hold, without weakening any gate. Merged head branches delete themselves.

## Architecture

The editor is **TypeScript under `strict`** (`tsconfig.json`), split into focused ES modules under `src/`. Load order flows one way from leaves (`types`, `dom`, `storage`) to the entry (`main`). One import cycle remains — `history`↔`persistence`, via `commit`/`persist` — and it's safe because every cross-module reference happens *inside a function body* at call time, never at module eval.

| Module | Owns |
|---|---|
| `types.ts` | All domain/geometry types (runtime-erased). |
| `dom.ts` | The element handles + `byId()` / `getVar()` / `ctx`. |
| `storage.ts` | The two guarded localStorage JSON helpers (`loadJSON` / `saveJSON`). A leaf. |
| `state.ts` | The `state` / `view` / `ui` singletons, coord math (`screenToWorld`), the selection set, and the draw-semantics queries (`drawAnchor`, `endpointRole`). |
| `tips.ts` | The onboarding-tips system (`activeTip`, `recordTipShown`, `dismissTip`, `resetTips`) + its localStorage bookkeeping. |
| `solve.ts` | The spiro interop boundary (`solvePath`) + hit-testing/geometry (`hitTest`, `curveHit`, strand sampling). |
| `render.ts` | `render()` and its `draw*`/`update*` helpers, the cursor, view ops (`zoomAt`/`resetView`), `resize`. |
| `history.ts` | Snapshot undo/redo (`commit`, `undo`, `redo`). |
| `persistence.ts` | The versioned localStorage envelope for the auto-saved drawing (`persist`, `restoreSaved`, migrations). |
| `commands.ts` | The document-mutating actions (connect/close/cut/retype/delete/setTool) + SVG export. |
| `input.ts` | The pointer/keyboard/wheel handler functions + hover computation. |
| `main.ts` | Thin entry: **every** `addEventListener`, the `ResizeObserver`, the build stamp, and the license modal. |

The pieces that only make sense together:

- **Document → geometry pipeline.** The document is `state.paths`, an ordered list of `{ points: [{x, y, type}], closed }`. On every render each path is solved *independently* by `solvePath()` (via `spiro`'s `spiroToBezierOnContext`) into bezier "strands", which `render()` strokes to a single `<canvas>`. A path that fails to solve falls back to its control polygon plus a warning — solving must never crash the app.

- **World vs. screen space.** All geometry is stored in **world** coordinates; a `view = {x, y, scale}` transform maps to screen pixels. `screenToWorld` / `worldToScreen` are the boundary. Never store screen coordinates in the document.

- **Explicit tool modes.** Exactly one tool is active (`state.tool`): **Draw** creates/extends paths, **Select** edits existing points. The active tool decides what every canvas gesture means (see SPEC §3). The **draw anchor** (which endpoint you extend from) is persistent state *distinct from* the selection; a drag never moves it.

- **Selection is transient.** `state.selection` is a set of `{path, i}` references — **not** saved and **not** part of undo/redo; after an undo/redo it's re-bound to surviving points by position.

- **History = document snapshots.** `commit()` pushes a JSON snapshot of the paths; each entry also records the draw anchor so undo/redo return you to drawing the same spline. Brush changes and pure selection changes do **not** create history entries — one entry per discrete gesture.

## The `ui` singleton (module split gotcha)

Mutable state shared across modules lives on exported objects — `state`, `view`, and `ui` in `state.ts`. **Transient input flags that cross module boundaries must go on `ui`** (`ui.altHeld`, `ui.spaceHeld`, `ui.isPanning`, `ui.isMarquee`, `ui.hoverType`, `ui.lastMouse`), *not* a module-level `let`: ES-module bindings are read-only to importers, so a bare exported `let` can't be reassigned from another module, but an object property can be mutated from anywhere. Flags used inside a single module only (e.g. the drag bookkeeping in `input.ts`) stay local.

## Persistence & schema versioning

The auto-saved drawing (`localStorage['eddy:drawing']`) is a **version envelope**: `{ generator, format, version, paths }` (`src/persistence.ts`). Only the document is saved — view, selection, tool, brush, and active path are transient. All storage access is guarded so private-mode / quota errors can't break editing. A returning user with a saved drawing opens in **Select**, not Draw.

One codec writes and reads that envelope, shared by the auto-save and file export: `serializeDocument(paths)` writes it, and `decodeDocument(raw)` returns a discriminated `{ ok, paths } | { ok, reason }` (parse / shape / version / migrate checks) — `loadSaved` is a thin wrapper that flattens the reasons for silent restore, and a future file import speaks them as user-facing notices. SVG export embeds this same envelope in the file's `<metadata>`, so the exported picture and the localStorage save are the same bytes and re-open through the same migrations. `generator` is human decoration; `format` self-identifies a file (an optional decode hint — a legacy bare `{ version, paths }` still decodes).

To change the document shape:

1. Bump `SCHEMA_VERSION` in `src/persistence.ts`.
2. Add `MIGRATIONS[n]` mapping v(n) → v(n+1) — one function, one concern; never edit a shipped migration.

Unreadable / newer-than-known / unmigratable saves are stashed under `eddy:drawing:backup` and treated as "no save", so a schema change can never clobber a returning user's work. The schema version (document shape) is distinct from the build-time app version / git SHA shown in the footer.

Onboarding **tips** live in `src/tips.ts` and persist their own keys (`eddy:dismissedTips`, `eddy:tipShows`) via the guarded JSON helpers in `src/storage.ts`. `render` reads the active tip; `main` wires the ×/reset buttons to `dismissTip` / `resetTips` — no module reaches into the tip bookkeeping directly.

## Releasing

Deploy and release are separate. **Deploy** auto-fires on every merge to `main` (see Commands) — continuous, unversioned. **Cutting a release** is a deliberate, occasional act run via the `/release` skill. `main` is protected by a ruleset (PR + `check` required, no direct push), so a release lands like any other change: bump `package.json` with `npm version <patch|minor|major> --no-git-tag-version` on a release branch, open a PR, squash-merge, then tag the *merged* commit and push the tag. Tagging after the merge — not with the local bump commit — keeps the tag's SHA on the commit that actually deploys. The **app version** (footer `__APP_VERSION__`, SemVer) and **schema version** (`SCHEMA_VERSION` + migrations, see Persistence) are independent axes — the footer may lag between bumps, so the **git SHA is the true deploy identifier**.

## Point types

Three continuity classes, keys **1 / 2 / 3**, stored as `state.paths[].points[].type`: `"corner"` (G0), `"g2"` (Smooth), `"g4"` (Flowing) — a strict subset of spiro's wider `PointType`. The stored strings differ from the UI labels — see `POINT_TYPES` / `TYPE_LABEL` in `state.ts`.

## Authoritative spec — keep it in sync

**`docs/SPEC.md`** is the behavioral contract: every gesture, mode transition, edge case, and the full keyboard reference. It describes *behavior*, not implementation, and is the source of truth for how the editor should act.

**Any change to interaction behavior must update SPEC.md in the same change** — adding a gesture, changing a mode transition, altering a keyboard shortcut, etc. Code and spec drifting apart is a bug. Update `README.md` too when the change is visible to users (it's the user-facing subset of the spec).

## Conventions

- **TypeScript, `strict: true`.** Prefer real types over `any`; spiro ships its own `.d.ts`, so no shim is needed. Run `npm run typecheck` before finishing.
- **Biome** owns lint + format (two-space indent, double quotes, semicolons, organized imports, and braces on every control-flow body via `useBlockStatements` — even a one-line guard). Run `npm run check`; CI fails on any diff.
- **Keep the module boundaries.** Put new code in the module that owns its concern; cross-module shared mutable flags go on the `ui` singleton (see above). Keep top-level side effects (event listeners, observers) in `main.ts`.
- The Vite config bridges Claude Code's preview `autoPort` (`.claude/launch.json`) into Vite via the `PORT` env var — don't add a hardcoded `--port` flag.
- `.claude/launch.json` has two dev-server entries, both `autoPort: true` so any number can run at once (e.g. one per worktree) without port conflicts — each running server gets its own free port. **`Eddy Preview` is the one Claude Code drives**; `Eddy Preview (for humans)` is for a human running the app by hand. The two carry distinct *preferred* ports (5173 vs 5273): with `autoPort` on, `port` is a starting hint, so a lone instance lands on its preferred port when free and only hops when it's taken. Since `localStorage` is scoped per origin (port included), the split keeps agent and human sessions off each other's `eddy:drawing` key in the common case, and a human's single instance stays on 5273 run-to-run so their drawing persists. The tradeoff of keeping `autoPort` on: when the preferred port is busy a server hops to a fresh (empty) origin, so persistence isn't guaranteed — parallelism is favored over it here.

## Comment & doc style

The aim is a codebase that reads fresh cold — and a human reader and a Claude agent want almost exactly the same thing, so write once for both. A comment earns its place when it spares the next reader from reconstructing intent; it fails when it just restates the code. **Document a function unless it's genuinely obvious** from its name and signature (`clamp`, `clearSelection` aren't worth a line). Otherwise follow Anthropic's Claude-Code-context guidance: concise, high-signal, factual, and about the **why** — rationale, tradeoffs, edge cases — never a paraphrase of the *what*. Aim for the middle ground where the comments carry the intent and the code still breathes; neither bare nor over-narrated.

Mechanics:

- **Every module** opens with a `/* ---- Title ---- */` rule and a `//` paragraph naming its responsibility.
- When a function or type warrants a doc (per above), it's **JSDoc (`/** … */`)**, so the summary shows on hover from another file. **No `@param`/`@returns`** — `strict` TypeScript already renders the signature, so tags would only duplicate it. A trivial constant or an obvious one-liner takes a `//` or nothing.
- **Declaration JSDoc always uses the expanded block form** — `/**`, ` * text`, and ` */` each on their own line, even a one-line summary. **Interface property docs stay on a single line**, with a blank line separating fields.
- Use `/**` only directly above a declaration (that's what hover shows); `//` for in-body and internal (non-exported) rationale.
- **Write forward-looking. No ephemeral references** — no issue numbers, PR numbers, or scope/stage labels; they rot (issues close, stages get renamed) and tell a cold reader nothing about *why*. State the rationale inline and self-contained; when pointing outward, point to a durable doc (`docs/SPEC.md`), never a tracker.
