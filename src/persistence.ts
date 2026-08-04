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
import { clearSelection, state, ui } from "./state";
import type { DecodeResult, Migration, Path, PersistedDoc } from "./types";

const STORAGE_KEY = "eddy:drawing";
// A save we can't read (corrupt, from a newer deploy, or unmigratable) is
// stashed here before startup overwrites the main key, so a bad schema guess
// never silently destroys a returning user's in-progress work.
const BACKUP_KEY = "eddy:drawing:backup";

// Current document schema version. The persisted payload is a version envelope
// — { version, paths } — so a future deploy that changes the document shape can
// migrate a returning user's drawing instead of discarding it. Bump this
// whenever the shape of `paths` changes, and add the matching MIGRATIONS step.
const SCHEMA_VERSION = 1;

// Human decoration, written first so it's the top line someone sees on opening
// the raw file — what it is and where it came from. The codec never reads it.
// Points at the current temporary deploy; update if the app moves domains.
const GENERATOR = "Eddy — https://eddy.kurtbruns.workers.dev";
// The one file-only self-identifier. Unlike the localStorage key, an exported
// file can arrive from anywhere, so the envelope names its own format. The
// decoder treats it as an optional hint (a legacy { version, paths } still
// decodes) — its value is giving import a friendly "not an Eddy drawing".
const FORMAT = "eddy-drawing";

// The document as this tab last knew localStorage to hold it — set on restore
// and whenever we adopt another tab's write, but *never* on our own persist().
// It is the baseline reconcile() diffs against: if this tab's current document
// still equals it, the tab hasn't diverged and can safely adopt an external
// write; if it differs, this tab has local edits and must not be clobbered.
// Compared as JSON.stringify(paths), matching history's snapshot form.
let lastKnownExternal = JSON.stringify(state.paths);

// The external document this tab is *behind*: a newer save from another tab that
// we declined to adopt because this tab has diverging edits. Null when in sync.
// Drives the "updated in another tab" conflict banner (state.syncBehind).
let conflictDoc: string | null = null;
// Whether the user dismissed the conflict banner for `conflictDoc`. Kept so the
// banner stays hidden after an explicit ×, yet reappears if a *newer* external
// write arrives (a genuinely new thing to know about, not the same nag).
let conflictDismissed = false;

// Resolve any pending conflict: this tab is now in sync (adopted, matched, or
// became the latest writer). Callers refresh the banner via updateNotice().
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
// the shape was identical to v1, so the step only re-labels it. When the shape
// next changes, bump SCHEMA_VERSION to 2 and add a `1:` entry that upgrades it.
const MIGRATIONS: Record<number, Migration> = {
  0: (paths) => paths,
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
  // This tab just wrote, so it's now the most recent save — no longer "behind"
  // another tab. If the user kept editing through a conflict banner, their work
  // has won and the banner should clear. (lastKnownExternal is deliberately NOT
  // advanced here: it tracks externally-sourced baselines, not our own writes.)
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
  // Seed the cross-tab baseline from whatever we opened with (an empty doc is
  // "[]"), so the first storage event measures divergence from the right point.
  lastKnownExternal = JSON.stringify(state.paths);
  commit();
}

/**
 * Reconcile this tab against a document saved elsewhere. localStorage is shared
 * per origin, so without this a second tab's autosave would silently win on the
 * next reload — the last-write-wins clobber this guards against.
 *
 * Three outcomes, by how this tab stands relative to the incoming document:
 *  - **In sync** (incoming equals what we already show): nothing to do but
 *    realign the baseline, and clear any stale conflict.
 *  - **Clean** (we haven't edited since the last shared baseline): adopt the
 *    external document outright — this is the "reference tab follows along" case.
 *  - **Diverged** (we have our own edits): don't clobber them. Flag a conflict so
 *    the user can reload to the other version or keep working (their save then
 *    wins). Merging two independently-edited drawings is out of scope.
 */
function reconcile(raw: string | null) {
  const result = decodeDocument(raw);
  // A removal (raw null), a corrupt write, or a payload from a newer deploy
  // isn't something we can safely live-adopt — leave this tab as it is.
  if (!result.ok) {
    return;
  }
  const incoming = JSON.stringify(result.paths);
  const current = JSON.stringify(state.paths);

  if (incoming === current) {
    // Already showing these exact bytes; realign the baseline so a later local
    // edit registers as divergence instead of measuring from a stale point.
    lastKnownExternal = incoming;
    if (conflictDoc !== null) {
      clearConflict();
      updateNotice();
    }
    return;
  }

  if (current !== lastKnownExternal) {
    // Diverged — preserve local work. Surface the conflict, re-arming a
    // previously dismissed banner only when the external document has changed
    // again (something genuinely new to know about, not the same nag).
    if (incoming !== conflictDoc) {
      conflictDoc = incoming;
      conflictDismissed = false;
    }
    state.syncBehind = !conflictDismissed;
    updateNotice();
    return;
  }

  // Clean tab: adopt the other tab's document. Drop transient references into the
  // now-replaced paths (they would dangle), mirroring an undo/redo restore, then
  // commit a fresh history baseline so undo/redo stay coherent. The re-persist
  // inside commit() writes identical bytes, so it can't echo back to other tabs.
  state.paths = result.paths;
  state.activePath = null;
  state.dragging = null;
  state.marquee = null;
  ui.isMarquee = false;
  clearSelection();
  lastKnownExternal = incoming;
  clearConflict();
  render();
  commit();
}

/**
 * Storage-event entry point: another same-origin tab wrote localStorage. The
 * event fires only in the *other* open tabs, so the tab that wrote never hears
 * its own echo. Fires once per autosave, live, while both tabs are open.
 */
export function syncFromStorage(e: StorageEvent) {
  // Ignore writes to any other key (tips, the corrupt-save backup) and clears.
  if (e.key !== STORAGE_KEY) {
    return;
  }
  reconcile(e.newValue);
}

/**
 * Focus/visibility entry point: catch up when this tab is brought forward. A
 * storage event only reaches a tab that was open when the write happened; a tab
 * returning from the background re-reads the current save so whichever tab you
 * look at reflects your latest work without a manual reload.
 */
export function syncOnFocus() {
  let raw: string | null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    return;
  }
  reconcile(raw);
}

/**
 * Dismiss the conflict banner (its ×) without adopting: the user chose to keep
 * this tab's version. It stays hidden for the current external document, but a
 * newer write from another tab re-arms it (see reconcile).
 */
export function dismissSyncNotice() {
  conflictDismissed = true;
  state.syncBehind = false;
}
