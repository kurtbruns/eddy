/* ------------------------------- Tips ----------------------------- */
// The onboarding-tips system: a priority-ordered list of one-line
// hints shown in the top-center banner while their context holds. A tip retires
// two ways — the × dismisses it immediately and for good, or it auto-retires
// after being shown in TIP_MAX_SHOWS separate sessions — so a returning user is
// never nagged. "Reset tips" brings them all back. All bookkeeping is
// localStorage-backed (via storage.ts) and read once at module load.

import { allPoints, state } from "./state";
import { loadJSON, saveJSON } from "./storage";
import type { Tip } from "./types";

const TIPS_KEY = "eddy:dismissedTips";
const TIP_SHOWS_KEY = "eddy:tipShows";
const TIP_MAX_SHOWS = 2;

// The only tip so far: ⌥ (Option) is the pen's hidden modifier — ⌥-click to
// delete a point, cut the curve, or draw from an endpoint — and nothing else in
// the UI reveals it. It waits for a real curve to act on; the scissors/trash
// cursors teach the specifics once the user holds ⌥. The list is priority-
// ordered, leaving room to add more tips later.
const TIPS: Tip[] = [
  {
    id: "option-modifier",
    text: "Hold ⌥ (Option) to change what the pen does.",
    when: () => state.tool === "draw" && allPoints().length >= 2,
  },
];

const savedDismissed = loadJSON<string[]>(TIPS_KEY, []);
const dismissedTips = new Set<string>(
  Array.isArray(savedDismissed) ? savedDismissed : [],
);
const tipShows = loadJSON<Record<string, number>>(TIP_SHOWS_KEY, {}); // { [id]: session-show count }

// Snapshot the used-up tips at load. Judging retirement from this snapshot (not
// the live count) means bumping a tip's count when it shows never yanks it away
// mid-session — the bump only takes effect on the next visit.
const retiredTips = new Set(
  TIPS.filter((t) => (tipShows[t.id] ?? 0) >= TIP_MAX_SHOWS).map((t) => t.id),
);
const countedTips = new Set<string>(); // tips already counted once this session

/**
 * The tip to show now: the first whose context holds that the user hasn't
 * dismissed and that hasn't auto-retired from earlier sessions, or null.
 */
export function activeTip(): Tip | null {
  return (
    TIPS.find(
      (t) => !dismissedTips.has(t.id) && !retiredTips.has(t.id) && t.when(),
    ) ?? null
  );
}

/**
 * Count a tip as shown, at most once per session; the running total across
 * sessions is what eventually auto-retires it.
 */
export function recordTipShown(id: string) {
  if (countedTips.has(id)) {
    return;
  }
  countedTips.add(id);
  tipShows[id] = (tipShows[id] ?? 0) + 1;
  saveJSON(TIP_SHOWS_KEY, tipShows);
}

/**
 * Dismiss a tip for good (the banner's ×): it never shows again.
 */
export function dismissTip(id: string) {
  dismissedTips.add(id);
  saveJSON(TIPS_KEY, [...dismissedTips]);
}

/**
 * Bring every tip back ("Reset tips"): clear the dismissed set and wipe the
 * session-show counts that auto-retire them, so all tips can surface again.
 */
export function resetTips() {
  dismissedTips.clear();
  saveJSON(TIPS_KEY, [...dismissedTips]);
  // Bring auto-retired tips back too: wipe the counts and this session's state.
  for (const id of Object.keys(tipShows)) {
    delete tipShows[id];
  }
  retiredTips.clear();
  countedTips.clear();
  saveJSON(TIP_SHOWS_KEY, tipShows);
}
