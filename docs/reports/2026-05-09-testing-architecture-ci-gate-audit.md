# Testing Architecture CI Gate Audit

Date: 2026-05-09

## Summary

Local workflow configuration for the frontend/mobile gate is present and matches the Phase 2 target, but GitHub branch-protection and ruleset verification could not be completed through the API in this repository state.

Required status check status: unknown.

## Local Workflow Evidence

Workflow file: `.github/workflows/frontend-mobile-tests.yml`

Workflow name: `Frontend Mobile Tests`

Job name: `frontend-mobile-fast`

Triggers:

- `pull_request`
- `push` to `dev`

Gate commands:

- `pnpm --filter @lumoralingo/web test`
- `pnpm --filter @lumoralingo/web test:ui`
- `pnpm --filter @lumoralingo/mobile test`
- `pnpm --filter @lumoralingo/web typecheck`
- `pnpm --filter @lumoralingo/mobile typecheck`
- `pnpm --filter @lumoralingo/web lint`
- `pnpm --filter @lumoralingo/mobile lint`
- `pnpm --filter @lumoralingo/web test:e2e`

## GitHub API Evidence

Repository metadata from `gh repo view AHGGG/lumoralingo --json nameWithOwner,visibility,defaultBranchRef`:

- Repository: `AHGGG/lumoralingo`
- Visibility: `PRIVATE`
- Default branch: `main`

GitHub CLI authentication was available for account `AHGGG` with `repo` scope.

Branch protection query attempted:

```powershell
gh api repos/AHGGG/lumoralingo/branches/dev/protection
```

Result:

```text
HTTP 403: Upgrade to GitHub Pro or make this repository public to enable this feature.
```

Ruleset query attempted:

```powershell
gh api repos/AHGGG/lumoralingo/rulesets
```

Result:

```text
HTTP 403: Upgrade to GitHub Pro or make this repository public to enable this feature.
```

Workflow registration query attempted:

```powershell
gh api repos/AHGGG/lumoralingo/actions/workflows/frontend-mobile-tests.yml
```

Result:

```text
HTTP 404: Not Found
```

The repository workflow list from GitHub did not include `.github/workflows/frontend-mobile-tests.yml`. Since the default branch is `main` and the current local branch is `dev` ahead of origin, this likely means the workflow file is not yet present on GitHub's default branch. Pull request required-check enforcement should be verified again after the workflow file is pushed and present where GitHub can register it.

## Required Follow-Up

- Push or merge the workflow file so GitHub registers `Frontend Mobile Tests`.
- Verify branch protection or rulesets in the GitHub UI if the API remains unavailable for this private repository.
- Mark `Frontend Mobile Tests / frontend-mobile-fast` as a required status check for the protected branch once it appears in the available checks list.
