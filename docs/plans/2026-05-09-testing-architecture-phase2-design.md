# Testing Architecture Phase 2 Design

Status: proposed next-phase design after Phase 1 verification.

## Goal

Make the Phase 1 testing architecture continuously useful by hardening gates, documenting real verification evidence, expanding high-value behavior coverage, inventorying legacy UI tests, and auditing desktop runtime coverage without turning Phase 2 into a broad test rewrite.

## Current Context

Phase 1 established the testing chain:

- Web logic/contract tests through Vitest.
- Web behavior tests through Testing Library and `apps/web/vitest.ui.config.ts`.
- Mobile behavior tests through React Native Testing Library and the shared `apps/mobile/src/test/` helpers.
- Web runtime smoke through Playwright in `apps/web/e2e/`.
- Mobile runtime smoke through Maestro in `apps/mobile/maestro/`.
- A frontend/mobile GitHub Actions workflow and root `pnpm test:ci` gate.
- A testing playbook and agent memory for long-term maintenance.

Phase 1 verification is green after accounting for the Maestro emulator resource issue. Maestro should still remain manual or nightly until CI device provisioning is stable.

## Non-Goals

- Do not rewrite all legacy UI tests in one pass.
- Do not chase line or branch coverage percentages.
- Do not move all Web tests into jsdom.
- Do not make Maestro a required PR gate in Phase 2.
- Do not merge Electron desktop runtime testing into Web SPA Playwright coverage.
- Do not expand `renderWithProviders` into a large implicit global mock system.
- Do not add `@lumoralingo/api` or `@lumoralingo/shared` to `pnpm test:ci` without an explicit gate decision.

## Phase Structure

### Phase 2A: Verification And Gate Hardening

Capture the Phase 1 verification state in a report, verify the GitHub required status check configuration, and preserve the intended gate boundary.

Required PR gate target:

- `pnpm --filter @lumoralingo/web test`
- `pnpm --filter @lumoralingo/web test:ui`
- `pnpm --filter @lumoralingo/mobile test`
- `pnpm --filter @lumoralingo/web typecheck`
- `pnpm --filter @lumoralingo/mobile typecheck`
- `pnpm --filter @lumoralingo/web lint`
- `pnpm --filter @lumoralingo/mobile lint`
- `pnpm --filter @lumoralingo/web test:e2e`

Maestro remains manual or nightly. Desktop remains in existing desktop workflows and commands.

### Phase 2B: Targeted Coverage Expansion

Add behavior coverage where it catches likely regressions. Prefer a small number of meaningful tests over broad snapshots.

Web priorities:

- Login behavior: validation/error state, loading or disabled state, duplicate-submit protection.
- Nav shell behavior: authenticated empty state, loaded continue state, protected-route redirect behavior if the current architecture supports it without full e2e.
- Reading behavior: lookup entry, marker action, progress-related user action.
- Playwright smoke: add one reading-entry smoke if route mocks can stay explicit and realistic.

Mobile priorities:

- Login behavior: error state and loading or disabled state.
- Tab/nav behavior: primary tab shell or entry surface visible and actionable.
- Reading behavior: lookup or marker entry visible and actionable.
- Avoid new Maestro flows until the current launch smoke has stable documented emulator requirements.

### Phase 2C: Legacy UI Test Migration Inventory

Inventory legacy implementation-detail UI tests and classify them before migrating. Keep guard tests that enforce architecture or structural contracts. Replace user-behavior assertions when touching those areas.

Migration rule:

- If a touched UI area only has `renderToString`, source-string checks, or direct `react-test-renderer` tree assertions, add one user-facing behavior test in the appropriate layer before weakening the old test.
- If the old test protects a real guardrail, keep it and label the guard intent.
- If the old test duplicates behavior now covered by Testing Library, RNTL, Playwright, or Maestro, remove or downgrade it during feature work.
- Do not add new direct `react-test-renderer` tree/props tests for UI behavior.

### Electron Phase 1.5: Desktop Runtime Gap Audit

Desktop already has runtime coverage. `apps/desktop/scripts/e2e-runtime.mjs` covers Electron launch, preload bridge availability, runtime info, settings IPC, task IPC, file IPC, deep-link navigation, and clean close. `apps/desktop/scripts/smoke-test.mjs` covers preview URL loading.

Phase 1.5 should audit gaps before adding tests:

- Whether managed/sidecar backend and dictionary readiness are covered outside packaging.
- Whether diagnostics page behavior is covered on backend/web boot failure.
- Whether desktop CI uploads enough logs/artifacts on failure.
- Whether desktop smoke/e2e should run on PR, nightly, or manual only.
- Whether the sidecar build path needs a lighter health test separate from full packaging.

## Test Data And Mock Strategy

Playwright should keep explicit route mocks and fail unexpected `/api/**` calls. The near-term PR strategy should stay route-mock based for speed and stability.

Use a hybrid long-term strategy:

- PR: route-mocked smoke tests for `/login`, `/nav`, and a small number of high-value entries.
- Nightly/manual: optional seeded backend smoke only after setup is deterministic.

Do not use blanket `{}` responses for `/api/**`. If a new bootstrap request appears, add the smallest realistic response that lets the route reach the intended state.

## RNTL Helper Policy

`renderWithProviders` should stay small. Shared helpers may own safe-area wrappers, minimal React Native host mocks, and native module shims that are reused by multiple tests.

Keep these local unless reused by multiple tests:

- Expo Router behavior.
- Auth/store selectors.
- Account runtime setup.
- Feature API responses.
- Scenario-specific native module state.

This keeps each behavior test explicit about the runtime contract it is exercising.

## Quarantine Policy

No required frontend/mobile test may be skipped or quarantined silently. Any quarantine must record:

- Test file.
- Exact failing command.
- Failure mode.
- First seen date.
- Owner.
- Reason.
- Target removal date.
- Removal criteria.

Required gates must not be made optional without recording the same metadata.

## Success Criteria

Phase 2 is successful when:

- Phase 1 verification evidence is recorded and includes Maestro environment notes.
- Required PR gate status is verified through GitHub branch protection or rulesets.
- Playwright failure artifacts are sufficient for debugging.
- Web has targeted behavior coverage for login, nav, and reading.
- Mobile has targeted RNTL coverage for login, tab/nav or reading entry, and one additional high-risk reading interaction.
- Legacy UI tests are inventoried and classified by migration target.
- Desktop Phase 1.5 gap audit documents what existing desktop smoke/e2e already covers and what remains.
