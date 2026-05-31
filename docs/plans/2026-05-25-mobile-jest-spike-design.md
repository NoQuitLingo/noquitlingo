# Mobile Jest Spike Design

## Goal

Evaluate whether `jest-expo` is practical for the mobile app without disrupting the current Vitest gate.

## Scope

- Add a sidecar Jest spike configuration for `apps/mobile`.
- Add a `test:jest-spike` script that only runs spike tests.
- Keep `test`, `test:watch`, root `test:ci`, and the existing Vitest mobile suite unchanged.
- Do not migrate existing tests or make Jest required in CI.

## Approach

Use `jest-expo` as the preset and run a tiny representative set:

- A pure TypeScript logic/helper test to verify transforms, aliases, and workspace resolution.
- A lightweight React Native Testing Library component test to verify RN rendering support.
- A minimal Expo Router test if `expo-router/testing-library` is compatible with this stack; otherwise document the blocker instead of broadening mocks.

## Success Criteria

- `pnpm --filter @lumoralingo/mobile run test:jest-spike` runs deterministically.
- The spike clearly records what works and what needs more configuration.
- The existing Vitest command still passes: `pnpm --filter @lumoralingo/mobile test`.
- The project convention remains Vitest-first unless the spike provides enough evidence for a later migration plan.

## Failure Handling

If Jest conflicts with Expo SDK 55, React 19, React Native 0.83, or pnpm resolution, keep the spike small and record the exact blocker. Do not rewrite the central mobile test harness or weaken the existing Vitest suite to make the spike pass.

## Spike Result

- Added `apps/mobile/jest.spike.config.cjs`, `apps/mobile/src/test/jestSetup.ts`, and `apps/mobile/jest-spike/*` as a sidecar runner.
- Installed Expo 55-aligned Jest dependencies: `jest@29`, `jest-expo@55`, and `@types/jest@29`.
- Verified pure route helper, RNTL component rendering, and minimal `expo-router/testing-library` fixture coverage.
- Kept Jest spike files outside `apps/mobile/src/` so the existing Vitest command does not collect them.

Commands run successfully:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest-spike
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile typecheck
```

One setup issue was found and fixed: a `jest.mock` factory that referenced React through a Babel/NativeWind-transformed helper violated Jest's hoist rules. The spike setup now uses a string host-component mock for `expo-image` to avoid external factory references.

## Phase 2 Router Result

- Added `apps/mobile/jest-spike/app-routes.jest-spike.test.tsx` as a more realistic Expo Router spike.
- The test imports the real `app/books/[filename].tsx` route and verifies its dynamic legacy redirect to `/sentence-study` using a fixture destination route.
- This keeps the root layout out of scope while proving `jest-expo` can run a real app route module with Expo Router matching and `Redirect` behavior.

Command run successfully:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest-spike -- --runTestsByPath jest-spike/app-routes.jest-spike.test.tsx
```

## Official Migration Phase 1 Result

- Added `apps/mobile/jest.config.cjs` as the formal Jest runner and kept `apps/mobile/jest.spike.config.cjs` as a narrowed spike config that extends it.
- Added `pnpm --filter @lumoralingo/mobile run test:jest` and `test:vitest`; the existing `test` command still runs Vitest to preserve the current CI gate.
- Added `apps/mobile/src/navigation/routes.jest.test.ts` and `apps/mobile/src/components/nav/NavCards.jest.test.tsx` as representative official-style Jest tests.
- Updated `apps/mobile/vitest.config.ts` to exclude `*.jest.test.{ts,tsx}` so Jest-only globals do not enter the Vitest suite.

Command run successfully:

```powershell
pnpm --filter @lumoralingo/mobile run test:jest
```

## Runner Boundary Decision

- `apps/mobile/jest.config.cjs` is the formal Jest migration runner and only matches `apps/mobile/src/**/*.jest.test.{ts,tsx}`.
- `apps/mobile/jest.spike.config.cjs` remains the opt-in spike runner for `apps/mobile/jest-spike/**/*.test.{ts,tsx}`.
- `test:jest` is safe to evaluate as the future CI candidate without silently requiring spike-only route/runtime experiments; use `test:jest-spike` when those experiments need verification.

## Roadmap Progress 2026-05-25

- Formal `test:jest` is now required in root `pnpm test:ci` and `.github/workflows/frontend-mobile-tests.yml` after the mobile Vitest gate.
- Current formal Jest subset: 12 source test files and 77 tests.
- Current mobile Vitest gate: 118 files and 625 tests after deleting duplicate route/helper and RNTL coverage now owned by Jest.
- Retired duplicate Vitest files: `src/navigation/routes.test.ts`, `src/navigation/routeFiles.test.ts`, `src/utils/mobileRouteMapper.test.ts`, `src/components/nav/NavCards.test.tsx`, `src/components/PlayerBar.test.tsx`, and `src/features/reading/native/ReadingLookupSheet.test.tsx`.
- Migrated legacy renderer coverage: `src/features/podcast/PodcastSeekBar.jest.test.tsx` replaced `src/features/podcast/PodcastSeekBar.test.tsx`.
- At this checkpoint, `test:jest-spike` remained opt-in and passed separately with 4 suites and 4 tests; the real-route spike still stayed out of required CI. See the 2026-05-31 completion result below for the later formal promotion.

## Completion Result 2026-05-31

- The stable real-route spike for `app/books/[filename].tsx` was promoted into the formal Jest runner as `apps/mobile/src/navigation/appRoutes.jest.test.tsx`.
- The duplicate `apps/mobile/jest-spike/app-routes.jest-spike.test.tsx` file was removed after promotion.
- `test:jest-spike` remains opt-in for the remaining experimental route/runtime spike coverage and is still separate from required `test:jest`.
- Formal mobile Jest now covers 29 source test files; mobile source tests no longer import `react-test-renderer`, `renderWithAct`, or renderer-warning suppression helpers.
