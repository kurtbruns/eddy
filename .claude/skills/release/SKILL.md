---
name: release
description: Cut an Eddy release — bump the app version, tag the commit, push, and verify the Cloudflare deploy carried the new version + SHA to the live footer. Manual-invoke only.
disable-model-invocation: true
allowed-tools: Read, Bash(git status:*), Bash(git pull:*), Bash(git log:*), Bash(git push:*), Bash(git describe:*), Bash(git rev-parse:*), Bash(npm version:*), Bash(gh run:*), Bash(gh release:*)
---

# Cut a release

Eddy is a **hosted SPA, not a package**, so a release is not a distribution step —
the app is already live the moment a merge to `main` auto-deploys (the CI /
Deploy workflow, `.github/workflows/deploy.yml`). Cutting a release is the
separate, deliberate act of stamping a **human-legible milestone**: bump
`package.json`'s `version`, tag that commit, and let the same deploy pipeline
carry the new version into the live footer.

The mechanic is borrowed from the sibling `vector` library (`npm version` + a
pushed tag), but Eddy publishes nothing to npm. The **git SHA remains the real
"what's deployed" identifier**; the version tag is the marker humans read.

This is a side-effectful ritual with a `git push` to `main` — that is why it is
`disable-model-invocation: true` and runs only on an explicit `/release`. Walk
the steps in order; stop and surface anything unexpected rather than pushing
through it.

## SemVer intent for an app (not a library)

Pick the bump from what shipped since the last tag:

- **patch** — bug fixes and internal changes only; nothing a user would name.
- **minor** — a user-facing feature or visible improvement.
- **major** — a **document-schema break** (a `SCHEMA_VERSION` bump users would
  feel) or a redesign users would notice.

The app version and the document-schema version (`SCHEMA_VERSION` + migrations in
`src/persistence.ts`) are **independent axes** — a schema bump does not force an
app-version bump, and vice versa. See CLAUDE.md's Releasing and Persistence
sections.

## Steps

### 1 — Pre-flight

Confirm the working state is safe to release from:

- On `main` with a **clean tree**: `git status`.
- Up to date: `git pull`.
- The latest commit's CI is **green** — the deploy of the code you're tagging
  must already be passing:

```bash
gh run list --branch main --limit 1
```

If the tree is dirty, you're not on `main`, or CI is red/pending, **stop** and
report it. Do not tag on top of a failing build.

### 2 — Decide the bump

Review what landed since the last tag and choose patch / minor / major per the
SemVer intent above:

```bash
git describe --tags --abbrev=0
git log $(git describe --tags --abbrev=0)..HEAD --oneline
```

(If no tag exists yet, `git describe` fails — this is the first release; review
`git log --oneline` and choose from `0.1.0`.)

State the chosen bump and the one-line reason before running it.

### 3 — Bump + tag

`npm version` edits `package.json` (and `package-lock.json`) **and** creates the
matching `vX.Y.Z` git tag in one step — atomic, so the tag always points at the
version-bump commit:

```bash
npm version <patch|minor|major>
```

### 4 — Push the commit and the tag

`--follow-tags` pushes the version-bump commit and its annotated tag together, so
the tag never lands without its commit:

```bash
git push origin main --follow-tags
```

This push to `main` re-triggers the CI / Deploy workflow, which redeploys and
carries the new `__APP_VERSION__` into the build.

### 5 — Watch the deploy, verify the live footer

Wait for the workflow to finish, then confirm the deploy actually shipped:

```bash
gh run watch
```

Then check the live site's footer at **https://eddy.kurtbruns.workers.dev** shows
`v<new version> · <sha>` — the version you just bumped and the short SHA of the
tagged commit (`git rev-parse --short HEAD`). Matching version **and** SHA is the
proof the tagged build is what's live.

### 6 — (Optional) Release notes

If the milestone warrants notes, draft a GitHub release for the new tag:

```bash
gh release create v<version> --generate-notes
```

Publishing the release is a user-facing action — confirm before creating it, and
prefer `--draft` if there's any doubt.
