import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import thirdPartyLicenses from "./vite-plugin-licenses.js";

// Bridge Claude Code's preview autoPort (.claude/launch.json) into Vite.
//
// When autoPort is set, the harness picks a free port and hands it to the child
// via the PORT env var — but only if the launch command carries no `--port` flag
// (its preflight refuses to auto-assign otherwise). Vite ignores PORT natively,
// so we read it here. A PORT from the harness is already known-free, so we bind
// it strictly; a plain `npm run dev` in a terminal falls back to 5173 and lets
// Vite hop to the next open port if it's taken.
const envPort = process.env.PORT ? Number(process.env.PORT) : undefined;

// Build-time version stamp (issue #17). Surfaced in the UI so a bug report can
// name the exact build. Resolved once, here, and frozen into the bundle via
// `define` — the client never runs git.
const pkg = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url)),
);

// Short git SHA: prefer the local repo (a normal build or clone), fall back to
// the CI-provided GIT_SHA (GitHub Actions may shallow-clone, so `git` can be
// absent or historyless), and finally "dev" when neither is available.
function gitSha() {
  try {
    return execSync("git rev-parse --short HEAD", {
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch {
    // no git / not a repo — fall through
  }
  if (process.env.GIT_SHA) {
    return process.env.GIT_SHA.slice(0, 7);
  }
  return "dev";
}

const buildTime = new Date().toISOString();

// Repository web URL, normalized from package.json's `repository` field (which
// npm stores as `git+https://….git`) into a browsable https URL. Surfaced so
// the footer can deep-link the git SHA to its exact commit; "" when unset.
function repoWebUrl() {
  const r = pkg.repository;
  const url = typeof r === "string" ? r : r?.url;
  if (!url) {
    return "";
  }
  return url
    .replace(/^git\+/, "")
    .replace(/^git:\/\//, "https://")
    .replace(/\.git$/, "");
}

export default defineConfig({
  plugins: [thirdPartyLicenses({ buildTime })],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __GIT_SHA__: JSON.stringify(gitSha()),
    __BUILD_TIME__: JSON.stringify(buildTime),
    __REPO_URL__: JSON.stringify(repoWebUrl()),
  },
  server: {
    port: envPort ?? 5173,
    strictPort: envPort !== undefined,
  },
});
