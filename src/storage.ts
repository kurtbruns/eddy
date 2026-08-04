/* ----------------------------- Storage ---------------------------- */
// The two guarded localStorage JSON helpers the tips system round-trips its
// bookkeeping through. Both fail safe: a private-mode or quota error falls back
// to the default (or is swallowed) rather than throwing, so a preference simply
// doesn't survive a reload instead of breaking the app.

/**
 * Read and JSON-parse `key` from localStorage, returning `fallback` when it's
 * absent, unparseable, or storage is unavailable.
 */
export function loadJSON<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? "null") as T) ?? fallback;
  } catch {
    return fallback;
  }
}

/**
 * JSON-serialize `value` into localStorage under `key`, swallowing failures so
 * a full or unavailable store can never break editing.
 */
export function saveJSON(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable — the preference just won't survive a reload */
  }
}
