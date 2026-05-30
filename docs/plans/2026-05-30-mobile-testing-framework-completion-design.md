# Mobile Testing Framework Completion Design

## Goal

Finish the mobile testing-framework migration that started in the 2026-05-25 plans. The target is a cleaner mobile test architecture where migrated React Native UI and route behavior tests use formal `jest-expo` plus React Native Testing Library files (`*.jest.test.{ts,tsx}`), while Vitest remains for pure logic, scripts, guardrails, and explicitly retained adapter contracts.

Out of scope: backend pytest, desktop tests, shared package CI, shared-package renderer-test migration, Postgres integration tests, and web Playwright expansion.

## Current State

- `apps/mobile` already has a formal Jest runner in `apps/mobile/jest.config.cjs`.
- `apps/mobile` keeps experimental route/runtime checks in `apps/mobile/jest.spike.config.cjs`.
- Root `pnpm test:ci` already runs both `pnpm --filter @lumoralingo/mobile test` and `pnpm --filter @lumoralingo/mobile run test:jest`.
- Mobile RNTL infrastructure exists under `apps/mobile/src/test/`.
- Current evidence from the 2026-05-30 review scan: 16 formal mobile Jest files, 19 direct `react-test-renderer` references under `apps/mobile/src`, and 21 broad mobile source matches when including `renderWithAct` and `suppressReactTestRendererDeprecationWarning` helper consumers.

## Completion Criteria

- No mobile source test under `apps/mobile/src` directly or indirectly uses `react-test-renderer`, `renderWithAct`, or `suppressReactTestRendererDeprecationWarning`.
- New and migrated React Native UI behavior tests use RNTL under the formal Jest runner with the `*.jest.test.{ts,tsx}` suffix and Jest APIs.
- Vitest remains for non-RN-runtime tests: pure helpers, scripts, static contracts, style/route guardrails, and explicit adapter-contract tests. Vitest RNTL tests that intentionally remain should import from `@testing-library/react-native/pure`.
- Stable route-module coverage is promoted from spike to formal Jest only when it does not depend on experimental assumptions.
- The local mobile renderer helper is removed after the broad mobile source reference count reaches zero. The direct `react-test-renderer` dependency is removed only if `pnpm --filter @lumoralingo/mobile why react-test-renderer` confirms peer and transitive dependency requirements remain satisfied; otherwise it stays as dependency plumbing but is no longer used by mobile source tests.
- Documentation reflects the final runner boundaries and current migration status.

## Approach

Use a staged migration rather than a one-shot runner cutover.

The low-risk path is to migrate visible UI component tests first, then hook harness tests, then high-risk native reading and virtualized-list tests. Each UI behavior batch should add behavior-equivalent Jest/RNTL coverage before deleting old renderer tests. Tests that protect low-level native adapter contracts should be narrowed into explicit contract tests instead of broad tree traversal, and may remain in Vitest when they are not user-facing RN behavior.

Vitest should not be removed from the mobile package in this phase. It is still useful for scripts, style audits, route audits, pure logic, and some adapter-contract tests. The architectural shift is that migrated React Native user-facing behavior coverage moves to formal Jest/RNTL instead of renderer tree traversal.

## Migration Batches

### Batch 1: Baseline And Inventory

Record the current passing/failing state and classify each renderer-based test as one of:

- User-visible component behavior.
- Hook lifecycle or state behavior.
- Native adapter or virtualization contract.
- Obsolete duplicate coverage.

### Batch 2: Low-Risk UI Components

Migrate small component tests first, such as dictionary modals, loading states, artwork/image behavior, TOC sheets, and nav skeleton/entrance components. These should use visible text, accessibility labels, and RNTL events.

### Batch 3: Hook Harnesses

Replace renderer-based hook harnesses with Jest/RNTL harness components or pure function seams. Keep Vitest only when the test is truly pure logic and does not need React Native rendering.

### Batch 4: Native Reading And Virtualized Lists

Handle native reading renderer, sentence, paragraph, page renderer, article list, and nav source grid tests last. These are higher risk because they may protect virtualization or adapter details. Preserve important contracts, but express behavior through RNTL where possible.

### Batch 5: Route Spike Promotion

Review `apps/mobile/jest-spike/app-routes.jest-spike.test.tsx`. Promote only stable route-module behavior into `apps/mobile/src/navigation/appRoutes.jest.test.tsx`. Keep experimental route/runtime checks in `test:jest-spike`.

### Batch 6: Tooling Cleanup

After `rg 'react-test-renderer|renderWithAct|suppressReactTestRendererDeprecationWarning' apps/mobile/src` returns no references, remove `apps/mobile/src/test/render.tsx` and clean up deprecation-warning suppression helpers. Do not remove the package dependency unless peer-dependency verification proves it is safe.

### Batch 7: Documentation Update

Update `docs/playbooks/frontend-mobile-testing.md` with the final runner boundary, migrated batches, and remaining intentional Vitest scope. Preserve historical 2026-05-25 facts unless appending a dated completion result or creating a new progress note.

## Verification

Run after each migration batch:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile typecheck
```

Run before declaring the migration complete:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest-spike
pnpm --filter @lumoralingo/mobile lint
pnpm test:ci
```

Use `rg 'react-test-renderer|renderWithAct|suppressReactTestRendererDeprecationWarning' apps/mobile/src` as the cleanup gate before deleting the local renderer helper. Dependency removal has a separate peer-dependency verification gate.

## Risks

- Some existing tests assert tree shape rather than behavior. Migrating them blindly could weaken coverage.
- Native reading and virtualized-list tests may need narrow adapter contracts that are not naturally user-visible.
- Jest/RNTL mocks should stay minimal. Shared mocks should only grow when two or more tests need the same stable runtime boundary.

## Non-Goals

- Do not add Maestro to required PR CI in this phase.
- Do not remove mobile Vitest entirely.
- Do not expand backend, desktop, or web testing gates as part of this mobile migration.
- Do not migrate `packages/shared` renderer tests in this mobile-only phase, even though they may still require `react-test-renderer` at the workspace dependency level.
