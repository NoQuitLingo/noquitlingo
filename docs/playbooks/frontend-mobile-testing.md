# Frontend And Mobile Testing Playbook

This playbook records the Phase 1 testing architecture for Web SPA and Mobile UI/runtime coverage. It defines which test layer to use, how to run the gates, and how to migrate old implementation-detail tests safely.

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

Current Phase 1 status after the stabilization work:

| Area | Status | Command |
| --- | --- | --- |
| Web logic/contract tests | Required and green | `pnpm --filter @lumoralingo/web test` |
| Web behavior tests | Required and green | `pnpm --filter @lumoralingo/web test:ui` |
| Web smoke e2e | Required in CI after local Playwright install | `pnpm --filter @lumoralingo/web test:e2e` |
| Mobile Vitest logic/behavior tests | Required and green | `pnpm --filter @lumoralingo/mobile test` |
| Mobile Jest migration tests | Required and green | `pnpm --filter @lumoralingo/mobile run test:jest` |
| Mobile smoke e2e | Manual/nightly only | `pnpm --filter @lumoralingo/mobile test:e2e` |

## Package Script Matrix

| Package | `test` | `typecheck` | `lint` | Phase 1 Status |
| --- | --- | --- | --- | --- |
| root | `turbo test` plus explicit `test:ci` | `turbo typecheck` | `turbo lint` | Use explicit `test:ci` for Phase 1 Web/Mobile gates. |
| `@lumoralingo/web` | Yes, green | Yes, green | Yes, green with warnings | Required PR gate. |
| `@lumoralingo/mobile` | `test` and `test:jest`, green | Yes, green | Yes, green with warnings | Required PR gate. |
| `@lumoralingo/desktop` | Smoke/e2e only | Yes | Yes | Keep separate from browser SPA Playwright coverage. |
| `@lumoralingo/backend` | No JS test | No | Yes | Out of JS Phase 1 test gate. |
| `@lumoralingo/api` | Yes, green | Yes | No | Eligible for explicit Phase 1 JS package test gate. |
| `@lumoralingo/shared` | Yes, green | No | No | Eligible for explicit Phase 1 JS package test gate. |
| `@lumoralingo/store` | No | No | No | Out of Phase 1 gate because no stable scripts exist. |
| `@lumoralingo/ui-tokens` | No | No | `lint` maps to typecheck | Out of Phase 1 gate unless design-token work touches it. |

## Phase 1 Gate Matrix

| Package | Required PR Gate | Condition |
| --- | --- | --- |
| `@lumoralingo/web` | `test`, `test:ui`, `test:e2e`, `typecheck`, `lint` | Required once local green. |
| `@lumoralingo/mobile` | `test`, `test:jest`, `typecheck`, `lint` | Required now that mobile Vitest and formal Jest are green. |
| `@lumoralingo/api` | `test` | Required if root CI script intentionally includes shared JS package tests. |
| `@lumoralingo/shared` | `test` | Required if root CI script intentionally includes shared JS package tests. |
| `@lumoralingo/desktop` | Existing smoke/e2e | Separate desktop workflow or Phase 1.5. |
| `@lumoralingo/store` | None | No scripts to enforce in Phase 1. |
| `@lumoralingo/ui-tokens` | None | No test/typecheck scripts; `lint` is design-token specific. |

## Mobile RNTL Behavior Tests

Mobile behavior and contract tests now use two required runners. Formal Jest/RNTL owns migrated user-facing React Native UI and route behavior through `pnpm --filter @lumoralingo/mobile run test:jest`. Vitest remains required through `pnpm --filter @lumoralingo/mobile test` for pure logic, scripts, style/route guardrails, and explicitly retained adapter-contract tests. The `test:jest` command runs only `apps/mobile/src/**/*.jest.test.{ts,tsx}` and must not include `apps/mobile/jest-spike/*` tests.

Jest-only migrated tests use the suffix `*.jest.test.{ts,tsx}` and import RNTL from `@testing-library/react-native`. Existing Vitest RNTL/adapter tests continue to import from `@testing-library/react-native/pure`, because the Vitest setup patches RNTL's CommonJS `react-native` require path. `apps/mobile/vitest.config.ts` excludes Jest-only files so `vitest run src scripts` does not collect Jest globals. `react-test-renderer`, `renderWithAct`, and renderer-warning suppression helpers are no longer part of the mobile source-test stack; the package dependency remains only for RNTL/jest-expo peer and tooling resolution.

`apps/mobile/test:jest-spike` remains an opt-in evaluation command for `jest-expo` route/runtime experiments. Spike files live under `apps/mobile/jest-spike/` and stay separate from the formal `test:jest` subset unless an explicit combined local command is added.

Global mobile behavior-test infrastructure lives in `apps/mobile/vitest.config.ts` and `apps/mobile/src/test/`:

| Concern | Location | Rule |
| --- | --- | --- |
| React Native host components | `src/test/reactNativeTestingMocks.tsx` | Centralize minimal host component shims used by RNTL and mobile component imports. |
| Vite imports of native modules | `vitest.config.ts` aliases | Alias `react-native` and `react-native-safe-area-context` to shared mocks so app TSX can load in Node. |
| RNTL CommonJS internals | `src/test/setupRntl.ts` | Patch Node CJS loading for RNTL's internal `require("react-native")` path; Vite aliases do not intercept those native requires. |
| Shared providers | `src/test/renderWithProviders.tsx` | Add only wrappers required by representative behavior tests; currently safe-area metrics. |
| Jest official runner | `jest.config.cjs`, `src/test/jestSetup.ts` | Use `jest-expo`, official RNTL imports, and `jest.*` mocks for migrated `*.jest.test` files. |

The shared RN mock should stay minimal and deterministic. It may cover common host components and safe no-op RN APIs such as `FlatList`, `Image`, `InteractionManager`, `useWindowDimensions`, `Keyboard`, `Alert`, `BackHandler`, `Linking`, `NativeModules`, and `StyleSheet` helpers. Tests that assert calls must still provide runner-local `vi.fn()` or `jest.fn()` mocks for that dependency instead of relying on the central no-op shim.

Keep screen-specific dependencies local to each behavior test unless multiple tests need the same runtime boundary. Expo Router, store selectors, auth runtime helpers, and SSE cache behavior should usually be local `vi.mock` or `jest.mock` calls so each screen states its own navigation and data contract. Add shared helpers for AsyncStorage, Reanimated/Gesture Handler, or Expo native modules only when at least two behavior tests need the same stable shim.

## Layer Decision Table

| Change Type | Primary Test Layer | Tool | Notes |
| --- | --- | --- | --- |
| Pure logic, formatting, reducers, route builders, URL helpers | Logic/contract unit test | Vitest or Jest migration subset | Keep existing coverage in the default Vitest `test` script until the Jest equivalent is required by CI. |
| Web component behavior visible to users | DOM behavior test | Testing Library plus Vitest jsdom | Use `*.behavior.test.{ts,tsx}` and `pnpm --filter @lumoralingo/web test:ui`. |
| Mobile screen/component behavior visible to users | RN behavior test | React Native Testing Library plus formal Jest | Use RNTL queries/events in `*.jest.test.{ts,tsx}` for migrated user-facing UI and route behavior. Do not add direct `react-test-renderer` tree assertions for behavior. |
| Mobile navigation route helper or backend route mapping | Route contract smoke | Vitest filesystem/contract test | Keep this at route-file/helper level. Do not mount the full Expo Router root layout for smoke coverage. |
| Mobile Jest migration feasibility | Sidecar spike | `jest-expo` | Optional only: `pnpm --filter @lumoralingo/mobile run test:jest-spike`. Keep spike coverage for experimental route/runtime checks; promote stable route cases into `apps/mobile/src/**/*.jest.test.{ts,tsx}`. |
| Browser SPA boot, route bootstrap, auth shell smoke | Runtime smoke test | Playwright | Mock backend routes explicitly and fail unexpected `/api/**` calls. |
| Native app launch and first-screen smoke | Runtime smoke test | Maestro | Manual/nightly first phase; requires prepared native build or device. |
| Electron shell, preload, IPC, desktop sidecars | Desktop smoke/e2e | Existing desktop scripts | Web Playwright does not replace Electron coverage. |

## Commands

Local fast gate:

```powershell
pnpm test:ci
```

Focused Web commands:

```powershell
pnpm --filter @lumoralingo/web test
pnpm --filter @lumoralingo/web test:ui
pnpm --filter @lumoralingo/web test:e2e
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/web lint
```

Focused Mobile commands:

```powershell
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile run test:vitest
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile run test:jest-spike
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile lint
pnpm --filter @lumoralingo/mobile test:e2e
pnpm --filter @lumoralingo/mobile test:e2e:smoke
pnpm --filter @lumoralingo/mobile test:e2e:reading
```

Run `pnpm --filter @lumoralingo/web exec playwright install chromium` before the first local Playwright run if the browser is missing. Maestro is installed outside pnpm and is documented in `apps/mobile/maestro/README.md`.

## Web Behavior Tests

Web behavior tests live under `apps/web/src/**` with the suffix `*.behavior.test.{ts,tsx}`. They run through `apps/web/vitest.ui.config.ts`, use jsdom, and load `apps/web/src/test/setup.ts` for Testing Library matchers.

At least one first-phase Web behavior test must use `userEvent` or a real DOM event. Static render plus `getByText` is acceptable for a narrow smoke of a presentational state, but it is not enough to represent Web UI behavior coverage.

Good Web behavior tests assert visible outcomes and accessible controls:

```tsx
render(<LoginPage />);
await userEvent.type(screen.getByLabelText(/email/i), "reader@test.com");
await userEvent.type(screen.getByLabelText(/password/i), "secret123");
await userEvent.click(screen.getByRole("button", { name: /sign in/i }));
expect(login).toHaveBeenCalledWith("reader@test.com", "secret123");
```

Keep the default Web Vitest suite Node-oriented. `apps/web/vitest.config.ts` intentionally excludes behavior tests and `e2e/**`.

`apps/web/tsconfig.eslint.json` is the ESLint-only TypeScript project for `src`, root test configs, and Playwright e2e files. Do not broaden `apps/web/tsconfig.json` just to satisfy ESLint parser-project coverage.

## Mobile Behavior Tests

New mobile behavior tests should use React Native Testing Library and shared rendering through `apps/mobile/src/test/renderWithProviders.tsx` when providers are needed. Use `@testing-library/react-native` for formal Jest UI/route behavior tests and `@testing-library/react-native/pure` only for Vitest adapter-contract tests. RNTL is the default for new mobile UI behavior tests. Do not add mobile source tests that import `react-test-renderer`, `renderWithAct`, or renderer-warning suppression helpers.

Prefer queries in this order: accessibility role/name, label text, placeholder text, visible text, display value, then `testID`. Use `testID` for non-text native controls, repeated virtualized rows, and intentionally hidden implementation surfaces. Props or tree-shape assertions are exceptions for low-level adapter contracts such as list virtualization settings, not normal user behavior.

Prefer `setupUser()` for ordinary user flows when it stays deterministic under Vitest. Use `fireEvent` for low-level React Native events such as scroll, layout, image load/error, and custom responder surfaces.

Good mobile behavior tests assert visible text, accessibility roles/labels where available, and user actions:

```tsx
renderWithProviders(<LoginScreen />);
fireEvent.changeText(screen.getByPlaceholderText("user@example.com"), "reader@test.com");
fireEvent.press(screen.getByText("Sign In"));
expect(login).toHaveBeenCalled();
```

Avoid asserting style object identity or private props unless the test is explicitly guarding a native adapter contract. For behavior tests, assert the user-visible result of the interaction.

## Runtime Smoke Tests

Playwright smoke tests live in `apps/web/e2e/` and run through `apps/web/playwright.config.ts`. They should verify high-value app boot paths, not duplicate component behavior tests.

Local Web Playwright runs reuse an existing Vite server on port `5173` when one is already running. If a spec depends on Vite compile-time flags, the running server must have been started with the same flags, or it must be stopped so Playwright can start a fresh server. For `learning-context.spec.ts`, use one of these flows:

```powershell
# Preferred: stop any existing web dev server, then let Playwright start Vite.
$env:VITE_ENABLE_LEARNING_CONTEXT_PROBE='1'
pnpm --filter @lumoralingo/web test:e2e -- learning-context.spec.ts
Remove-Item Env:\VITE_ENABLE_LEARNING_CONTEXT_PROBE
```

```powershell
# If reusing a manually started dev server, start that server with the probe flag.
$env:VITE_ENABLE_LEARNING_CONTEXT_PROBE='1'
pnpm --filter @lumoralingo/web dev
```

If this is missed, the app may still load normally but `window.__LL_LEARNING_CONTEXT__` will be absent and probe assertions will fail.

Route mocks must be explicit:

```ts
await page.route("**/api/**", async (route) => {
  const url = new URL(route.request().url());
  if (url.pathname === "/api/auth/me") {
    await route.fulfill({ json: user });
    return;
  }
  throw new Error(`Unhandled smoke API route: ${url.pathname}`);
});
```

Maestro smoke tests live in `apps/mobile/maestro/`. Phase 1 uses a short launch and first-screen assertion against `com.lumoralingo.practice`. Keep Maestro out of required PR gates until CI has stable native build/device provisioning.

Mobile route smoke tests live outside `apps/mobile/app/`, for example `apps/mobile/src/navigation/routeFiles.test.ts`. They should verify representative route helper outputs and backend route mappings have matching Expo Router files such as dynamic reading, podcast, player, comic, and review routes. Do not mount `apps/mobile/app/_layout.tsx` or the full Expo Router tree for this contract; full app boot belongs in Maestro once a native runtime is available.

Before running Maestro locally or in a nightly job, install a dev-client/native build, start Metro with `pnpm --filter @lumoralingo/mobile start`, connect an emulator/device, and ensure Android can reach Metro with `adb reverse tcp:8081 tcp:8081`. The package `test:e2e*` scripts include the Android reverse command, so use direct `maestro test ...` commands on iOS-only machines. The scripts do not start Metro or install the app.

## Fixture And Mock Policy

Use the smallest realistic fixture that lets the UI reach the intended state. Avoid blanket `{}` API responses in Playwright and avoid large shared mocks that hide each screen's runtime contract.

Web Testing Library mocks should usually be local to the test file for router/auth/API boundaries. Promote a helper only after two or more tests need the same stable behavior.

RNTL global helpers may cover RN host components, safe area, and CommonJS native-module shims. Keep Expo Router, auth store selectors, account runtime setup, and screen-specific service calls local unless repeated.

Playwright API mocks should fail unexpected backend calls. If a new bootstrap request appears, add the real minimal response required by the route and keep the failure path for other endpoints.

## Anti-Patterns

- Do not test UI behavior with source-string assertions or `renderToString` snapshots.
- Do not add new mobile behavior tests with direct `react-test-renderer` tree traversal.
- Do not reintroduce `renderWithAct` or renderer-warning suppression helpers in `apps/mobile/src` tests.
- Do not make Playwright pass by intercepting all `/api/**` calls with `{}`.
- Do not move all Web tests to jsdom; logic tests should stay in the fast Node path.
- Do not add store/ui-tokens gates unless those packages gain stable scripts.

## Migration Policy

Migrate legacy implementation-detail UI tests when touching the same feature area, when a test blocks refactoring without protecting behavior, or when a bug escapes because only structural assertions existed.

Prefer adding one behavior test around the user-visible contract before deleting or weakening an old implementation-detail test. Keep pure logic tests as-is when they are fast, deterministic, and protect non-UI contracts.

## Quarantine Policy

Do not skip or quarantine a red test silently. A temporary quarantine must record the affected test, exact command, failure mode, owner, reason, removal criteria, and target removal date in the relevant playbook or workflow comment.

Required gates must not be made optional or removed without the same metadata. Prefer fixing the failure before quarantine; quarantine is only for a verified environment limitation or an acknowledged temporary product decision with an owner.

Required format:

```text
Test file: <path or workflow job>
Exact failing command: <command that currently fails>
Failure mode: <assertion, timeout, dependency, device, service, or CI failure>
First seen date: <YYYY-MM-DD>
Owner: <person or team>
Reason: <why this cannot be fixed immediately>
Target removal date: <YYYY-MM-DD>
Removal criteria: <specific command exits 0 or environment exists>
```

## CI Policy

`.github/workflows/frontend-mobile-tests.yml` runs explicit Web/Mobile commands rather than broad workspace `turbo test` gates. The root `test:ci` script mirrors the fast local gate for Web/Mobile tests, the mobile formal Jest subset, typechecks, and lints.

Playwright is included in CI after installing Chromium with dependencies. Maestro remains manual/nightly only in Phase 1.

`scripts/test.ps1` runs `pnpm test:ci` before backend unit tests. It does not run Python e2e tests by default; keep environment-dependent e2e checks separate unless intentionally reintroduced.

## Electron Coverage

Browser SPA Playwright coverage does not exercise Electron preload, IPC, desktop sidecars, window boot, or desktop security boundaries. Keep using `pnpm test:desktop:smoke` and `pnpm test:desktop:e2e` for Electron shell coverage.
