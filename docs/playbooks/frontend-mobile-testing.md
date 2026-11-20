# Frontend And Mobile Testing Playbook

Use this playbook to choose the smallest reliable Web, Mobile, or Desktop test
layer and to run the maintained verification gates. One-off baselines, pass
counts, and device-specific evidence belong in CI or local acceptance records.

## Test-Layer Selection

| Change                                                | Primary layer             | Tool                                   |
| ----------------------------------------------------- | ------------------------- | -------------------------------------- |
| Pure logic, reducers, formatting, routes, URL helpers | Unit/contract             | Vitest or Jest                         |
| Web behavior visible to users                         | DOM behavior              | Testing Library with Vitest/jsdom      |
| Mobile behavior visible to users                      | Native component behavior | React Native Testing Library with Jest |
| Mobile route-file or API mapping                      | Contract smoke            | Vitest filesystem/helper test          |
| Browser bootstrap and critical workflows              | Runtime smoke             | Playwright                             |
| Native launch, navigation, and device behavior        | Runtime smoke             | Maestro                                |
| Electron preload, IPC, sidecar, and packaging         | Desktop smoke/E2E         | Desktop scripts                        |

Do not substitute one layer for another. Playwright does not exercise Electron
or a native Mobile runtime, and Maestro is not the fastest place to prove pure
logic.

## Maintained Gates

| Scope                         | Commands                                                                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Complete Web/Mobile fast gate | `pnpm test:ci`                                                                                                                                   |
| Web                           | `test`, `test:ui`, `test:e2e`, `typecheck`, `lint` in `@lumoralingo/web`                                                                         |
| Mobile                        | `test`, `test:jest`, `typecheck`, `lint` in `@lumoralingo/mobile`                                                                                |
| Shared API client             | `test`, `typecheck` in `@lumoralingo/api`                                                                                                        |
| Shared logic                  | `test`, `typecheck` in `@lumoralingo/shared`                                                                                                     |
| Desktop                       | `test:contracts` (Node), `test:runtime` (build-once Electron smoke), `test:e2e` in `@lumoralingo/desktop`; root smoke composes contracts/runtime |

Packages without stable scripts are not silently represented as covered. Prefer
focused checks for affected behavior, following
[Post-change verification](post-change-verification.md). Broader gates are for
broad/shared impact, uncertain coverage, or explicit requests, not the default;
pre-commit feedback alone is not proof of adequate coverage.

The complete frontend gate gives each Vitest/Jest suite its own internal worker
pool while Turbo schedules heavyweight package tasks one at a time. Web and
Mobile Vitest use worker threads because spawning a Node process per worker adds
material Windows startup and collection overhead. Mobile Jest uses worker
threads capped at 50%; higher fan-out has reproduced resource-sensitive test
timeouts. Do not raise the root Turbo concurrency or run a second complete
Shared/Vitest/Chromium suite on the same host without measuring it first. If
resource contention causes import timeouts or misleading RNTL unmounted-root
errors, preserve the first failure, rerun the exact files alone, then rerun the
complete gate. Do not respond by increasing timeouts or weakening assertions.

### Vitest 4 Upgrade Contracts

The shared runner resolves Vitest from the repo root. Keep Web and i18n's Vitest
major aligned and verify Mobile/Shared use the same resolved runner. Vitest 4
works with the retained Vite 7 toolchain; upgrading the runner must not silently
upgrade Desktop's Vite peer or Expo's native stack.

Vitest 4 constructor mocks must use a `function` or `class`, not an arrow
function, when production invokes them with `new`. Preserve call assertions and
return behavior when migrating these mocks. `vi.restoreAllMocks()` restores
manual spies but no longer clears their call history; explicitly clear mocks
where test isolation needs it, and reset module mocks when implementations or
one-shot queues must be retired. Vitest 4 also narrows its default exclusions,
so Web explicitly retains the build-output exclusion in addition to its UI/E2E
suite boundaries. Do not exclude failing source tests to complete an upgrade.

Keep `lucide-react-native` in Mobile Vitest's inline dependencies so its ESM
imports resolve `react-native-svg` through the SVG host alias. Externalizing it
bypasses that alias and loads the native runtime. Do not mock the whole icon
library to hide this boundary. The shim supplies SVG primitives only; native
rendering still needs Jest/device verification.

### ESLint 10 Contracts

Web uses ESLint 10 and `@eslint/js` 10 with flat config. Keep compatible plugin
peers and the workspace Node range (`^22.13.0 || >=24`) aligned; Node 22.12 and
Node 23 are not supported. Check editor extension-host runtimes as well as CLI/CI.
The TypeScript parser's `tsconfigRootDir` must be the Web config directory because
ESLint 10 discovers config from each linted file, independently of the caller's
working directory. `eslint apps/web` from the repo root must use the same rules.

Core JSX reference tracking replaces the old uppercase `no-unused-vars`
exemption. Keep missing JSX imports and genuinely unused uppercase names visible.
The new core recommended rules apply to the existing JS/JSX scope; do not expand
TypeScript's ruleset or disable existing Hooks checks merely to finish an upgrade.
`src/test/eslintConfig.test.ts` exercises config discovery and representative rule
behavior; uncached whole-Web lint remains the integration gate for the parser.

### Common Commands

```powershell
pnpm test:ci
pnpm test:ci --verbose

pnpm --filter @lumoralingo/web test
pnpm --filter @lumoralingo/web test:ui
pnpm --filter @lumoralingo/web test:e2e
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/web lint

pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile run test:jest
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile lint
pnpm --filter @lumoralingo/mobile test:e2e
```

### Unified Audiobook Gate

Choose the affected client boundaries below, then run `pnpm test:ci` once over
the final Web/Mobile range.

| Boundary                                              | Required coverage                                                                                                                 |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Shared identity, progress, learning, Current Activity | Focused `@lumoralingo/shared` tests                                                                                               |
| Web playback and Book Details                         | Focused playback, Book Details, and library tests plus Web typecheck/lint/build                                                   |
| Browser audiobook scope / Desktop retained media      | Browser download absence and normal PWA behavior; Desktop capability/direct/relay transfers, `HEAD`, `206`, `416`, and retirement |
| Mobile playback, outboxes, and downloads              | Focused audiobook service tests plus full Mobile Vitest/Jest gates                                                                |
| Account handoff                                       | Synchronous admission withdrawal and late-callback generation fencing                                                             |

```powershell
pnpm --filter @lumoralingo/shared test
pnpm --filter @lumoralingo/web test src/context/AudiobookPlaybackContext.test.tsx src/views/audiobook/AudiobookBookDetailsView.test.tsx src/views/audiobook/AudiobookLibraryView.test.tsx
pnpm --filter @lumoralingo/mobile test src/services/AudiobookPlaybackService.test.ts src/services/AudiobookProgressService.test.ts src/services/AudiobookDownloadService.test.ts src/services/AudiobookStudyBasketService.test.ts src/services/MobileAudioOwnership.test.ts
pnpm exec playwright test --config apps/web/playwright.pwa.config.ts apps/web/e2e-pwa/audiobook-browser-scope.spec.ts
```

Use [Desktop Runtime](desktop-runtime-release.md) for Electron checks and
[Media3 automation](mobile-podcast-android-media3-automation.md) for native
background qualification. Storybook is visual evidence only; it does not prove
offline storage or background playback. Exercise publisher redirects, omitted
credentials, unknown-length completion, truncation, cancellation, storage errors,
one broken-link refresh, and bounded relay separately. Real backend/provider/
proxy/ASR boundaries are required to establish direct transfer and URL-first
transcription; transport mocks do not establish native network or suspended-JS
behavior.

Put a focused Vitest file filter directly after the script name. Pass
`--verbose` when detailed passing output is useful. Install Playwright Chromium
before its first local run:

```powershell
pnpm --filter @lumoralingo/web exec playwright install chromium
pnpm --filter @lumoralingo/web test src/utils/mediaUrl.test.ts
pnpm --filter @lumoralingo/mobile test src/features/reading/readingSentenceStudy.test.ts
```

## Mobile RNTL Contracts

Mobile behavior and contract tests use two required runners:

- Formal Jest/RNTL owns migrated user-facing UI and route behavior in
  `*.jest.test.{ts,tsx}` through `test:jest`.
- Vitest owns pure logic, scripts, style/route guardrails, and explicitly retained
  adapter contracts through `test`. Its `logic` project runs scripts and the
  migrated pure tab-bar contract without RNTL setup; `native-adapters` scopes
  the retained source-suite RNTL interception and asynchronous cleanup. Expand
  the Node lane incrementally, verifying each moved adapter rather than
  changing native setup for every suite at once.
- Migration-spike commands/fixtures are retired; formal Jest owns route helpers,
  Expo Router fixtures and native component rendering.

Jest tests import `@testing-library/react-native`. Retained Vitest adapter tests
import `@testing-library/react-native/pure` because the setup patches its CommonJS
React Native path. Do not add direct `react-test-renderer`, `renderWithAct`, or
renderer-warning suppression to source tests.

The Vitest RNTL setup must await `cleanupAsync()` after each test. The pinned
RNTL schedules asynchronous unmount callbacks even for `render()`; synchronous
cleanup can overlap `act` scopes and make the next test fail as if its renderer
were unmounted.

Mobile's Babel test environment transforms dynamic imports to CommonJS for Jest;
Metro retains its own native import handling outside tests. Keep real bundled
locale loading in Jest setup and locale tests—do not replace it with an eager
all-locale mock or enable unsupported VM-module behavior to hide transform gaps.

Global infrastructure lives in `apps/mobile/vitest.config.ts` and
`apps/mobile/src/test/`:

| Concern                         | Owner                             |
| ------------------------------- | --------------------------------- |
| Minimal React Native host shims | `reactNativeTestingMocks.tsx`     |
| Vite native-module aliases      | `vitest.config.ts`                |
| RNTL CommonJS patch and cleanup | `setupRntl.ts`                    |
| Stable shared providers         | `renderWithProviders.tsx`         |
| Jest runtime                    | `jest.config.cjs`, `jestSetup.ts` |

Keep shared mocks minimal and deterministic. Assertions that inspect calls
provide runner-local `vi.fn()` or `jest.fn()` mocks. Router, auth, store, SSE,
and feature services normally stay local to each test until at least two tests
need the same stable seam.

Prefer queries in this order: accessibility role/name, label, placeholder,
visible text, display value, then `testID`. Use `testID` for non-text native
controls, repeated virtualized rows, and intentionally hidden test surfaces.
Use `setupUser()` for ordinary flows and `fireEvent` for low-level layout,
scroll, image, or responder events. Assert user-visible outcomes, not private
props or style-object identity, except in narrowly scoped adapter contracts.

## Web Behavior Contracts

Web behavior tests use `*.behavior.test.{ts,tsx}` under `apps/web/src/**`,
`apps/web/vitest.ui.config.ts`, jsdom, and `apps/web/src/test/setup.ts`. Keep the
default Web Vitest suite Node-oriented; it intentionally excludes behavior and
E2E files.

Web and Mobile Vitest configurations bound thread pools to at most four workers,
leaving one CPU slot when host capacity permits (minimum one worker). Unrestricted
CPU-derived fan-out can starve cold imports, native-component transforms, and real
SQLite fixtures. Keep assertions and deadlines intact; use `--maxWorkers` only for
an explicit host capacity experiment. Mobile Jest also caps its pool at four
workers and no more than half of available host capacity (minimum one). The Jest
runner normalizes the legacy `--maxWorkers=50%` package default to that bounded
budget; explicit numeric CLI limits remain available for capacity experiments.

At least one representative test should perform a real user/DOM event. For
scroll-reader navigation and deduplication, supply a controlled
`IntersectionObserver`; jsdom zero rectangles are not page geometry. Await React
`act` for externally dispatched bridge messages and restore observer overrides
in `finally`.

`apps/web/tsconfig.eslint.json` is the ESLint-only project for source, test
configuration, and Playwright files. Do not broaden the application tsconfig
just to satisfy parser-project coverage.

## Performance Regression Contracts

Protect measured optimizations with deterministic work bounds plus behavioral
counterchecks, not millisecond assertions. Device timing follows
[Mobile React Profiler](mobile-react-profiler.md).

| Mechanism              | Structural assertion                                           | Correctness countercheck                                                    |
| ---------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Immutable preparation  | Repeated consumers reuse normalized snapshots.                 | Replaced input recomputes; snapshots cannot corrupt each other.             |
| Virtualized lists      | Initial mounted rows are bounded; unchanged rows skip updates. | Later rows remain reachable and callbacks stay current.                     |
| Local selection        | Only affected items change identity or labels.                 | Selection, accessibility, locale, and theme still update.                   |
| Independent queries    | Range changes do not refetch/remount unrelated resources.      | Late responses cannot overwrite the current range.                          |
| Polling/status owner   | Only one active cycle/owner remains after restarts.            | Failure releases the gate; later ticks resume; disposal blocks publication. |
| Scoped in-flight reads | Old completion cannot publish or clear a new runtime's work.   | Default reads share; explicit signals/headers/revisions stay isolated.      |
| Publication cleanup    | Unrelated state does not clear owned resources.                | Unmount and real resource changes still clean up.                           |

Draft initialization tests must cover input arriving before passive effects,
including asynchronously arriving options. Virtualization tests must prove both
bounded mounted targets and reachability; a mock that renders all `data` cannot
establish the bound. A new shared subscription seam must test live delivery in
every affected consumer, not only provide a no-op mock.

## Runtime E2E

| Platform | Location               | Contract                                                                                                |
| -------- | ---------------------- | ------------------------------------------------------------------------------------------------------- |
| Web      | `apps/web/e2e/`        | Critical browser flows with explicit API mocks that fail unexpected calls.                              |
| Mobile   | `apps/mobile/maestro/` | Native launch, route guards, authenticated shells, selected real-content flows, and isolated mutations. |
| Desktop  | `apps/desktop/`        | Electron-only preload, IPC, sidecar, security, and packaged-runtime behavior.                           |

Web Playwright defaults to one browser worker against the shared Vite server,
including the local pre-commit gate and CI. CPU-derived fan-out can saturate cold module transforms and cause unrelated
bootstrap/reader timeouts. Keep assertions/deadlines intact; use `--workers` only
when deliberately verifying a different host capacity. For stale optimized-worker
504s, use the isolated-port workflow in
[Local Environment Troubleshooting](local-environment-troubleshooting.md).

Playwright may reuse Vite on port 5173. If a test depends on a compile-time flag,
the existing server must have that flag or be stopped so Playwright starts the
correct server. API mocks return the minimum realistic response for known routes
and fail every unexpected `/api/**` request. Cache-restoration tests should hold
business HTTP responses and assert current accessible interactions, not obsolete
third-party chunk names or DOM replacement details. Background OCR mismatch
checks stay quiet while rejecting foreign results; only an explicit scan owns
scan-failure feedback. Retry fixtures must keep their failure active until the
explicit action, since an initial request can legitimately be retired during
resume or owner setup. Still assert bounded reads and no automatic retry loop.

Maestro installation, focused flows, and regression bundles are maintained in
`apps/mobile/maestro/README.md`. Package wrappers prepare Android and ADB reverse;
on iOS invoke Maestro with the simulator UDID. Ordinary scripts do not start
Metro or install the native app. `test:e2e:cache` is a separate Node/Argent
harness, not a Maestro flow: validate its concrete script entry rather than
requiring YAML or Maestro keyboard preparation. Selector guards must follow
shared pager delegation (`testIDPrefix` plus the shared tab-ID template), not
require every domain wrapper to duplicate the native control.

Keep Mobile suites separated by environment ownership:

- anonymous regression is backend-free;
- authenticated regression uses a development account but no seeded content;
- seeded regression owns an isolated `CONTENT_ROOT` and deterministic index;
- mutation regression runs only through
  `pnpm test:mobile:learning-mutation-e2e`, which owns and cleans its PostgreSQL
  database, backend, account, filesystem, cache, ADB mapping, and postcondition.

Never run mutation YAML directly against a shared development backend. Run
Maestro sequentially on one device and prefer one invocation per bundle. ADB or
Maestro driver loss during overlapping/long runs should be reproduced with the
same flow alone before changing product selectors.

Assertions prefer stable screen IDs, roles, short labels, and final actionable
controls. Avoid exact generated prose, account-history metrics, randomized
content, OS share sheets, or offscreen section headings. Auth and navigation
flows assert state/route contracts; rich media behavior belongs to suites that
own its fixtures.

For local environment and device failures see
[Local Environment Troubleshooting](local-environment-troubleshooting.md),
[Mobile CDP/ADB Debugging](mobile-cdp-adb-debugging.md), and the Maestro README.

### Argent Test Worktrees

Only when worktree testing is explicitly requested, create the Argent sibling
with `pnpm argent:worktree -- <feature-branch>` and start the coding agent in the
printed directory. Before opening a PR to `dev`, drop the temporary Argent setup
commit and verify the PR diff contains no Argent environment files.

## Fixtures And Mocks

Use the smallest realistic fixture that reaches the intended state.

- Web Testing Library mocks normally stay local to the test file.
- RNTL globals cover only host components, safe area, and required native-module
  shims; feature services remain local.
- Playwright mocks reject unexpected backend calls instead of returning `{}`.
- Real-content fixtures are deterministic and owned by an isolated environment.
- iOS native controls require real hierarchy/device verification; a permissive
  RNTL picker mock is not native evidence.

## Anti-Patterns And Migration

- Do not test UI behavior with source-string assertions or server-rendered
  snapshots.
- Do not traverse `react-test-renderer` trees for new Mobile behavior tests.
- Do not move every Web test to jsdom; pure logic stays in the Node path.
- Do not add workspace gates for packages that have no stable scripts.

When touching a legacy implementation-detail test, add behavior coverage before
removing it if the old test blocks refactoring or missed a user-visible bug. Keep
fast deterministic pure-logic coverage unchanged.

## Quarantine And CI Policy

Never silently skip or quarantine a failing test. A temporary quarantine records
the file/job, exact command, failure mode, first-seen date, owner, reason, target
removal date, and an objective removal criterion in the relevant playbook or
workflow comment. Fixing the failure is preferred; quarantine is only for a
verified environment limitation or explicit temporary product decision.

`.github/workflows/frontend-mobile-tests.yml` runs explicit Web/Mobile commands,
Shared/API/i18n/token contracts and typechecks. The
[backend workflow](backend-testing.md#default-gate-expectations) runs separately.
Direct package commands do not traverse Turbo dependencies; these lanes are
explicit, not implied by a green frontend job. Local `test:ci` schedules
Web/Mobile tasks serially through Turbo, whose `^test` edges also select their
workspace dependency tests; `scripts/test.ps1` additionally selects backend tests.
The separate Playwright job runs the maintained browser journeys after Chromium
installation. `@smoke` selects critical cases from those same owners, not a
second mock server. PostgreSQL, providers, production PWA, Electron and Maestro
remain distinct opt-in/runtime tiers; frontend CI is not proof of those tiers.
`scripts/test.ps1` runs `pnpm test:ci` before backend unit tests and does not add
environment-dependent Python E2E by default.
