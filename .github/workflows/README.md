# Deploying Eddy

Eddy deploys to [Cloudflare Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/)
on every push to `main`: [deploy.yml](deploy.yml) builds the Vite app and
publishes `./dist`. This guide covers the one-time setup behind that — the
credentials can't live in the repo, so they're yours to add.

## The workflow

One file, [deploy.yml](deploy.yml), with two jobs:

- **check** — every push and PR to `main`: `npm ci` + `npm run build`. Proves
  the build compiles before anything merges. No secrets, so it runs on forks
  and any branch. (A Biome `npm run check` step slots in here once Biome is set
  up.)
- **deploy** — push to `main` only, after **check** passes: `npm run build`,
  then `wrangler deploy` via [`cloudflare/wrangler-action`](https://github.com/cloudflare/wrangler-action).
  Pure static-asset upload — no server code, no migrations.

The build stamp (`__GIT_SHA__`, surfaced in the sidebar footer) resolves from
the checked-out git history; `fetch-depth: 0` guarantees a real SHA, and the
`GIT_SHA` env is a belt-and-suspenders fallback for shallow clones.

## 1. Create a scoped API token

In the Cloudflare dashboard, under **My Profile → API Tokens**, create a custom
token scoped to this account only:

- **eddy-ci-deploy** — permissions: **Workers Scripts: Edit** and
  **Account Settings: Read**.

That's the minimum for a static-assets deploy: no D1, no Workers Routes (no
custom domain — we ship to the free `*.workers.dev` subdomain), no zone access.

## 2. Configure the GitHub environment

Under **Settings → Environments**, create an environment named **production**
and:

- **Restrict deployment branches to `main`** (Deployment branches → Selected
  branches → add `main`).
- Add two **Environment secrets**:
  - `CLOUDFLARE_API_TOKEN` — the `eddy-ci-deploy` token from step 1.
  - `CLOUDFLARE_ACCOUNT_ID` — from `npx wrangler whoami`, or any Workers
    dashboard URL.

Environment secrets are readable only by the `deploy` job running on `main`,
unlike repository secrets which any branch's workflow can read. The
branch restriction plus the `if:` guard in the workflow mean the token is
unreachable from a PR or a fork.

## 3. Deploy

Push to `main` (merge a PR). **check** runs, then **deploy** builds and
publishes. Watch it live with:

```bash
npx wrangler tail
```

The site updates at `https://eddy.<account>.workers.dev`. You can also trigger a
manual run from the **Actions** tab (the workflow's `workflow_dispatch`).

## Rotating the token

Recreate `eddy-ci-deploy` in the Cloudflare dashboard, update
`CLOUDFLARE_API_TOKEN` in the **production** environment, and re-run the latest
deploy to confirm.
