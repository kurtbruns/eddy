/* ------------------------- Persistence ---------------------------- */
// The auto-saved drawing: a versioned localStorage envelope that survives a
// reload and can migrate an old save forward instead of discarding it. Only the
// document (state.paths) is stored — view, selection, and tool are transient.
// All storage access fails safe when storage is unavailable.

import { commit } from "./history";
import { render } from "./render";
import { clearSelection, state } from "./state";
import type { Migration, Path, PersistedDoc } from "./types";

// Silently auto-save the current drawing to localStorage so it survives a
// reload. Only the document (state.paths) is stored — the same JSON the history
// system snapshots, wrapped in a version envelope so a future schema change can
// migrate an old save instead of discarding it.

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
 * Persist a JSON snapshot of the paths inside the version envelope. Guarded
 * because localStorage can be unavailable (private mode) or throw on quota; a
 * failed save must never break editing.
 */
export function persist(snap: string) {
  // `snap` is already valid JSON (the same string the history system
  // snapshots), so it's spliced in directly rather than re-parsed on every commit.
  try {
    localStorage.setItem(
      STORAGE_KEY,
      `{"version":${SCHEMA_VERSION},"paths":${snap}}`,
    );
  } catch {
    /* storage unavailable or full — carry on without saving */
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

// The saved paths (migrated up to the current schema), or null if nothing
// usable is stored. Any parse error, unexpected shape, newer-than-known
// version, or failed migration is treated as "no save" — the offending payload
// is stashed rather than restored — so startup never crashes or loses work.
function loadSaved(): PersistedDoc | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) {
    return null;
  }

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return backupAndDiscard(raw);
  }

  // Unwrap the envelope. A legacy save is a bare array with no envelope — treat
  // it as version 0. Anything else must carry a numeric version and a paths
  // array; a shape we don't recognise is not something we can safely restore.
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
    return backupAndDiscard(raw);
  }

  // A save from a newer deploy (version ahead of ours) predates the migrations
  // that would understand it — don't guess at its shape.
  if (version > SCHEMA_VERSION) {
    return backupAndDiscard(raw);
  }

  // Replay migrations up to the current schema. A missing step (should never
  // happen) or one that throws means the data can't be upgraded safely.
  try {
    for (let v = version; v < SCHEMA_VERSION; v++) {
      const migrate = MIGRATIONS[v];
      if (!migrate) {
        return backupAndDiscard(raw);
      }
      paths = migrate(paths);
    }
  } catch {
    return backupAndDiscard(raw);
  }

  return Array.isArray(paths) ? paths : null;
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
