---
name: upgrade-dependencies
description: Upgrade this repo's npm build/dev tooling or clear a security advisory, reading the release notes and advisory and inspecting what moves before anything is applied, then verifying the Biome check and Vite build stay green. Use when the user asks to upgrade or bump packages, run npm audit, fix vulnerabilities or advisories, or update the lockfile.
allowed-tools: Read, Edit, Grep, Glob, WebFetch, Bash(npm:*), Bash(npx:*), Bash(git diff:*), Bash(git status:*), Bash(git log:*), Bash(git ls-files:*)
---

# Upgrade dependencies

Move this repo's npm packages — `vite` and `wrangler` (the build + deploy tooling), `@biomejs/biome` (the lint/format gate), and the runtime `spiro` dependency — to newer versions, or clear a security advisory, without changing what the app builds or ships. This is occasional maintenance.

The user here is the developer, so report in technical terms — package names, versions, diffs. But hold the discipline of **one gate**: investigate as much as you like in Stage 1, and change no file, run no `npm install`, until the user has seen what you found and said go.

**npm only.** Never add a `yarn.lock` — this repo is npm, and a second lockfile silently resolves a divergent tree that `npm audit` never inspects.

## The one thing that makes this repo specific: nothing runs in production

The deploy (`.github/workflows/deploy.yml`) is `vite build` → `wrangler deploy`, and `wrangler deploy` is a **pure static-asset upload of `./dist`** (assets binding in `wrangler.jsonc`; no server-side code, no Worker runtime, no migrations). So the reachability question for any advisory is **not** "does this ship to a server" — nothing does. It's:

- **Does the vulnerable code get bundled into `./dist`, so it reaches the user's browser?** Only the runtime `dependencies` that Vite bundles can — today that's just **`spiro`**. An advisory here is the one that actually ships to users. Treat it as the highest-stakes case.
- **Or is it only build/dev-machine tooling?** `vite`/`esbuild`, `wrangler`/`miniflare`/`undici`, `@biomejs/biome`, and their transitive deps run on your machine and in CI, never in a user's browser. An advisory here is a local/CI exposure — real, but lower stakes than one in `spiro`. (The current `esbuild` dev-server and `undici` advisories are both this kind: build/dev-only, never bundled.)

`npm ci` in CI installs the full tree (not `--production`), so there is no `dependencies`/`devDependencies` CI boundary to protect the way some repos have — the split here only tells you *what gets bundled*.

## Where things stand

As your first step, see the current state:

```bash
npm run ci                     # baseline — Biome lint + format check, no writes; must be green
npm run build                  # baseline — the real Vite production build must succeed
npm audit                      # what advisories exist, and which need --force
git status --porcelain         # must be clean before you start; a dirty tree hides what the upgrade moved
```

There is no unit-test suite in this repo — `npm run ci` (Biome) plus a clean `npm run build` **is** the baseline. If either is already red, or the tree is already dirty, stop and surface that rather than upgrading on top of it.

---

## Stage 1 — Look before you touch

Everything here is read-only. The point is to reach the gate knowing exactly what will move and whether it can affect the built app or what ships to the browser.

### 1. Record the baseline

Note that `npm run ci` passed and `npm run build` succeeded (and any warnings it printed). You can't call an upgrade safe without a before to compare against, and you can't reconstruct one once the tree has moved.

### 2. Decide on one kind of change

Don't combine these in a single pass — each is a separate run of the skill if the user wants more than one:

- **Advisories** → `npm audit fix` (stays within declared ranges) — the `npm audit` output above already tells you which are covered and which say `--force`.
- **Move within existing ranges** → `npm update`.
- **Major bump** → `npm i <pkg>@<version>`, one package at a time.

### 3. Read what changed

For each package that will actually move, read the release notes and any advisory — this is the part the user specifically wants done before anything is applied:

- **Advisories:** open the GHSA URL from `npm audit` (WebFetch the `https://github.com/advisories/GHSA-…` link). Note what the vulnerability is, whether this repo is even exposed — place the vulnerable package with the *reachability* test above (bundled into `./dist` vs build/dev-only) — and what version clears it.
- **Release notes:** for a version move, read the CHANGELOG or GitHub releases between current and target (`npm view <pkg> repository.url` to find the repo). Pull out breaking changes and anything touching build output or config.
- **Provenance of what lands:**

  ```bash
  npm view <pkg>@<ver> --json    # returns an array — index [0] before reading fields; check maintainer + scripts
  ```

  Install scripts are the main way a package executes on this machine. npm blocks them and lists them at install time. **`esbuild` and `workerd` (Wrangler's runtime, prebuilt binary) are expected** to appear as blocked build scripts on this repo — leave them. Anything *else* in that list is worth investigating before you accept the change.

### 4. Judge whether it can move the built app

`npm run ci` is Biome only — it proves nothing about what Vite emits. Place each moving package:

- **Ships to the browser** — `spiro` (bundled into `./dist`). A bump changes the JavaScript users download; requires a build + a spot-check that the app still draws splines (see Stage 2).
- **Build output** — `vite` / `esbuild` (bundler + minifier; a major can change chunking, output, or config format). Requires the `npm run build` in Stage 2 and a look at whether `vite.config.*` still applies cleanly.
- **Deploy tooling** — `wrangler` / `miniflare` / `undici` (a major can change `wrangler.jsonc` handling or the local `wrangler dev` / `cf:dev` flow). Requires `npx wrangler deploy --dry-run --outdir /tmp/eddy-dryrun` to confirm the config still validates — **never a real `wrangler deploy`** from this skill.
- **Lint/format gate** — `@biomejs/biome` (a major can change rules or formatting and make `npm run ci` newly fail, or reformat the whole tree). Requires `npm run ci`; a formatting shift is a project, not a bump (see below).

Name which bucket each moving package falls in; you'll use it to decide which Stage 2 checks to run.

### 5. Roll up and gate

Summarize for the user, then stop and wait for an explicit go:

- The **one kind of change** this pass makes, and the exact packages that move (from → to).
- What you read in step 3: the advisory in plain terms, whether this repo is exposed (bundled vs build/dev-only), any breaking notes, anything unexpected in provenance.
- Whether step 4 flagged anything that **ships to the browser** (`spiro`) or changes **build output / deploy config** (so the user knows a build check or a dry-run is coming).
- Any bump that needs their judgment (see *Bumps that are projects, not bumps* below) — surface it, don't fold it in silently.

Offer the natural choices: proceed as described, narrow it (e.g. advisories only, skip the breaking one), or not now. Change nothing until they answer. A "no" ends the skill with zero edits.

---

## Stage 2 — Make the change

Only after the user says go.

### 6. Apply the one change

Run exactly the one kind of change from step 2. After editing `package.json` for a major bump, reconcile the lockfile with `npm install`. **Never `rm package-lock.json && npm install`** — that re-resolves the entire tree unaudited and throws away a known-good state to solve a problem you haven't diagnosed.

### 7. Confirm `audit fix` stayed in the lockfile

If this pass was `npm audit fix`, `git diff package.json` must come back empty:

```bash
git diff package.json
```

A `package.json` change means `audit fix` escalated into a semver-major (what `--force` does — here that would be `vite@8` or a `wrangler` major) — stop and report it; that's a step-5 gate decision, not something to accept mid-run.

### 8. Review what moved

```bash
git diff package.json package-lock.json
npm audit                      # confirm the advisory is actually cleared / count dropped
```

Confirm the diff matches what you described at the gate, and that the blocked-scripts list is only the expected `esbuild` / `workerd`.

### 9. Verify against the baseline

Always run the two baseline checks; add the others per what step 4 flagged:

```bash
npm run ci                     # Biome lint + format check — must still pass with no reformatting
npm run build                  # the real production build must stay green
```

- **`spiro` moved** → after the build, load the app and confirm it still renders and edits Spiro splines. A green build does not prove the drawing still works.
- **`vite`/`esbuild` moved** → confirm `vite.config.*` still applies without deprecation errors and `./dist` is produced.
- **`wrangler`/`miniflare` moved** → `npx wrangler deploy --dry-run --outdir /tmp/eddy-dryrun` must validate `wrangler.jsonc` cleanly. Do **not** run a real deploy.
- **`@biomejs/biome` moved** → `npm run ci` must pass *without* the upgrade wanting to reformat files. If it does, that's a formatting shift — report it, don't run `npm run check` to absorb it into an unrelated diff.

"Still green" isn't the whole bar — name what you actually ran.

### 10. Report

Lead with anything unexpected rather than burying it under a green result. State: the one change made, from→to versions, what you verified (`ci` + `build` results, any dry-run or app spot-check), and what you checked in step 8. Nothing is committed or pushed — leave the working tree for the user to review and commit.

## Bumps that are projects, not bumps

Some upgrades change more than a version number, and folding one into a routine pass is how a green `audit fix` quietly reshapes the tree or breaks the build. Recognize them by **class**, and surface them at the gate as their own single-package upgrade:

- **A `--force`-only advisory fix.** When `npm audit`'s `fixAvailable` is an object naming a new major (`isSemVerMajor: true`, "which is a breaking change"), the "fix" is a major bump the advisory happens to require. The current tree is exactly this: the `esbuild` advisory's fix is `vite@8`, and the `undici` advisory's fix is a `wrangler` major — both breaking, both for **build/dev-only** advisories that never reach the browser. Weigh a breaking major against how severe and how *reachable* the advisory actually is before taking it blind.
- **A bundler major that changes output or config.** A `vite`/`esbuild` major can change chunking, minification, or the `vite.config` shape. That's its own upgrade with its own build check, not an advisory-pass side effect.
- **A deploy-tooling major.** A `wrangler` major can change `wrangler.jsonc` handling or the assets/deploy flow — verify with `--dry-run`, on its own, not folded into an advisory sweep.
- **A formatter major that rewrites the tree.** A `@biomejs/biome` major can reformat every file; the diff is enormous and unrelated to any advisory. Keep it out.

The through-line: **if the change would reach past `package-lock.json` into `package.json`, a config file (`vite.config.*`, `wrangler.jsonc`, `biome` config), or bundled source, it's a project, not a bump.** Surface it deliberately; let the user decide to take it on.

## Gotchas

- **A green `npm run ci` proves nothing about the build or the app.** Biome is lint + format only. The `npm run build` (step 9) and, for a `spiro` bump, actually loading the app are the only things that prove a build- or render-sensitive bump didn't move output.
- **Nothing runs in production, so reachability = "is it bundled?"** The esbuild/undici advisories are build/dev-machine only; a `spiro` advisory is the one that ships to browsers. Don't take a breaking major to clear a dev-only advisory without weighing that.
- **Never deploy from this skill.** Use `wrangler deploy --dry-run` to validate config; a real `wrangler deploy` publishes to production Cloudflare.
- **Nothing ships from here.** This skill leaves the tree uncommitted by design; hand back and let the normal git flow commit and push.
