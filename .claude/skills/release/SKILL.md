---
name: release
description: Release a new version of Eddy by bumping the version number, tagging the commit, pushing, and confirming the new version reached the live site. Runs only when you ask for it.
disable-model-invocation: true
allowed-tools: Read, Bash(git status:*), Bash(git pull:*), Bash(git log:*), Bash(git push:*), Bash(git describe:*), Bash(git rev-parse:*), Bash(npm version:*), Bash(gh run:*), Bash(gh release:*)
---

# Release a new version of Eddy

Eddy is a website, not a package people install, so you don't have to release anything for a change to go live. Every merge to `main` deploys automatically through the CI / Deploy workflow (`.github/workflows/deploy.yml`). A release is a separate, optional step that bumps the version number in `package.json`, tags that commit, and lets the same automatic deploy carry the new number into the footer at the bottom of the app.

Reach for it when you want a clear, named marker for a milestone, not on every deploy. The version number is there for people to read. The git commit SHA, also shown in the footer, is what actually tells you which build is live.

Run this only when someone explicitly asks. Because it pushes to `main`, follow the steps in order and stop to check with the user if anything looks wrong.

## Choosing the version number

Eddy follows [semantic versioning](https://semver.org), where a version reads as `major.minor.patch`. Pick the part to bump from what has shipped since the last release:

- **patch** (`0.1.0` to `0.1.1`) covers bug fixes and internal changes only.
- **minor** (`0.1.0` to `0.2.0`) covers a new feature or a visible improvement.
- **major** (`0.1.0` to `1.0.0`) covers a redesign users would notice, or a change to the saved-drawing format that older files feel.

The app version and the saved-drawing format version are tracked separately. The drawing format carries its own number (`SCHEMA_VERSION` in `src/persistence.ts`), and bumping one never forces you to bump the other. The Releasing and Persistence sections of CLAUDE.md cover this in more detail.

## Steps

### 1. Check the starting point

Make sure it's safe to release:

- You're on `main` with no uncommitted changes (`git status`).
- You have the latest commits (`git pull`).
- The most recent commit passed CI, so the build you're about to tag is already green:

```bash
gh run list --branch main --limit 1
```

If the working tree is dirty, you're not on `main`, or CI is failing or still running, stop and tell the user. Don't tag a broken build.

### 2. Pick the bump

Look at what has landed since the last release, then choose patch, minor, or major:

```bash
git describe --tags --abbrev=0                          # the last release tag
git log $(git describe --tags --abbrev=0)..HEAD --oneline
```

If there are no tags yet, this is the first release, so review `git log --oneline` and pick a number starting from the current `0.1.0`. Say which bump you're making, and why, before you run it.

### 3. Bump and tag

`npm version` updates `package.json` and `package-lock.json` and creates a matching `vX.Y.Z` git tag, all in one commit:

```bash
npm version <patch|minor|major>
```

### 4. Push

`--follow-tags` pushes the commit and its tag together:

```bash
git push origin main --follow-tags
```

This push triggers the deploy workflow again, which rebuilds the site with the new version number.

### 5. Confirm it went live

Wait for the deploy to finish, then check that the new version is actually serving:

```bash
gh run watch
```

Open the live site at https://eddy.kurtbruns.workers.dev and look at the footer. It should read `v<new version> · <sha>`, showing the version you just set alongside the short SHA of the commit you tagged (`git rev-parse --short HEAD`). When both match, the release is live.

### 6. Release notes (optional)

If the milestone is worth writing up, draft notes for the new tag:

```bash
gh release create v<version> --generate-notes
```

Publishing a release is public, so confirm with the user first, and use `--draft` if you're unsure.
