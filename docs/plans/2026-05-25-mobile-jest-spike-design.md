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
