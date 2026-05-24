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

- Added `apps/mobile/jest.spike.config.cjs`, `apps/mobile/src/test/jestSpikeSetup.ts`, and `apps/mobile/jest-spike/*` as a sidecar runner.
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
