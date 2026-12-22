# Contributing

**No PR reaches `main` without a green `ci / checks`.**

- Never push to `main` directly. Open a PR; `.github/workflows/ci.yml` runs the check `ci / checks` on every PR into `main` (and `next`), and on every push to `main` and `next`: `tsc`, `eslint src`, `npm test`, `vite build`, `npm run test:build`, and the DB tests picked by the changed files (`scripts/ci-select-tests.mjs`).
- Every PR description includes the tail of a local `npm run build`.
- A migration needs its number checked on `main` and on open PRs, and is applied with the **Migrate database** workflow before the deploy.
- `release.yml` is manual only (`workflow_dispatch`) until the CTO re-enables its schedule. It opens or updates a PR `next` → `main` titled "Release <date>" with `RELEASE_TOKEN` (needs `pull-requests:write` and `contents:read`, no bypass); it never pushes to `main` and never merges. A person merges that PR once `ci / checks` is green on it.

## Owner step (GitHub settings, not code)

Create a ruleset on `main`:

1. Require a pull request before merging.
2. Require the status check **`ci / checks`** (branch must be up to date is optional).
3. Block direct pushes and force pushes.
4. **No bypass actors**, bots included.

Rollback of the CI change: revert `.github/workflows/ci.yml`.
