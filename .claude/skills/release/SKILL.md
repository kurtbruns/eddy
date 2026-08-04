---
name: release
description: Release a new version of Eddy by bumping the version number, landing it on main through a pull request, tagging the deployed commit, and confirming the new version reached the live site. Runs only when you ask for it.
disable-model-invocation: true
allowed-tools: Read, Bash(git status:*), Bash(git pull:*), Bash(git fetch:*), Bash(git log:*), Bash(git switch:*), Bash(git checkout:*), Bash(git commit:*), Bash(git push:*), Bash(git tag:*), Bash(git describe:*), Bash(git rev-parse:*), Bash(npm version:*), Bash(gh pr create:*), Bash(gh pr checks:*), Bash(gh pr merge:*), Bash(gh run:*), Bash(gh release:*)
---

# Release a new version of Eddy

Eddy is a website, not a package people install, so you don't have to release anything for a change to go live. Every merge to `main` deploys automatically through the CI / Deploy workflow (`.github/workflows/deploy.yml`). A release is a separate, optional step that bumps the version number in `package.json`, lands it on `main` like every other change — through a pull request — tags the deployed commit, and lets the same automatic deploy carry the new number into the footer at the bottom of the app.

Reach for it when you want a clear, named marker for a milestone, not on every deploy. The version number is there for people to read. The git commit SHA, also shown in the footer, is what actually tells you which build is live.

Run this only when someone explicitly asks. Because it deploys to production, follow the steps in order and stop to check with the user if anything looks wrong.

## Why a pull request

`main` is protected by a repository ruleset: changes must arrive through a PR that passes the `check` job, and direct pushes are rejected. So the version bump lands the same way every other change does — on a branch, through a PR. This matters for **when you tag**: a squash-merge creates a *new* commit on `main`, so the tag has to be applied to that merged commit *after* the merge, not to the local bump commit. Tagging before the merge (what a plain `npm version` does) would leave the tag stranded on a commit that never reaches `main`. Bump the files first, tag last.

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

### 3. Bump the version on a release branch

Bump `package.json` and `package-lock.json` **without** committing or tagging (`--no-git-tag-version`), then commit the change on a fresh branch. Tagging is deliberately deferred to step 5, once the real `main` commit exists.

```bash
git switch -c release/vX.Y.Z
npm version <patch|minor|major> --no-git-tag-version
git commit -am "Release vX.Y.Z"
git push -u origin release/vX.Y.Z
```

### 4. Open the PR and merge it

Open the PR, wait for the `check` job to pass, then squash-merge. The merge is a push to `main`, so it triggers the deploy workflow that rebuilds the site with the new version number.

```bash
gh pr create --base main --head release/vX.Y.Z --title "Release vX.Y.Z" --fill
gh pr checks --watch
gh pr merge --squash --delete-branch
```

Merging deploys to production, so confirm with the user before this step.

### 5. Tag the deployed commit

Sync `main` to the squash-merge commit, then tag *that* commit — the one that is actually building and deploying — so the tag's SHA matches the footer's SHA:

```bash
git checkout main
git pull
git tag vX.Y.Z
git push origin vX.Y.Z
```

### 6. Confirm it went live

Wait for the deploy to finish, then check that the new version is actually serving:

```bash
gh run watch
```

Open the live site at https://eddy.kurtbruns.workers.dev and look at the footer. It should read `v<new version> · <sha>`, showing the version you just set alongside the short SHA of the commit you tagged (`git rev-parse --short HEAD`). When both match, the release is live.

### 7. Release notes

A **minor** or **major** release marks a user-visible milestone, so it gets written notes. Draft them as part of the release, not as an afterthought. A **patch** is bug fixes and internal changes only, so notes there are optional; skip them unless a fix is worth calling out.

Start from the auto-generated changelog, which lists the merged PRs since the last tag, then rewrite it into something a reader gets value from:

```bash
gh release create vX.Y.Z --generate-notes
```

To hand-write the notes instead of, or on top of, the generated list, pass `--notes` with your own text or `--notes-file` to read from a file.

**Style.** Release notes are technical documents that people scan to answer "what is in this version?" Write for that reader:

- **Clear, concise, well-written prose.** Plain and factual beats marketing. Say what changed and why it matters, and stop there.
- **No em-dashes.** Use commas, parentheses, or separate sentences instead.
- **Lead with the change, not the plumbing.** Describe what a user can now do, not a list of PR titles.
- **Default to a concise changelog:** a one-line intro that names the release, then a tight bullet list, each bullet leading with the user-facing change. Group the bullets under subheadings only once the list is long enough to need signposting; a short release does not.

Publishing a release is public, so confirm the wording with the user first, and use `--draft` if you want them to review it on GitHub before it goes live.
