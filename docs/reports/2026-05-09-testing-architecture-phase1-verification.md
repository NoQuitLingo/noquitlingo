# Testing Architecture Phase 1 Verification Report

Date: 2026-05-09

## Summary

Phase 1 established the Web/Mobile test architecture chain: Vitest logic tests, Web Testing Library behavior tests, React Native Testing Library behavior tests, Playwright Web smoke tests, Maestro Mobile smoke tests, CI wiring, and maintenance documentation.

Current status: Phase 1 is complete. The only observed blocker during final verification was a resource-constrained Android emulator causing Maestro to launch into an unrendered app state. After increasing emulator resources, the Maestro smoke passed twice locally.

## Verification Matrix

| Command | Status | Duration | Environment | Known warnings | Known flakes | Owner | Next action |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `pnpm --filter @lumoralingo/web test` | pass | 23.69s reported by Vitest | Windows local workspace, run through `pnpm test:ci` | Test stdout/stderr from log bridge tests is expected. | None observed. | Frontend testing owner | Keep as required PR gate. |
| `pnpm --filter @lumoralingo/web test:ui` | pass | 5.91s reported by Vitest | Windows local workspace, run through `pnpm test:ci` | None observed. | None observed. | Frontend testing owner | Expand targeted behavior coverage in Phase 2. |
| `pnpm --filter @lumoralingo/mobile test` | pass | 15.46s reported by Vitest | Windows local workspace, run through `pnpm test:ci` | RNTL still emits React `react-test-renderer` deprecation warnings internally; existing legacy tests also emit that warning. | None observed in the fresh run. | Mobile testing owner | Keep as required PR gate; do not add direct `react-test-renderer` behavior tests. |
| `pnpm --filter @lumoralingo/api test` | pass | 2.20s reported by Vitest | Windows local workspace, standalone command | None observed. | None observed. | API package owner | Keep available for focused package validation; do not add to `pnpm test:ci` without an explicit gate decision. |
| `pnpm --filter @lumoralingo/shared test` | pass | 2.72s reported by Vitest | Windows local workspace, standalone command | None observed. | None observed. | Shared package owner | Keep available for focused package validation; do not add to `pnpm test:ci` without an explicit gate decision. |
| `pnpm --filter @lumoralingo/web typecheck` | pass | Not separately timed | Windows local workspace, run through `pnpm test:ci` | None observed. | None observed. | Frontend testing owner | Keep as required PR gate. |
| `pnpm --filter @lumoralingo/mobile typecheck` | pass | Not separately timed | Windows local workspace, run through `pnpm test:ci` | None observed. | None observed. | Mobile testing owner | Keep as required PR gate. |
| `pnpm --filter @lumoralingo/web lint` | pass | Not separately timed | Windows local workspace, run through `pnpm test:ci` | 46 existing warnings, 0 errors. Semantic color guard passed. Content asset URL guard passed. | None observed. | Frontend testing owner | Keep as required PR gate; reduce warnings opportunistically when touching related files. |
| `pnpm --filter @lumoralingo/mobile lint` | pass | Not separately timed | Windows local workspace, run through `pnpm test:ci` | Style audit and route audit report existing warnings, strict checks passed. | None observed. | Mobile testing owner | Keep as required PR gate; reduce route/style warnings in feature work. |
| `pnpm --filter @lumoralingo/web test:e2e` | pass | 8.2s reported by Playwright | Windows local workspace, Chromium | None observed. | None observed. | Frontend runtime testing owner | Keep in CI; preserve explicit route mocks and unhandled `/api/**` failure behavior. |
| `pnpm --filter @lumoralingo/mobile test:e2e` | pass after emulator resource increase | Not captured in final user run | Android emulator with Maestro 2.5.1 and native app id `com.lumoralingo.practice` | Earlier low-resource run showed blank app hierarchy or launcher focus instead of app text. | Emulator resource starvation can cause false failures. | Mobile runtime testing owner | Keep manual/nightly only; document emulator resource requirements before expanding flows. |
| `pnpm test:ci` | pass | Not separately timed; includes Web/Mobile tests, typechecks, and lints | Windows local workspace | Inherits Web lint warnings, Mobile style/route warnings, and RNTL deprecation warnings. | None observed in the fresh run. | Testing architecture owner | Keep as local fast gate and PR workflow mirror. |

## Maestro Notes

Maestro was verified with CLI version `2.5.1`. A fresh run initially failed with the assertion text not visible. Evidence showed the device could launch `com.lumoralingo.practice/.MainActivity`, but the app hierarchy exposed only an empty Compose view under constrained emulator resources.

After increasing emulator resources, the user ran the same smoke command twice and both runs passed. Treat the Phase 1 Maestro flow as valid, but keep it out of required PR gates until CI has stable device/native build provisioning.

## Phase 1 Completion Evidence

- Web behavior tests exist under `apps/web/src/**/*.behavior.test.{ts,tsx}` and are exercised by `pnpm --filter @lumoralingo/web test:ui`.
- Mobile RNTL behavior tests exist under `apps/mobile/src/**/*.behavior.test.{ts,tsx}` and are exercised by `pnpm --filter @lumoralingo/mobile test`.
- Playwright smoke tests exist under `apps/web/e2e/` and pass locally.
- Maestro smoke tests exist under `apps/mobile/maestro/` and pass on a sufficiently provisioned emulator.
- `.github/workflows/frontend-mobile-tests.yml` runs explicit Web/Mobile package commands and Playwright smoke on pull requests and pushes to `dev`.
- `docs/playbooks/frontend-mobile-testing.md` documents layer selection, commands, mock policy, migration policy, quarantine rules, CI policy, and Electron coverage boundaries.
- `AGENTS.md` records the stable testing architecture memory for future agents.

## Open Follow-Ups

- Verify in GitHub branch protection or rulesets whether `Frontend Mobile Tests / frontend-mobile-fast` is actually required for protected branches. Workflow YAML alone does not enforce required status checks.
- Decide whether Playwright should also upload `apps/web/test-results/` in addition to `apps/web/playwright-report/`.
- Keep Maestro manual/nightly until native build and emulator provisioning are stable in CI.
- Use Phase 2 to add targeted coverage for high-risk flows rather than broad coverage-count expansion.
