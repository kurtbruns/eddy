/// <reference types="vite/client" />

// Build-time version stamp (issue #17). These are frozen into the bundle by
// Vite's `define` (see vite.config.js); declaring them here makes them legible
// to `tsc` as string constants rather than undefined globals.
declare const __APP_VERSION__: string;
declare const __GIT_SHA__: string;
declare const __BUILD_TIME__: string;
