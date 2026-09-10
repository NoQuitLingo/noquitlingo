# Frontend And Mobile Testing Playbook

This playbook records the Phase 1 testing architecture for Web SPA and Mobile UI/runtime coverage. It defines which test layer to use, how to run the gates, and how to migrate old implementation-detail tests safely.

## Baseline Audit

Command results from the Task 0 baseline run:

| Command                                       | Status | Notes                                          |
| --------------------------------------------- | ------ | ---------------------------------------------- |
| `pnpm --filter @lumoralingo/web test`         | PASS   | 120 files, 451 tests.                          |
| `pnpm --filter @lumoralingo/web typecheck`    | PASS   | `tsc --noEmit`.                                |
| `pnpm --filter @lumoralingo/web lint`         | PASS   | Exit 0 with 46 existing warnings.              |
| `pnpm --filter @lumoralingo/mobile test`      | FAIL   | 5 files failed, 10 assertions failed.          |
| `pnpm --filter @lumoralingo/mobile typecheck` | PASS   | `tsc --noEmit`.                                |
| `pnpm --filter @lumoralingo/mobile lint`      | PASS   | Exit 0 with existing style and route warnings. |
| `pnpm --filter @lumoralingo/api test`         | PASS   | 5 files, 14 tests.                             |
| `pnpm --filter @lumoralingo/shared test`      | PASS   | 9 files, 30 tests.                             |

Mobile test failures observed in the baseline:

| File                                                      | Failing Behavior                                                                               |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `src/lib/authenticatedSse.test.ts`                        | Access token leaked into the no-token test case.                                               |
| `src/features/auth/login-screen-keyboard.test.tsx`        | Login keyboard structure test timed out.                                                       |
| `src/features/reading/resume.test.ts`                     | Initial resume waits for interactions, and rich collocation windows are smaller than expected. |
| `src/features/reading/useReadingTracker.test.tsx`         | Saving EPUB progress no longer emits the content progress event.                               |
| `src/features/reading/native/NativeSentenceStyle.test.ts` | Study phrase highlight padding/border contract changed.                                        |

Current Phase 1 status after the stabilization work:

| Area                               | Status                                        | Command                                           |
| ---------------------------------- | --------------------------------------------- | ------------------------------------------------- |
| Web logic/contract tests           | Required and green                            | `pnpm --filter @lumoralingo/web test`             |
| Web behavior tests                 | Required and green                            | `pnpm --filter @lumoralingo/web test:ui`          |
| Web smoke e2e                      | Required in CI after local Playwright install | `pnpm --filter @lumoralingo/web test:e2e`         |
| Mobile Vitest logic/behavior tests | Required and green                            | `pnpm --filter @lumoralingo/mobile test`          |
| Mobile Jest migration tests        | Required and green                            | `pnpm --filter @lumoralingo/mobile run test:jest` |
| Mobile smoke e2e                   | Manual/nightly only                           | `pnpm --filter @lumoralingo/mobile test:e2e`      |

## Package Script Matrix

| Package                  | `test`                               | `typecheck`       | `lint`                   | Phase 1 Status                                           |
| ------------------------ | ------------------------------------ | ----------------- | ------------------------ | -------------------------------------------------------- |
| root                     | `turbo test` plus explicit `test:ci` | `turbo typecheck` | `turbo lint`             | Use explicit `test:ci` for Phase 1 Web/Mobile gates.     |
| `@lumoralingo/web`       | Yes, green                           | Yes, green        | Yes, green with warnings | Required PR gate.                                        |
| `@lumoralingo/mobile`    | `test` and `test:jest`, green        | Yes, green        | Yes, green with warnings | Required PR gate.                                        |
| `@lumoralingo/desktop`   | Smoke/e2e only                       | Yes               | Yes                      | Keep separate from browser SPA Playwright coverage.      |
| `@lumoralingo/backend`   | No JS test                           | No                | Yes                      | Out of JS Phase 1 test gate.                             |
| `@lumoralingo/api`       | Yes, green                           | Yes               | No                       | Eligible for explicit Phase 1 JS package test gate.      |
| `@lumoralingo/shared`    | Yes, green                           | No                | No                       | Eligible for explicit Phase 1 JS package test gate.      |
| `@lumoralingo/store`     | No                                   | No                | No                       | Out of Phase 1 gate because no stable scripts exist.     |
| `@lumoralingo/ui-tokens` | No                                   | No                | `lint` maps to typecheck | Out of Phase 1 gate unless design-token work touches it. |

## Phase 1 Gate Matrix

| Package                  | Required PR Gate                                   | Condition                                                                  |
| ------------------------ | -------------------------------------------------- | -------------------------------------------------------------------------- |
| `@lumoralingo/web`       | `test`, `test:ui`, `test:e2e`, `typecheck`, `lint` | Required once local green.                                                 |
| `@lumoralingo/mobile`    | `test`, `test:jest`, `typecheck`, `lint`           | Required now that mobile Vitest and formal Jest are green.                 |
| `@lumoralingo/api`       | `test`                                             | Required if root CI script intentionally includes shared JS package tests. |
| `@lumoralingo/shared`    | `test`                                             | Required if root CI script intentionally includes shared JS package tests. |
| `@lumoralingo/desktop`   | Existing smoke/e2e                                 | Separate desktop workflow or Phase 1.5.                                    |
| `@lumoralingo/store`     | None                                               | No scripts to enforce in Phase 1.                                          |
| `@lumoralingo/ui-tokens` | None                                               | No test/typecheck scripts; `lint` is design-token specific.                |

## Current E2E Status

For local iOS acceptance, invoke Maestro directly with the simulator UDID; the
package wrappers configure Android ADB reverses. Dev-client flows use IPv4
loopback for Metro, so verify `http://127.0.0.1:8081/status` before testing. If
`--localhost` binds only to `::1` on macOS, start only that Metro process with
`NODE_OPTIONS=--dns-result-order=ipv4first`; do not change host DNS or widen the
listener. After opening either the Expo or application scheme, handle iOS's
first-use “Open in LumoraLingo?” prompt with the shared conditional flow.
The shared dev-client entry stops the existing app without clearing its data,
then opens its Expo URL once. Do not precede this with a separate launch of the
remembered project: concurrent dev-runtime initialization can crash Expo's
native permission registry before any product-screen assertion runs.
Native build/install success and Expo's final macOS window-activation result are
separate checks; a failed Automation activation is not a failed compilation.

| Platform      | Tool                     | Location               | Current Coverage                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Gate Status                                                                                                                                                                                                                                                                                                                         |
| ------------- | ------------------------ | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web SPA       | Playwright               | `apps/web/e2e/`        | Browser boot, auth shell, reading entry, Current Activity probe, and critical mocked flows across auth, source library, Sentence Study, podcast, weak points, settings, voice practice, audiobook, PDF, comic, and review.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Required in `.github/workflows/frontend-mobile-tests.yml` through `pnpm --filter @lumoralingo/web test:e2e`.                                                                                                                                                                                                                        |
| Mobile native | Maestro                  | `apps/mobile/maestro/` | Development/native app launch for `com.lumoralingo.practice`; state-independent auth/add-account and reading route smoke; clear-state anonymous registration shell and route guard across index/detail/player deep links; signed-in auth-route and logout guard coverage; authenticated Settings/Review Queue/Podcast/Voice plus Sources/Reading/Audiobook/Visual Reading/Stats shell coverage, bottom-tab navigation coverage, authenticated dictionary lookup coverage, unified player route shell coverage, fixture-free Podcast/Settings interactions, Dictionary/Sentence Study/Weak Points/Voice Lab learning shells, Review/Analytics/OPML diagnostics shells, expanded Settings section coverage, Stats granularity/debug-link coverage, seeded Sources shelf/detail Study Modes coverage, seeded real Reading/Visual Reading/Audiobook content flow, seeded Sentence Study detail coverage, and one isolated PostgreSQL Sentence Study Clear mutation. | Manual/nightly only; default local smoke is `pnpm --filter @lumoralingo/mobile test:e2e`, backend-dependent emulator flows use `test:e2e:authenticated*`, seeded real-content coverage requires explicit content preparation, and the state-changing acceptance command is `pnpm test:mobile:learning-mutation-e2e`; not a PR gate. |
| Desktop shell | Electron runtime scripts | `apps/desktop/`        | Desktop shell, preload, IPC, sidecar, window boot, and security-boundary coverage that browser Playwright cannot exercise.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Separate desktop workflow/script through `pnpm test:desktop:smoke` and `pnpm test:desktop:e2e`.                                                                                                                                                                                                                                     |

Do not treat these E2E layers as interchangeable. Web Playwright uses explicit mocked backend routes and protects high-value browser workflows. Mobile Maestro is the only layer that launches the native runtime; its default smoke remains state-independent, while authenticated flows require a clearable emulator/CI device, Metro, backend port reverse, and the dev test account. Real-content mobile E2E should run against an isolated `CONTENT_ROOT`, then seed deterministic files and rebuild the content index before launching Maestro. Persisted learning mutations must use `pnpm test:mobile:learning-mutation-e2e`, which owns a fresh PostgreSQL database, filesystem roots, Backend process, account, content cache, adb mapping, public-API postcondition, and cleanup. Desktop E2E remains separate because Electron preload and sidecar behavior are outside the Web SPA process.

Seeded content can appear with different labels on different surfaces. Reading routes usually show EPUB metadata titles, while Sources shelf cards can show file-derived names such as `mobile-e2e-reading`. Maestro assertions should match the surface being tested instead of assuming one canonical title everywhere.

## Mobile RNTL Behavior Tests

The Vitest RNTL setup must await `cleanupAsync()` after each test. The pinned RNTL registers asynchronous unmount callbacks even for `render()`; synchronous `cleanup()` can overlap their React `act` scopes when a test renders/remounts multiple roots, leaving the next test with a misleading unmounted-renderer failure. Route-remount/cache-restoration tests must retain their full subsequent-test coverage instead of being isolated to hide this leak.

Mobile behavior and contract tests now use two required runners. Formal Jest/RNTL owns migrated user-facing React Native UI and route behavior through `pnpm --filter @lumoralingo/mobile run test:jest`. Vitest remains required through `pnpm --filter @lumoralingo/mobile test` for pure logic, scripts, style/route guardrails, and explicitly retained adapter-contract tests. The `test:jest` command runs only `apps/mobile/src/**/*.jest.test.{ts,tsx}` and must not include `apps/mobile/jest-spike/*` tests.

Jest-only migrated tests use the suffix `*.jest.test.{ts,tsx}` and import RNTL from `@testing-library/react-native`. Existing Vitest RNTL/adapter tests continue to import from `@testing-library/react-native/pure`, because the Vitest setup patches RNTL's CommonJS `react-native` require path. `apps/mobile/vitest.config.ts` excludes Jest-only files so `vitest run src scripts` does not collect Jest globals. `react-test-renderer`, `renderWithAct`, and renderer-warning suppression helpers are no longer part of the mobile source-test stack; the package dependency remains only for RNTL/jest-expo peer and tooling resolution.

`apps/mobile/test:jest-spike` remains an opt-in evaluation command for `jest-expo` route/runtime experiments. Spike files live under `apps/mobile/jest-spike/` and stay separate from the formal `test:jest` subset unless an explicit combined local command is added.

Global mobile behavior-test infrastructure lives in `apps/mobile/vitest.config.ts` and `apps/mobile/src/test/`:

| Concern                        | Location                                   | Rule                                                                                                                            |
| ------------------------------ | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| React Native host components   | `src/test/reactNativeTestingMocks.tsx`     | Centralize minimal host component shims used by RNTL and mobile component imports.                                              |
| Vite imports of native modules | `vitest.config.ts` aliases                 | Alias `react-native` and `react-native-safe-area-context` to shared mocks so app TSX can load in Node.                          |
| RNTL CommonJS internals        | `src/test/setupRntl.ts`                    | Patch Node CJS loading for RNTL's internal `require("react-native")` path; Vite aliases do not intercept those native requires. |
| Shared providers               | `src/test/renderWithProviders.tsx`         | Add only wrappers required by representative behavior tests; currently safe-area metrics.                                       |
| Jest official runner           | `jest.config.cjs`, `src/test/jestSetup.ts` | Use `jest-expo`, official RNTL imports, and `jest.*` mocks for migrated `*.jest.test` files.                                    |

The shared RN mock should stay minimal and deterministic. It may cover common host components and safe no-op RN APIs such as `FlatList`, `Image`, `InteractionManager`, `useWindowDimensions`, `Keyboard`, `Alert`, `BackHandler`, `Linking`, `NativeModules`, and `StyleSheet` helpers. Tests that assert calls must still provide runner-local `vi.fn()` or `jest.fn()` mocks for that dependency instead of relying on the central no-op shim.

Keep screen-specific dependencies local to each behavior test unless multiple tests need the same runtime boundary. Expo Router, store selectors, auth runtime helpers, and SSE cache behavior should usually be local `vi.mock` or `jest.mock` calls so each screen states its own navigation and data contract. Add shared helpers for AsyncStorage, Reanimated/Gesture Handler, or Expo native modules only when at least two behavior tests need the same stable shim.

## Layer Decision Table

| Change Type                                                   | Primary Test Layer       | Tool                                          | Notes                                                                                                                                                                                                         |
| ------------------------------------------------------------- | ------------------------ | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pure logic, formatting, reducers, route builders, URL helpers | Logic/contract unit test | Vitest or Jest migration subset               | Keep existing coverage in the default Vitest `test` script until the Jest equivalent is required by CI.                                                                                                       |
| Web component behavior visible to users                       | DOM behavior test        | Testing Library plus Vitest jsdom             | Use `*.behavior.test.{ts,tsx}` and `pnpm --filter @lumoralingo/web test:ui`.                                                                                                                                  |
| Mobile screen/component behavior visible to users             | RN behavior test         | React Native Testing Library plus formal Jest | Use RNTL queries/events in `*.jest.test.{ts,tsx}` for migrated user-facing UI and route behavior. Do not add direct `react-test-renderer` tree assertions for behavior.                                       |
| Mobile navigation route helper or backend route mapping       | Route contract smoke     | Vitest filesystem/contract test               | Keep this at route-file/helper level. Do not mount the full Expo Router root layout for smoke coverage.                                                                                                       |
| Mobile Jest migration feasibility                             | Sidecar spike            | `jest-expo`                                   | Optional only: `pnpm --filter @lumoralingo/mobile run test:jest-spike`. Keep spike coverage for experimental route/runtime checks; promote stable route cases into `apps/mobile/src/**/*.jest.test.{ts,tsx}`. |
| Browser SPA boot, route bootstrap, auth shell smoke           | Runtime smoke test       | Playwright                                    | Mock backend routes explicitly and fail unexpected `/api/**` calls.                                                                                                                                           |
| Native app launch and first-screen smoke                      | Runtime smoke test       | Maestro                                       | Manual/nightly first phase; requires prepared native build or device.                                                                                                                                         |
| Electron shell, preload, IPC, desktop sidecars                | Desktop smoke/e2e        | Existing desktop scripts                      | Web Playwright does not replace Electron coverage.                                                                                                                                                            |

## Commands

The complete frontend gate already schedules package work in parallel. Do not
start an additional full Shared/Vitest/Chromium suite on top of that gate on the
same host. Import-time timeouts can cascade into misleading RNTL unmounted-root
errors. Preserve the first failure log, rerun the exact failed files without the
extra competing suite, then rerun the complete gate. This is a diagnostic check,
not permission to raise timeouts, skip assertions or accept only an isolated pass.

Local fast gate:

```powershell
pnpm test:ci
```

Test commands use concise output by default. Passing Vitest console output and
per-file noise are collapsed, Jest and Node success output is reduced to final
counts, Playwright uses dots, and Turbo only prints failed task logs plus its
task summary. A failure still prints its assertion, stack, and relevant test
console output during the same run; do not rerun merely to see the error.

Pass `--verbose` to restore detailed passing output. The same switch is
supported by the root workspace test, API/Shared Vitest, token Node tests,
Mobile Jest, and Web Playwright commands:

```powershell
pnpm test:ci --verbose
pnpm --filter @lumoralingo/web test --verbose src/utils/mediaUrl.test.ts
pnpm --filter @lumoralingo/web test:ui --verbose src/components/ui/BackIconButton.behavior.test.tsx
pnpm --filter @lumoralingo/mobile test:jest --verbose src/components/DictionaryModal.jest.test.tsx
```

For focused Vitest runs, put the file filter directly after the script name.
The wrappers also tolerate a legacy bare `--`, but it is unnecessary. Mobile
test discovery is configured for `src/` and `scripts/`, so adding a file filter
now runs only that matching file rather than the complete Mobile suite. Native
runner controls such as `--reporter=json` still take precedence over the
concise default.

```powershell
pnpm --filter @lumoralingo/web test src/utils/mediaUrl.test.ts
pnpm --filter @lumoralingo/web test:ui src/components/ui/BackIconButton.behavior.test.tsx
pnpm --filter @lumoralingo/mobile test src/features/reading/readingSentenceStudy.test.ts
```

The Git pre-commit hook is intentionally a separate, change-scoped feedback
layer. Ordinary Web/Mobile source changes use the matching related-test runner,
typecheck, and static guardrails; shared packages, test infrastructure, config,
and deletions conservatively fall back to full package gates. Related tests do
not downgrade or replace the required full commands in this playbook: CI and
the final local verification for a change must still run the complete matching
gate (`pnpm test:ci` for a cross-frontend change).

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
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-diagnostics
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-learning
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-player
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-settings
uv run python scripts/seed_mobile_e2e_content.py --content-root <isolated-content-root> --force
uv run python scripts/rebuild_content_index.py --scope all
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-real-content
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-real-learning
pnpm --filter @lumoralingo/mobile test:e2e:anonymous-regression
pnpm --filter @lumoralingo/mobile test:e2e:authenticated-regression
pnpm --filter @lumoralingo/mobile test:e2e:seeded-regression
pnpm test:mobile:learning-mutation-e2e
```

Run `pnpm --filter @lumoralingo/web exec playwright install chromium` before the first local Playwright run if the browser is missing. Maestro is installed outside pnpm and is documented in `apps/mobile/maestro/README.md`.

## Web Behavior Tests

Web behavior tests live under `apps/web/src/**` with the suffix `*.behavior.test.{ts,tsx}`. They run through `apps/web/vitest.ui.config.ts`, use jsdom, and load `apps/web/src/test/setup.ts` for Testing Library matchers.

At least one first-phase Web behavior test must use `userEvent` or a real DOM event. Static render plus `getByText` is acceptable for a narrow smoke of a presentational state, but it is not enough to represent Web UI behavior coverage.

For native-navigation/request-deduplication tests of scrollable readers, supply a
controlled `IntersectionObserver`; jsdom's zero rectangles are not page geometry.
Keep fallback-scroll tests separate with explicit rectangles and scroll events.
Await React `act` for externally dispatched bridge messages before checking their
effects, and restore observer overrides in `finally` even when an assertion fails.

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
fireEvent.changeText(
  screen.getByPlaceholderText("user@example.com"),
  "reader@test.com",
);
fireEvent.press(screen.getByText("Sign In"));
expect(login).toHaveBeenCalled();
```

Avoid asserting style object identity or private props unless the test is explicitly guarding a native adapter contract. For behavior tests, assert the user-visible result of the interaction.

## Performance Regression Contracts

Use deterministic **work bounds plus behavior**, not millisecond assertions, to
protect a measured optimization. Device timing remains separate acceptance
according to [Mobile React Profiler](mobile-react-profiler.md).

| Changed mechanism                    | Structural regression assertion                                                                                                                     | Correctness counter-check                                                                                                                                                                  |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Immutable snapshot preparation       | Count source reads/normalization calls across repeated consumers and warm updates                                                                   | Replacing the input recomputes; older/output snapshots cannot corrupt each other; preserve domain-specific normalization                                                                   |
| Virtualized list or sheet            | Retain the complete data array but bound initial mounted rows; unchanged rows skip unrelated updates                                                | Newly mounted rows remain reachable/actionable; reopening, pagination, accessibility and latest callbacks still work                                                                       |
| Local selection                      | Only affected items/weeks change identity or labels; unchanged parent renders do not rebuild all targets                                            | Selection details and accessible state update; data, locale and theme invalidation remain correct                                                                                          |
| Independent queries/loading sections | Range changes do not refetch unchanged resources or remount independent content; pending requests coalesce                                          | Late old-range responses cannot overwrite current data; focus/explicit refresh, retry and cached-range selection remain correct; pending values are hidden visually and from accessibility |
| Slow polling cycle                   | Use deferred promises and fake timers to hold status plus dependent refresh across several ticks and an effect restart; peak owner cycles stays one | Failure releases the gate, later ticks resume, and disposed results do not publish                                                                                                         |
| Shared status owner/discovery        | Multiple consumers do not create extra recurring loops; initial workers stay bounded and queued work stops on abort                                 | Live progress reaches every subscriber, terminal jobs stop, transient errors retry, and no-job results avoid redundant empty state copies                                                  |
| Runtime-scoped in-flight reads       | Old completion/finally cannot publish into a new runtime or delete its pending request                                                              | Default reads share work; explicit request signals/headers and document revisions remain isolated                                                                                          |
| Publication versus cleanup           | Unrelated progress/metadata updates do not clear owned state or cancel confirmation timers                                                          | Unmount and actual resource/state changes still perform the intended cleanup                                                                                                               |

Draft initialization needs a pre-passive-effect interaction test: a newly
committed control can accept input before its initialization effect runs.
Exercise that ordering from a layout effect (including asynchronously arriving
options), then assert both the visible draft and debounced save. Initialization
must check the synchronous pending-intent ref, not only booleans captured by the
previous render. `useDictionarySourceSelection.test.tsx` covers this race; do not
mask it with a longer checkbox assertion timeout or repeated clicks.

Do not prove virtualization with a mock that renders the entire `data.map`, or
only by asserting `initialNumToRender`. Formal Jest/RN list tests can assert both
retained data and mounted accessible targets; real-device scrolling must establish
later-row reachability and geometry. Keep low-level identity/prop assertions
narrowly scoped to the adapter contract, alongside user-visible outcomes.

Reference tests:

- [Reading lookup sheet](../../apps/mobile/src/features/reading/native/ReadingLookupSheet.jest.test.tsx): bounded rows, reuse and actions.
- [Performance widgets](../../apps/mobile/src/features/performance/components/PerformanceWidgets.jest.test.tsx): mounted day targets, renderer/item identity and selection/locale behavior.
- [Activity builders](../../packages/shared/src/currentActivity/__tests__/builders.test.ts): preparation reuse, invalidation and independent output.
- [OCR API](../../apps/mobile/src/features/visual-reading/comicApi.test.ts) and [OCR consumers](../../apps/mobile/src/features/nav/useComicOcrItemJobs.test.tsx): single ownership, cancellation and runtime reset.

When adding a shared subscription boundary, update every affected consumer mock
and test live event delivery; a no-op export that merely makes mounting pass does
not protect the new contract. Remove diagnostic routes before the final full gate;
record matching cached tasks honestly rather than describing every task as fresh.

## Runtime Smoke Tests

Playwright smoke tests live in `apps/web/e2e/` and run through `apps/web/playwright.config.ts`. They should verify high-value app boot paths, not duplicate component behavior tests.

Local Web Playwright runs reuse an existing Vite server on port `5173` when one is already running. If a spec depends on Vite compile-time flags, the running server must have been started with the same flags, or it must be stopped so Playwright can start a fresh server. For `current-activity.spec.ts`, use one of these flows:

```powershell
# Preferred: stop any existing web dev server, then let Playwright start Vite.
$env:VITE_ENABLE_CURRENT_ACTIVITY_PROBE='1'
pnpm --filter @lumoralingo/web test:e2e -- current-activity.spec.ts
Remove-Item Env:\VITE_ENABLE_CURRENT_ACTIVITY_PROBE
```

```powershell
# If reusing a manually started dev server, start that server with the probe flag.
$env:VITE_ENABLE_CURRENT_ACTIVITY_PROBE='1'
pnpm --filter @lumoralingo/web dev
```

If this is missed, the app may still load normally but `window.__LL_CURRENT_ACTIVITY__` will be absent and probe assertions will fail.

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

Before running Maestro locally or in a nightly job, install a dev-client/native build, start Metro with `pnpm --filter @lumoralingo/mobile start`, connect an emulator/device, and ensure Android can reach Metro with `adb reverse tcp:8081 tcp:8081`. The package `test:e2e*` scripts include Android device preparation plus the reverse command, so use direct `maestro test ...` commands on iOS-only machines. Ordinary package scripts do not start Metro or install the app. The root isolated-mutation controller may reuse Metro or start an owned Metro process when port 8081 is closed; it still requires the development client to be installed.

Use the Maestro regression bundles by dependency boundary. `test:e2e:anonymous-regression` stays backend-free, `test:e2e:authenticated-regression` requires backend/dev-account access but no seeded content, `test:e2e:seeded-regression` is reserved for isolated seeded `CONTENT_ROOT` runs, and `test:e2e:mutation-regression` is the raw UI tier owned by the full PostgreSQL lifecycle controller. Do not mix seeded or state-changing flows into the normal authenticated bundle, or a nightly can fail for environment setup or mutate shared state for reasons unrelated to the product behavior under test.

When adding a Maestro flow, add both its focused package script and its regression-bundle membership in the same change. The bundle membership should match the flow's environment dependency, not its product area: backend-free, backend-authenticated, seeded real-content, or isolated mutation.

Every Android package flow that uses `inputText` should start with `pnpm run -s maestro:prepare-device`. That shared preparation disables the emulator stylus handwriting surface and selects the deterministic AOSP Latin IME before text entry. Click-only flows such as the isolated learning mutation must not require a particular installed keyboard.

Prefer one `maestro test` invocation with multiple flow files for regression bundles. Repeatedly starting Maestro for every flow in a long Android bundle can make the driver time out during later text input, while a single invocation keeps the run closer to Maestro's intended multi-flow mode.

Run Maestro flows sequentially on a shared emulator. Parallel sessions against one device can make the Maestro driver lose its gRPC channel or compete over `clearState`, input focus, and debug-log files. Treat `UNAVAILABLE` / `tcp:7001 closed` during overlapping runs as an environment collision first, then rerun the same flow alone before investigating product behavior.

If a long regression bundle fails with Maestro Android driver `DEADLINE_EXCEEDED` during `inputText`, rerun the failed flow alone before changing selectors. A passing isolated rerun indicates device/driver instability rather than a product regression.

State-independent launch smokes use the shared dev-client entry without clearing app data. Keep Android's foreground `launchApp` before its Expo link: when a previous run leaves Android on the launcher, `openLink` alone can report success without foregrounding the app. On iOS, stop the app and open its Expo URL once; launching the remembered project immediately before reopening that URL can initialize overlapping native runtimes. Assert a known product screen (`mobile-tab-home` or `login-submit-button`) before following product deep links.

For Maestro assertions, prefer stable screen titles, section headings, tabs, buttons, and short control labels. React Native TextInput placeholders and long wrapped helper copy can be present visually while not matching Maestro's visible-text selector reliably, so they should not be the only proof that a route loaded.

For repeated text-entry flows, prefer durable `testID` selectors over placeholder text. Authenticated Maestro flows should open `lumoralingo://auth/add-account?maestroLogin=dev-admin`, wait for the prefilled `admin@test.com`, and tap `login-submit-button`; the prefill must stay gated on the dev runtime and still submit the real backend login request. Keep `login-email-input` and `login-password-input` on the mobile login inputs for manual and non-prefill coverage, but do not make regression bundles type the dev-account credentials through `inputText`, because long Android bundles can hang on soft-keyboard entry or drop the driver connection.

Authenticated clear-state flows should route to the login deep link directly after the Expo dev-client link and optional prompt taps. Do not require the default post-launch screen to appear first; Android can intermittently sit on a blank dev-client transition surface even though product deep links are already usable. Send the login deep link again after optional `Continue`/`Wait`/`Close` taps so a late Expo development menu does not consume the first route.

For scroll assertions, target the final control or label the test needs, not merely a nearby section heading. A tall card can expose the heading while leaving the action below the viewport, which makes a subsequent visible-text assertion fail even though the route loaded correctly.

React Native `ScrollView` can keep offscreen settings rows in the Maestro hierarchy. In long settings sections, `scrollUntilVisible` may match an offscreen heading without moving the viewport far enough; add explicit `swipe` steps through tall lists and assert the final row/control that must be visible.

For seeded Reading detail flows, use the visible `BACK|Back` reader control instead of a raw hardware `back` command before asserting the Reading list again. The reader can keep focus and scroll state inside the detail surface, causing a list-title assertion to run from the sentence viewport.

For bottom-tab navigation smokes, use `mobile-tab-*` identifiers and assert the destination screen's stable identifier. iOS accessibility labels include the tab role and position, so exact short-label selectors such as `Home` do not match its native tab. Do not assert Home dashboard counts, random preview order, or long backend-derived descriptions in a navigation flow; keep richer content assertions in seeded real-content flows.

For unified player route smokes in the normal authenticated bundle, assert the route shell and deterministic empty/error states rather than playback. Synthetic podcast IDs can verify the player layout without episode data; missing audiobook IDs can verify the signed-in error path. Do not tap Play/Pause or assert seeded audiobook content unless the flow owns the media fixture and reset semantics.

For dictionary lookup smokes, assert the searched word, source labels, and structural labels rather than exact definition or translation prose. Dictionary artifacts can be regenerated independently from the mobile app, so precise lexical text is too brittle for a native routing/regression smoke. Standalone dictionary lookup should pass no sentence context and therefore must not rely on AI explanation or image generation provider output.

Android emulator images can show a system handwriting/stylus onboarding sheet or floating toolbar when a `TextInput` receives focus. That system surface can intercept Maestro `inputText` or make it hang after partial text entry. Keep text-entry package scripts on `maestro:prepare-device`; click-only flows should skip it. For additional text-entry surfaces, optionally close the system `Cancel` action and refocus the intended input before typing.

Regular auth routes such as `/auth/register` are anonymous-only. Signed-in state redirects them to Home, while `/auth/add-account` remains available for multi-account login. Keep register-page Maestro coverage in a clear-state flow rather than the default state-independent local smoke bundle.

Signed-in auth-route coverage should exercise both sides of that boundary: ordinary `/auth/login` and `/auth/register` redirect out of the auth stack, while `/auth/login?mode=add-account` and `/auth/add-account` stay on the add-account shell. Keep this in an authenticated backend-dependent flow because anonymous registration coverage and signed-in multi-account coverage require opposite app states.

When a root layout auth guard depends on query params from a child deep link, use global search params rather than layout-local params. Local params can miss values such as `mode=add-account` during `lumoralingo://auth/login?mode=add-account`, causing the runtime guard to behave differently from route-helper unit tests.

Root-layout auth redirects should deduplicate identical redirect requests before calling `router.replace`. A guard may re-render several times while auth, fonts, query params, and Expo Router segments settle; repeating the same replace can surface as React's `Maximum update depth exceeded` even when the redirect target is correct. Include the source segments and query mode in the dedupe key so a new protected deep link can still redirect to the same login target.

Logout smoke should assert only the local session lifecycle: Settings exposes `Log out`, tapping it returns to the auth shell, and no backend account mutation is attempted. Keep server-side account deletion or saved-account removal out of repeatable Maestro unless the flow owns a disposable account fixture.

Stats Maestro coverage should prefer deterministic in-app controls such as Day/Week/Month and the Algo/Curve/Events debug links. Avoid asserting exact metric values or opening Export Learning Trends in repeatable smoke flows; metric values depend on account history, and export/share sheets are native OS surfaces rather than product UI.

Clear-state dev-client starts may briefly raise Android's app-not-responding dialog while the auth shell is already rendered behind it. Clear-state flows should include an optional `Wait` tap after launch prompts before asserting the first product screen.

Anonymous guard coverage should include representative dynamic detail/player routes with synthetic IDs, such as Reading detail, Sentence Study detail, podcast feed/player, unified podcast/audiobook player, comic, and PDF. Those checks should still assert only the auth-screen redirect; they do not need seeded content because unauthenticated users should never reach the data-loading part of those routes.

Do not make repeatable Maestro flows depend on persisting learning mutations unless the test owns reset fixtures for that user. For Sentence Study, opening the seeded detail and optional start surface is stable; tapping `Clear` / `Unclear` records backend progress and can change future run state. A shared dev account may already show the completed-session view for seeded content, which should be treated as valid detail-load evidence. The approved exception is `pnpm test:mobile:learning-mutation-e2e`: it creates a fresh run-scoped PostgreSQL database and account, performs one Clear action, verifies the exact result through the authenticated progress API, and drops the database on every exit path. Do not run its raw YAML against a normal development Backend.

## Fixture And Mock Policy

On iOS, Settings rows containing native controls must not group their children
into a single React Native accessibility element. Verify the actual hierarchy as
well as RNTL: the pinned Expo UI compatibility picker renders an inline wheel
and drops `testID` on iOS. Settings uses an inline SwiftUI picker inside a
labeled, themed menu instead; preserve string/number option tags and test
selection through the native control. A permissive compatibility-picker mock is
not native evidence. Keep the existing Android Compose control boundary unchanged.
Also inspect narrow-screen layouts: bound the menu's selected label to one line,
keep its native hit target at least 44 by 44 points, and give switches their
localized native labels without duplicating visible row copy.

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
