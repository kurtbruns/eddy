import { defineConfig } from "vite";

// Bridge Claude Code's preview autoPort (.claude/launch.json) into Vite.
//
// When autoPort is set, the harness picks a free port and hands it to the child
// via the PORT env var — but only if the launch command carries no `--port` flag
// (its preflight refuses to auto-assign otherwise). Vite ignores PORT natively,
// so we read it here. A PORT from the harness is already known-free, so we bind
// it strictly; a plain `npm run dev` in a terminal falls back to 5173 and lets
// Vite hop to the next open port if it's taken.
const envPort = process.env.PORT ? Number(process.env.PORT) : undefined;

export default defineConfig({
  server: {
    port: envPort ?? 5173,
    strictPort: envPort !== undefined,
  },
});
