/* ------------------------- Persistence ---------------------------- */
// The auto-saved drawing: a versioned envelope that survives a reload and can
// migrate an old save forward instead of discarding it. Only the document
// (state.paths) is stored — view, selection, and tool are transient. All
// storage access fails safe when storage is unavailable.
//
// The envelope shape logic lives in one read/write pair — serializeDocument /
// decodeDocument — that both this auto-save and JSON file export/import share.
// So a returning user's localStorage save and their year-old exported file are
// the same bytes, upgraded through the identical migration ladder.

import { commit } from "./history";
import { render, updateNotice } from "./render";
import { clearSelection, newPointId, state } from "./state";
import type {
  DecodeResult,
  Migration,
  Path,
  PersistedDoc,
  Point,
} from "./types";

const STORAGE_KEY = "eddy:drawing";
// A save we can't read (corrupt, from a newer deploy, or unmigratable) is
// stashed here before startup overwrites the main key, so a bad schema guess
// never silently destroys a returning user's in-progress work.
const BACKUP_KEY = "eddy:drawing:backup";

// Current document schema version. The persisted payload is a version envelope
// — { version, paths } — so a future deploy that changes the document shape can
// migrate a returning user's drawing instead of discarding it. Bump this
// whenever the shape of `paths` changes, and add the matching MIGRATIONS step.
const SCHEMA_VERSION = 2;

// Human decoration, written first so it's the top line someone sees on opening
// the raw file — what it is and where it came from. The codec never reads it.
// Points at the current temporary deploy; update if the app moves domains.
const GENERATOR = "Eddy — https://eddy.kurtbruns.workers.dev";
// The one file-only self-identifier. Unlike the localStorage key, an exported
// file can arrive from anywhere, so the envelope names its own format. The
// decoder treats it as an optional hint (a legacy { version, paths } still
// decodes) — its value is giving import a friendly "not an Eddy drawing".
const FORMAT = "eddy-drawing";

// The document another tab has saved that this tab hasn't taken — it differs
// from what we're showing. Null when in sync. Drives the "updated in another
// tab" banner (state.syncBehind). This tab never adopts it on its own; a Reload
// is the one explicit way to take it. Stored as JSON.stringify(paths).
let conflictDoc: string | null = null;
// Whether the user dismissed the banner for `conflictDoc`. Kept so the banner
// stays hidden after an explicit ×, yet reappears if a *newer* external write
// arrives (a genuinely new thing to know about, not the same nag).
let conflictDismissed = false;

// Resolve any pending conflict: this tab is now in sync (its document matches
// the shared save, or it became the latest writer). Callers refresh the banner.
function clearConflict() {
  conflictDoc = null;
  conflictDismissed = false;
  state.syncBehind = false;
}

// Ordered migrations: MIGRATIONS[n] takes a v(n) `paths` value and returns the
// v(n+1) shape. loadSaved() replays them in order, so a future shape change is
// a one-function addition here rather than a rewrite of the loader.
//
// v0 is the legacy bare-array payload (no envelope) shipped before versioning;
// the shape was identical to v1, so the step only re-labels it. v1 → v2 stamps a
// stable `id` onto every control point (points predating id-based rebinding).
const MIGRATIONS: Record<number, Migration> = {
  0: (paths) => paths,
  1: (paths) =>
    paths.map((path) => ({
      ...path,
      points: path.points.map((p) => ({
        ...p,
        // v1 points have no id; mint one. Guard with ?? so re-running the step
        // over an already-stamped point is a no-op rather than a churn of ids.
        id: (p as Partial<Point>).id ?? newPointId(),
      })),
    })),
};

/**
 * Write the document envelope: the single place a `{ paths }` payload becomes a
 * serialized envelope. Both the auto-save and JSON file export go through here,
 * so the two formats can never drift. `generator` leads so it's the top line of
 * the raw file; `paths` is at full precision — rounding is SVG export's concern.
 */
export function serializeDocument(paths: Path[]): string {
  return JSON.stringify({
    generator: GENERATOR,
    format: FORMAT,
    version: SCHEMA_VERSION,
    paths,
  });
}

/**
 * Auto-save the current paths to localStorage. Guarded because localStorage can
 * be unavailable (private mode) or throw on quota; a failed save must never
 * break editing.
 */
export function persist(paths: Path[]) {
  try {
    localStorage.setItem(STORAGE_KEY, serializeDocument(paths));
  } catch {
    /* storage unavailable or full — carry on without saving */
  }
  // This tab just wrote, so it's now the most recent save — no longer behind
  // another tab. If the user kept editing through the banner, their work has won
  // and the banner should clear.
  if (conflictDoc !== null) {
    clearConflict();
    updateNotice();
  }
}

// Preserve an unreadable payload under the backup key, then report "no save".
// Best-effort: if the backup write itself fails we still fail safe by returning
// null rather than clobbering nothing we could keep.
function backupAndDiscard(raw: string): null {
  try {
    localStorage.setItem(BACKUP_KEY, raw);
  } catch {
    /* can't back up — nothing more we can do */
  }
  return null;
}

/**
 * Read a document envelope: parse, shape-check, version-gate, and migrate up to
 * the current schema — returning a discriminated result rather than paths-or-
 * null, so a caller can explain *why* a payload failed. The single reader both
 * auto-restore and (a later) file import share; each interprets the reasons
 * differently. A legacy bare-array or `{ version, paths }` save still decodes.
 */
export function decodeDocument(raw: string | null): DecodeResult {
  if (!raw) {
    return { ok: false, reason: "empty" };
  }

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ok: false, reason: "parse-error" };
  }

  // Unwrap the envelope. A legacy save is a bare array with no envelope — treat
  // it as version 0. Anything else must carry a numeric version and a paths
  // array; a shape we don't recognise is not something we can safely restore.
  // `generator`/`format` are ignored here — decoration and an import-only hint.
  let version: number;
  let paths: Path[];
  if (Array.isArray(data)) {
    version = 0;
    paths = data;
  } else if (
    data &&
    typeof data === "object" &&
    typeof (data as Record<string, unknown>).version === "number" &&
    Array.isArray((data as Record<string, unknown>).paths)
  ) {
    version = (data as { version: number }).version;
    paths = (data as { paths: Path[] }).paths;
  } else {
    return { ok: false, reason: "bad-shape" };
  }

  // A payload from a newer deploy (version ahead of ours) predates the
  // migrations that would understand it — don't guess at its shape.
  if (version > SCHEMA_VERSION) {
    return { ok: false, reason: "too-new" };
  }

  // Replay migrations up to the current schema. A missing step (should never
  // happen) or one that throws means the data can't be upgraded safely.
  try {
    for (let v = version; v < SCHEMA_VERSION; v++) {
      const migrate = MIGRATIONS[v];
      if (!migrate) {
        return { ok: false, reason: "migration-failed" };
      }
      paths = migrate(paths);
    }
  } catch {
    return { ok: false, reason: "migration-failed" };
  }

  if (!Array.isArray(paths)) {
    return { ok: false, reason: "migration-failed" };
  }
  return { ok: true, paths };
}

// The saved paths (migrated up to the current schema), or null if nothing
// usable is stored. A thin wrapper over decodeDocument that flattens its reason
// codes for silent auto-restore: an absent save is simply "no save", while any
// unreadable payload (corrupt, newer, unmigratable) is stashed rather than
// restored — so startup never crashes or loses a returning user's work.
function loadSaved(): PersistedDoc | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
  const result = decodeDocument(raw);
  if (result.ok) {
    return result.paths;
  }
  // `empty` never has anything worth preserving; `raw` is a non-empty string
  // for every other reason, so backing it up can't clobber a usable save.
  return result.reason === "empty" ? null : backupAndDiscard(raw as string);
}

/**
 * First-load entry point: restore the auto-saved drawing if there is one,
 * otherwise seed an empty history baseline. Either way commit() runs, which
 * establishes history[0] and re-saves (a no-op write for the restored case).
 */
export function restoreSaved() {
  const saved = loadSaved();
  if (saved?.length) {
    state.paths = saved;
    state.activePath = null;
    clearSelection();
    // A returning user is editing existing work, not starting a new stroke — open
    // in Select so a stray first click doesn't silently append a point.
    state.tool = "select";
    render();
  }
  commit();
}

/**
 * React to a drawing another same-origin tab just saved. localStorage is shared
 * per origin, so two open tabs share one save — and the last to autosave wins
 * that key. This tab never swaps its own document to the other tab's on its own;
 * that silent, surprising swap is exactly what this design drops. Instead, when
 * the incoming save differs from what we're showing, raise the "updated in
 * another tab" banner — Reload is the one explicit way to take the other version.
 *
 * Nothing here is destructive: the tab keeps its in-memory document until the
 * user reloads, or keeps editing (their next autosave then wins the shared key).
 * Merging two independently-edited drawings is out of scope.
 */
function noteExternalWrite(raw: string | null) {
  const result = decodeDocument(raw);
  // A removal (raw null), a corrupt write, or a payload from a newer deploy is
  // nothing we can offer as a coherent "other version" — leave this tab as-is.
  if (!result.ok) {
    return;
  }
  const incoming = JSON.stringify(result.paths);

  // Another tab saved the exact bytes we already show: nothing new is behind, so
  // clear any stale banner (e.g. the other tab reloaded onto our version).
  if (incoming === JSON.stringify(state.paths)) {
    if (conflictDoc !== null) {
      clearConflict();
      updateNotice();
    }
    return;
  }

  // A genuinely different save is available. Raise the banner, re-arming a
  // previously dismissed one only when the external document has changed again
  // (something new to know about, not the same nag).
  if (incoming !== conflictDoc) {
    conflictDoc = incoming;
    conflictDismissed = false;
  }
  state.syncBehind = !conflictDismissed;
  updateNotice();
}

/**
 * Storage-event entry point: another same-origin tab wrote localStorage. The
 * event fires only in the *other* open tabs, so the tab that wrote never hears
 * its own echo. Fires once per autosave, live, while both tabs are open — which
 * is the only window that matters, since a closed tab re-reads on its next load.
 */
export function syncFromStorage(e: StorageEvent) {
  // Ignore writes to any other key (tips, the corrupt-save backup) and clears.
  if (e.key !== STORAGE_KEY) {
    return;
  }
  noteExternalWrite(e.newValue);
}

/**
 * Dismiss the banner (its ×): the user chose to keep this tab's version for now.
 * It stays hidden for the current external document, but a newer write from
 * another tab re-arms it (see noteExternalWrite).
 */
export function dismissSyncNotice() {
  conflictDismissed = true;
  state.syncBehind = false;
}
