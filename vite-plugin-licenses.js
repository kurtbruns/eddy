// Build-time third-party license attribution (issue #27).
//
// The Vite build bundles our runtime dependencies' code into the shipped JS, so
// MIT / Apache-2.0 oblige us to carry each dependency's copyright + license text
// along with it. This plugin generates those notices from the *real* module
// graph at build time and emits them as `third-party-licenses.json`, which the
// app fetches lazily to populate its Licenses modal.
//
// Because the source of truth is the set of modules Rollup actually bundled,
// adding or removing a dependency updates the notice automatically — it can't
// silently go stale.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Files at a package root that hold license or copyright notices. Matches
// LICENSE, LICENCE, COPYING, NOTICE and suffixed variants (LICENSE-MIT,
// LICENSE.md, …) so dual-licensed packages contribute every file they ship.
const LICENSE_FILE_RE = /^(LICEN[CS]E|COPYING|NOTICE)(?:$|[._-])/i;

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

// package.json expresses licensing three different ways over its history;
// normalize them all to a single SPDX-ish string.
function licenseId(pkg) {
  if (typeof pkg.license === "string") {
    return pkg.license;
  }
  if (pkg.license && typeof pkg.license === "object" && pkg.license.type) {
    return pkg.license.type;
  }
  if (Array.isArray(pkg.licenses)) {
    return pkg.licenses
      .map((l) => l.type || l)
      .filter(Boolean)
      .join(" OR ");
  }
  return "UNKNOWN";
}

function publisher(pkg) {
  const a = pkg.author;
  if (!a) {
    return "";
  }
  if (typeof a === "string") {
    return a;
  }
  return [a.name, a.email && `<${a.email}>`].filter(Boolean).join(" ");
}

function repoUrl(pkg) {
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

// Read every license/notice file sitting at a package root, in a stable order.
function licenseTexts(root) {
  let files;
  try {
    files = readdirSync(root);
  } catch {
    return [];
  }
  return files
    .filter((f) => LICENSE_FILE_RE.test(f))
    .sort()
    .map((f) => {
      try {
        return { file: f, text: readFileSync(join(root, f), "utf8").trim() };
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function entryFromRoot(root, extra = {}) {
  const pkgPath = join(root, "package.json");
  if (!existsSync(pkgPath)) {
    return null;
  }
  let pkg;
  try {
    pkg = readJson(pkgPath);
  } catch {
    return null;
  }
  const homepage = pkg.homepage || repoUrl(pkg);
  return {
    name: pkg.name,
    version: pkg.version,
    license: licenseId(pkg),
    publisher: publisher(pkg),
    description: pkg.description || "",
    homepage,
    repository: repoUrl(pkg),
    texts: licenseTexts(root),
    ...extra,
  };
}

// Map a bundled module id (…/node_modules/<pkg>/lib/index.js, scoped or not)
// back to its package root, preserving the absolute prefix.
function pkgRootFromId(id) {
  const marker = "node_modules";
  const idx = id.lastIndexOf(marker);
  if (idx === -1) {
    return null;
  }
  const start = idx + marker.length + 1;
  const segs = id.slice(start).split(/[\\/]/);
  const name = segs[0]?.startsWith("@") ? `${segs[0]}/${segs[1]}` : segs[0];
  if (!name) {
    return null;
  }
  return id.slice(0, start) + name;
}

export default function thirdPartyLicenses(pluginOptions = {}) {
  let projectRoot = process.cwd();
  const stamp = pluginOptions.buildTime;

  // Assemble the notice document from a set of package roots.
  const buildData = (roots) => {
    const byRoot = new Map();
    for (const root of roots) {
      if (!root || byRoot.has(root)) {
        continue;
      }
      const entry = entryFromRoot(root);
      if (entry) {
        byRoot.set(root, entry);
      }
    }
    const thirdParty = [...byRoot.values()].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    return {
      generatedAt: stamp || null,
      app: entryFromRoot(projectRoot, { self: true }),
      thirdParty,
    };
  };

  return {
    name: "third-party-licenses",

    configResolved(config) {
      projectRoot = config.root;
    },

    // Build: walk the finalized module graph so the notice mirrors exactly what
    // ships. Any node_modules code that made it into a chunk is attributed.
    generateBundle() {
      const roots = [];
      for (const id of this.getModuleIds()) {
        if (id.includes("node_modules")) {
          roots.push(pkgRootFromId(id));
        }
      }
      this.emitFile({
        type: "asset",
        fileName: "third-party-licenses.json",
        source: JSON.stringify(buildData(roots), null, 2),
      });
    },

    // Dev: the graph isn't finalized during `vite dev`, so derive the notice
    // from the declared runtime dependencies instead. That keeps the modal
    // testable locally; the build hook above is the authoritative source for
    // what actually ships.
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url || "").split("?")[0];
        if (url !== "/third-party-licenses.json") {
          return next();
        }
        try {
          const pkg = readJson(join(projectRoot, "package.json"));
          const roots = Object.keys(pkg.dependencies || {}).map((dep) =>
            join(projectRoot, "node_modules", dep),
          );
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify(buildData(roots), null, 2));
        } catch (err) {
          res.statusCode = 500;
          res.end(String(err));
        }
      });
    },
  };
}
