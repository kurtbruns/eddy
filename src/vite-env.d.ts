/// <reference types="vite/client" />

// Build-time version stamp. These are frozen into the bundle by
// Vite's `define` (see vite.config.js); declaring them here makes them legible
// to `tsc` as string constants rather than undefined globals.
declare const __APP_VERSION__: string;
declare const __GIT_SHA__: string;
declare const __BUILD_TIME__: string;
// Repository web URL (normalized from package.json's `repository`), or "" when
// unset. Used to deep-link the footer's git SHA to its exact commit.
declare const __REPO_URL__: string;
