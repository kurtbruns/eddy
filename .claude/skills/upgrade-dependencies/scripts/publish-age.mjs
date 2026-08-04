#!/usr/bin/env node
// publish-age.mjs — report how long ago each target version was published, and
// flag any that fall inside the supply-chain cooldown window.
//
// Why this exists: `npm audit` only knows *disclosed* advisories, so it is blind
// to a freshly-compromised release. Age is the proxy — a version published days
// ago is in the window where a malicious publish could be live but not yet
// reported. This script makes that check deterministic instead of a fragile
// inline one-liner, and sweeps every version that would land in one call.
//
// Usage:
//   node scripts/publish-age.mjs <pkg@version> [<pkg@version> ...]
//   node scripts/publish-age.mjs --cooldown 7 vite@8.2.0 @biomejs/biome@2.6.0
//
// Feed it the exact set from `npm i <pkg>@<ver> --dry-run` / `npm audit fix
// --dry-run` — the top-level bump AND every transitive that moves with it.
//
// Exit code: 0 = all clear, 1 = one or more inside cooldown, 2 = usage/lookup error.

import { execFileSync } from "node:child_process";

const DEFAULT_COOLDOWN_DAYS = 14;

function parseArgs(argv) {
  const specs = [];
  let cooldown = DEFAULT_COOLDOWN_DAYS;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--cooldown") {
      cooldown = Number(argv[++i]);
      if (!Number.isFinite(cooldown) || cooldown < 0) {
        fail(`--cooldown needs a non-negative number, got "${argv[i]}"`);
      }
    } else {
      specs.push(a);
    }
  }
  return { specs, cooldown };
}

// Split "@scope/name@1.2.3" or "name@1.2.3" into [name, version]. A leading "@"
// (scoped package) is never the version separator, so search from index 1.
function splitSpec(spec) {
  const at = spec.indexOf("@", 1);
  if (at === -1) {
    return [spec, null]; // no version pinned → resolve latest below
  }
  return [spec.slice(0, at), spec.slice(at + 1)];
}

function fail(msg) {
  console.error(`publish-age: ${msg}`);
  process.exit(2);
}

function npmView(name) {
  let raw;
  try {
    raw = execFileSync("npm", ["view", name, "--json"], { encoding: "utf8" });
  } catch (e) {
    fail(
      `\`npm view ${name}\` failed — ${e.stderr?.toString().trim() || e.message}`,
    );
  }
  const parsed = JSON.parse(raw);
  // npm returns an array when multiple versions match, a single object otherwise.
  return Array.isArray(parsed) ? parsed[parsed.length - 1] : parsed;
}

// Turn whatever the caller passed — exact version, dist-tag, or semver range —
// into one concrete version string, so `vite@7` or `vite@^6` works, not just
// `vite@6.4.3`. The "walk the majors" workflow feeds ranges, so this matters.
function resolveVersion(name, wanted, meta) {
  if (!wanted) {
    return meta["dist-tags"]?.latest ?? null;
  }
  if (meta.time?.[wanted]) {
    return wanted; // already an exact version
  }
  if (meta["dist-tags"]?.[wanted]) {
    return meta["dist-tags"][wanted]; // e.g. latest, next
  }
  // A range/other → let npm pick the max satisfying version.
  try {
    const raw = execFileSync(
      "npm",
      ["view", `${name}@${wanted}`, "version", "--json"],
      {
        encoding: "utf8",
      },
    ).trim();
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed[parsed.length - 1] : parsed;
  } catch {
    return null;
  }
}

function main() {
  const { specs, cooldown } = parseArgs(process.argv.slice(2));
  if (specs.length === 0) {
    fail(
      "no packages given. Usage: node scripts/publish-age.mjs <pkg@version> ...",
    );
  }

  const now = Date.now();
  let flagged = 0;
  const rows = [];

  for (const spec of specs) {
    const [name, wanted] = splitSpec(spec);
    const meta = npmView(name);
    const version = resolveVersion(name, wanted, meta);
    const published = version ? meta.time?.[version] : undefined;

    if (!published) {
      rows.push({
        name,
        version: version || "?",
        note: "no publish date found",
      });
      flagged++; // unknown age is not "clear" — surface it
      continue;
    }

    const ageDays = Math.floor((now - Date.parse(published)) / 86_400_000);
    const inside = ageDays < cooldown;
    if (inside) {
      flagged++;
    }
    rows.push({
      name,
      version,
      date: published.slice(0, 10),
      ageDays,
      inside,
    });
  }

  console.log(`Cooldown window: ${cooldown} days\n`);
  for (const r of rows) {
    if (r.note) {
      console.log(`  ??  ${r.name}@${r.version} — ${r.note}`);
      continue;
    }
    const mark = r.inside ? "!!" : "ok";
    const tail = r.inside ? `  <-- inside ${cooldown}-day cooldown` : "";
    console.log(
      `  ${mark}  ${r.name}@${r.version}  published ${r.date}  (${r.ageDays} days ago)${tail}`,
    );
  }

  if (flagged > 0) {
    console.log(
      `\n${flagged} version(s) inside cooldown or with unknown age. ` +
        `Weigh this against how reachable the advisory is before applying — ` +
        `for a dev-only / unbundled advisory the safe move is usually to wait.`,
    );
  } else {
    console.log(
      `\nAll target versions are older than the ${cooldown}-day window.`,
    );
  }

  process.exit(flagged > 0 ? 1 : 0);
}

main();
