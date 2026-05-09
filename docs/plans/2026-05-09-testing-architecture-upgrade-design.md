# Testing Architecture Upgrade Design

> Status: approved design baseline. Do not implement from this file directly; create an implementation plan first.

## Goal

Upgrade frontend and mobile testing from mostly logic/static guardrails into a layered test architecture that catches real user-facing failures.

The first phase should establish the full chain of tools and CI gates while keeping migration incremental. Existing Vitest logic tests remain valuable; the gap is UI behavior, browser/runtime behavior, and enforceable CI coverage.

## Current Findings

- Web has broad Vitest coverage, and the current web suite passes locally.
- Mobile has broad Vitest coverage, but the current mobile suite is red in the working tree.
- Existing GitHub Actions do not run web or mobile tests on normal PRs.
- `scripts/test.ps1` sounds like an all-test command but only runs Python e2e/backend tests.
- Web UI tests often use `renderToString`, `renderToStaticMarkup`, or source-string checks. These catch static markup regressions but do not exercise browser behavior, user interactions, effects, focus, routing, or layout observers.
- Mobile UI tests heavily use deprecated `react-test-renderer` and inspect props/tree structure. This is useful for a few structural guards but weak for user behavior.
- Pure TypeScript logic tests are generally useful and should stay.
- Desktop already has Electron smoke/runtime entrypoints, but this first phase focuses on Web SPA and Mobile test architecture. Electron-specific smoke coverage remains a Phase 1.5 track, not an implicit Playwright SPA substitute.

## Selected Approach

Use a staged full-chain approach.

Phase 1 introduces the full architecture: Web Testing Library, Playwright smoke tests, React Native Testing Library, Maestro smoke flows, and CI scripts. It does not rewrite all existing tests.

This gives every future frontend/mobile change the correct test layer while keeping the initial implementation small enough to stabilize.

## Testing Layers

### 1. Logic And Contract Tests

Tooling: Vitest in Node.

Scope:

- Pure utilities.
- State reducers/builders.
- API payload and URL builders.
- Cross-platform shared logic.
- Static architecture guardrails.

Guidance:

- Keep current useful tests in this layer.
- Do not use this layer to prove UI interactions work.
- Name new intent-specific tests with `*.contract.test.ts` or `*.guard.test.ts` where helpful.

### 2. Web Component Behavior Tests

Tooling: Vitest, `jsdom`, `@testing-library/react`, `@testing-library/user-event`.

Scope:

- Visible UI states.
- Click/input/keyboard flows.
- Loading, empty, and error states.
- Router/provider integration around a component when full e2e is unnecessary.

Guidance:

- Do not switch the entire existing Web Vitest suite to `jsdom` by default.
- Keep existing contract/guard/source-scan tests in the Node environment unless a test explicitly needs DOM APIs.
- Use one of these patterns for behavior tests: a dedicated `vitest.ui.config.ts`, Vitest projects, or file-level `@vitest-environment jsdom` docblocks.
- Prefer user-visible queries over class names or internal props.
- Prefer `userEvent` over direct callback invocation.
- Use `data-testid` sparingly, only when accessible queries are not stable enough.
- Keep `renderToString` only for intentional SSR/static markup guards.
- Source-string assertions should be reserved for explicit architecture scans, not component behavior.

### 3. Mobile Component Behavior Tests

Tooling: Vitest, `@testing-library/react-native`.

Scope:

- Press and text input behavior.
- Modal/sheet visibility.
- Loading, empty, and error states.
- Navigation callback behavior.
- Native Reading and Podcast component interactions that do not require a real device.

Guidance:

- React Native Testing Library still runs on top of the React Native test renderer, but it exposes a user-oriented API. The rule is: do not directly use `react-test-renderer` for new tree/props implementation-detail UI behavior tests.
- Keep existing `react-test-renderer` tests temporarily, especially for structural guardrails.
- Add a shared `renderWithProviders` helper for safe area, router, store, and query-client setup.
- Prefer testing what the user sees or does, not internal React tree shape.
- First-phase RNTL coverage must include at least one real high-value screen or component that needs provider/native-module mocking, not only an isolated static component.

### 4. Web Runtime Smoke Tests

Tooling: Playwright.

Scope:

- Public login smoke: `/login` loads and the primary login action is visible.
- Authenticated shell smoke: `/nav` loads with seeded or mocked auth/backend state and primary navigation is visible.
- Reading opens and core lookup entry works.
- Podcast entry/playback route smoke.
- Review entry smoke.

Guidance:

- Keep first-phase Playwright tests smoke-level and stable.
- Do not duplicate all component tests in Playwright.
- Define a backend state strategy per smoke test: public route, Playwright route mock, or deterministic seeded state.
- Do not let smoke tests depend on external services or arbitrary local user data.

### 5. Mobile Runtime Smoke Tests

Tooling: Maestro.

Scope:

- App launches and login screen is reachable.
- Tab navigation works.
- Reading entry opens.
- Podcast entry opens.
- Review entry opens.

Guidance:

- Use the real app id from `apps/mobile/app.json`: `com.lumoralingo.practice`.
- Do not use `assertVisible` with `.*` as the substantive assertion. Assert stable screen text or a stable id.
- Start as manual/dispatch or nightly until the simulator/device environment is stable.
- Promote to PR smoke only after flake rate is acceptable.
- Keep flows short and user-path oriented.

### 6. Desktop Shell Smoke Tests

Tooling: existing Electron smoke/runtime scripts, with Playwright Electron API as a future option.

Scope:

- Existing desktop smoke and runtime e2e commands remain relevant: `pnpm test:desktop:smoke` and `pnpm test:desktop:e2e`.
- Phase 1 does not add new Electron tests.
- Phase 1.5 should add or strengthen Electron launch smoke for preload, IPC, window boot, and desktop-specific runtime boundaries.

Guidance:

- Web Playwright tests cover browser SPA behavior only. They do not prove Electron preload, IPC, sidecar startup, or desktop window lifecycle.

## Tooling And Directory Conventions

### Web

- Add explicit browser-like test config only for behavior tests, preferably `apps/web/vitest.ui.config.ts`, or use Vitest projects/file-level `@vitest-environment jsdom`.
- Keep Node-based logic/contract/guard tests on the existing default `vitest run` path unless implementation proves a single config with projects is cleaner.
- Keep existing `*.test.ts` and `*.test.tsx` colocated with source files.
- Add Testing Library setup under `apps/web/src/test/` when needed.
- Add Playwright tests under `apps/web/e2e/`.

### Mobile

- Keep `apps/mobile/src/test/render.tsx` for existing legacy tests.
- Add `apps/mobile/src/test/renderWithProviders.tsx` for React Native Testing Library.
- Keep unit tests colocated with source files.
- Add Maestro flows under `apps/mobile/maestro/` or `apps/mobile/e2e/`; choose one path during implementation and document it.

### Scripts

Use script names that communicate cost and scope.

- `pnpm test`: workspace JS unit/contract tests through Turbo.
- `pnpm test:ci`: fast CI gate using explicit stable filters during Phase 1. Do not rely on broad root `pnpm test && pnpm typecheck && pnpm lint` until all workspace package scripts are stable and intentionally in scope.
- `pnpm --filter @lumoralingo/web test:ui`: web component behavior tests if separated from unit tests.
- `pnpm --filter @lumoralingo/web test:e2e`: Playwright smoke tests.
- `pnpm --filter @lumoralingo/mobile test:ui`: mobile RNTL tests if separated from unit tests.
- `pnpm --filter @lumoralingo/mobile test:e2e`: Maestro flow runner when available.

If `scripts/test.ps1` remains, it must either call the real fast CI gate or be renamed/documented as backend-specific.

## CI Design

### Required PR Gate

Run on pull requests:

- Install dependencies.
- `pnpm --filter @lumoralingo/web test`.
- `pnpm --filter @lumoralingo/web test:ui`.
- `pnpm --filter @lumoralingo/mobile test` only after existing mobile red tests are fixed or formally quarantined with owner, reason, and removal criteria.
- `pnpm --filter @lumoralingo/web typecheck`.
- `pnpm --filter @lumoralingo/mobile typecheck`.
- `pnpm --filter @lumoralingo/web lint`.
- `pnpm --filter @lumoralingo/mobile lint`.
- Existing backend/security checks from `security-guardrails.yml`.

### E2E Gate

First phase:

- Playwright public login smoke and authenticated shell smoke can run on PR once stable.
- Playwright CI should preserve trace/report artifacts when failures occur.
- Maestro should start as `workflow_dispatch` or nightly. Phase 1 Maestro targets a development/native build, not plain Expo Go; if only Expo Go is available, document the alternate launch/deep-link flow separately and keep it non-required.

Promotion rule:

- Promote Maestro smoke to PR required only after simulator setup and flake rate are acceptable.

## Migration Rules

New tests should follow these defaults:

- Pure logic: Vitest plain.
- Web UI behavior: Testing Library.
- Mobile UI behavior: React Native Testing Library.
- Browser runtime flow: Playwright.
- Device/app runtime flow: Maestro.
- Static architecture guard: Vitest or script-based scan.

Avoid adding these for new UI behavior tests:

- `renderToString` as proof of interaction.
- Source-string checks for component behavior.
- `react-test-renderer` tree/prop assertions for new mobile UI behavior.
- Direct callback invocation when a user event can express the same behavior.

Existing tests are not all migrated at once. When touching a UI area, add behavior coverage in the right layer before expanding static/implementation-detail assertions.

## First-Phase Coverage Targets

Web representative targets:

- One public auth/login behavior test.
- One `/nav` or Reading behavior test that exercises user-visible state or interaction, not only static loading markup.
- At least one Web behavior test must use `userEvent` or a real DOM event; do not satisfy both targets with render-only `getByText` assertions.
- One Playwright public login smoke.
- One Playwright authenticated `/nav` shell smoke using route mock or deterministic seeded state.
- Reading lookup entry behavior.
- Podcast playback entry behavior.
- Review entry behavior.

Mobile representative targets:

- One auth/login RNTL behavior test.
- One Reading or tab-entry RNTL behavior test using the shared provider/native mock strategy.
- One Maestro launch smoke using `com.lumoralingo.practice` and stable visible text/id.
- Native Reading lookup/marker entry behavior.
- Podcast detail/player entry behavior.
- Review entry behavior.

## Non-Goals

- Rewriting all existing UI tests in one pass.
- Replacing useful pure Vitest tests.
- Building exhaustive E2E coverage for every feature.
- Moving backend pytest into Turbo in the first pass.
- Solving unrelated mobile red tests without a separate root-cause pass.
- Adding new Electron shell tests in Phase 1. Existing desktop smoke/e2e commands remain in place; stronger Electron launch/preload/IPC coverage is Phase 1.5.

## Risks And Mitigations

Risk: E2E tests become flaky and slow.
Mitigation: keep first E2E scope smoke-only, split PR/nightly gates, and promote only after stability.

Risk: Testing Library setup causes large mock duplication.
Mitigation: centralize provider/test setup helpers and keep route-level integration tests sparse.

Risk: Existing red mobile tests block CI adoption.
Mitigation: fix them first or explicitly quarantine with owner, reason, and removal criteria. Prefer fixing over skipping.

Risk: Web behavior tests slow or contaminate Node guard tests if all tests switch to `jsdom`.
Mitigation: keep environment split explicit through `test:ui`, Vitest projects, or per-file environment docblocks.

Risk: Developers keep writing implementation-detail UI tests.
Mitigation: add a testing playbook and code review checklist that maps test intent to the required layer.

## Documentation Updates Needed

- Add a testing architecture playbook under `docs/playbooks/` or update an existing verification playbook.
- Document test layer selection rules.
- Document local commands and CI commands.
- Document the migration policy for legacy `renderToString` and `react-test-renderer` tests.
- Document the quarantine policy for red tests before they can be excluded from required gates.
- Document Electron Phase 1.5 scope so Web Playwright is not mistaken for desktop-shell coverage.

## Success Criteria

- New PR workflow runs web/mobile tests and typechecks.
- New PR workflow uses explicit package filters for Phase 1 gates.
- Mobile test gate is enabled only after the suite is green or formally quarantined.
- At least two Web Testing Library behavior tests exist: public auth/login and one `/nav` or Reading behavior target, with at least one real interaction via `userEvent` or DOM events.
- At least two React Native Testing Library behavior tests exist: auth/login and one Reading or tab-entry target.
- Playwright smoke infrastructure exists with public login and authenticated `/nav` shell flows.
- Maestro flow infrastructure exists with real app id and stable assertion.
- Testing playbook explains which test layer to use and which patterns to avoid.
