# Frontend And Mobile Testing Playbook

This playbook records the Phase 1 testing architecture for Web SPA and Mobile UI/runtime coverage. It starts with the baseline audit from 2026-05-09 and will be expanded as the tooling is added.

## Baseline Audit

Command results from the Task 0 baseline run:

| Command | Status | Notes |
| --- | --- | --- |
| `pnpm --filter @lumoralingo/web test` | PASS | 120 files, 451 tests. |
| `pnpm --filter @lumoralingo/web typecheck` | PASS | `tsc --noEmit`. |
| `pnpm --filter @lumoralingo/web lint` | PASS | Exit 0 with 46 existing warnings. |
| `pnpm --filter @lumoralingo/mobile test` | FAIL | 5 files failed, 10 assertions failed. |
| `pnpm --filter @lumoralingo/mobile typecheck` | PASS | `tsc --noEmit`. |
| `pnpm --filter @lumoralingo/mobile lint` | PASS | Exit 0 with existing style and route warnings. |
| `pnpm --filter @lumoralingo/api test` | PASS | 5 files, 14 tests. |
| `pnpm --filter @lumoralingo/shared test` | PASS | 9 files, 30 tests. |

Mobile test failures observed in the baseline:

| File | Failing Behavior |
| --- | --- |
| `src/lib/authenticatedSse.test.ts` | Access token leaked into the no-token test case. |
| `src/features/auth/login-screen-keyboard.test.tsx` | Login keyboard structure test timed out. |
| `src/features/reading/resume.test.ts` | Initial resume waits for interactions, and rich collocation windows are smaller than expected. |
| `src/features/reading/useReadingTracker.test.tsx` | Saving EPUB progress no longer emits the content progress event. |
| `src/features/reading/native/NativeSentenceStyle.test.ts` | Study phrase highlight padding/border contract changed. |

## Package Script Matrix

| Package | `test` | `typecheck` | `lint` | Phase 1 Status |
| --- | --- | --- | --- | --- |
| root | `turbo test` | `turbo typecheck` | `turbo lint` | Add explicit `test:ci` instead of broad workspace gates. |
| `@lumoralingo/web` | Yes, green | Yes, green | Yes, green with warnings | Required PR gate once behavior tests are added. |
| `@lumoralingo/mobile` | Yes, red | Yes, green | Yes, green with warnings | Required only after Task 1 makes tests green. |
| `@lumoralingo/desktop` | Smoke/e2e only | Yes | Yes | Keep separate from browser SPA Playwright coverage. |
| `@lumoralingo/backend` | No JS test | No | Yes | Out of JS Phase 1 test gate. |
| `@lumoralingo/api` | Yes, green | Yes | No | Eligible for explicit Phase 1 JS package test gate. |
| `@lumoralingo/shared` | Yes, green | No | No | Eligible for explicit Phase 1 JS package test gate. |
| `@lumoralingo/store` | No | No | No | Out of Phase 1 gate because no stable scripts exist. |
| `@lumoralingo/ui-tokens` | No | No | `lint` maps to typecheck | Out of Phase 1 gate unless design-token work touches it. |

## Phase 1 Gate Matrix

| Package | Required PR Gate | Condition |
| --- | --- | --- |
| `@lumoralingo/web` | `test`, `test:ui`, `typecheck`, `lint`, later Playwright smoke | Required once local green. |
| `@lumoralingo/mobile` | `test`, `typecheck`, `lint` | `test` requires Task 1 green or formal quarantine. |
| `@lumoralingo/api` | `test` | Required if root CI script intentionally includes shared JS package tests. |
| `@lumoralingo/shared` | `test` | Required if root CI script intentionally includes shared JS package tests. |
| `@lumoralingo/desktop` | Existing smoke/e2e | Separate desktop workflow or Phase 1.5. |
| `@lumoralingo/store` | None | No scripts to enforce in Phase 1. |
| `@lumoralingo/ui-tokens` | None | No test/typecheck scripts; `lint` is design-token specific. |

## Mobile RNTL Behavior Tests

Mobile behavior tests use React Native Testing Library through `@testing-library/react-native/pure` so Vitest remains explicit about imported globals and cleanup behavior.

Global mobile behavior-test infrastructure lives in `apps/mobile/vitest.config.ts` and `apps/mobile/src/test/`:

| Concern | Location | Rule |
| --- | --- | --- |
| React Native host components | `src/test/reactNativeTestingMocks.tsx` | Centralize minimal host component shims used by RNTL and mobile component imports. |
| Vite imports of native modules | `vitest.config.ts` aliases | Alias `react-native` and `react-native-safe-area-context` to shared mocks so app TSX can load in Node. |
| RNTL CommonJS internals | `src/test/setupRntl.ts` | Patch Node CJS loading for RNTL's internal `require("react-native")` path; Vite aliases do not intercept those native requires. |
| Shared providers | `src/test/renderWithProviders.tsx` | Add only wrappers required by representative behavior tests; currently safe-area metrics. |

Keep screen-specific dependencies local to each behavior test unless multiple tests need the same runtime boundary. Expo Router, store selectors, auth runtime helpers, and SSE cache behavior should usually be local `vi.mock` calls so each screen states its own navigation and data contract. Add shared helpers for AsyncStorage, Reanimated/Gesture Handler, or Expo native modules only when at least two behavior tests need the same stable shim.
