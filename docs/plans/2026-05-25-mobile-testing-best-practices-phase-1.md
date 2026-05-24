# Mobile Testing Best Practices Phase 1 Implementation Plan

> **For OpenCode:** Coordinate implementation with coarse-grained subagents. Do not use git worktrees in this repository.

**Goal:** Move the mobile test architecture closer to Expo/RNTL best practices while keeping the current green Vitest-based gate stable.

**Architecture:** Keep Vitest as the fast local/CI runner. Strengthen the shared React Native test harness, migrate a small high-signal set of renderer tests to React Native Testing Library, and add route/E2E documentation guardrails without adding device-based CI yet.

**Tech Stack:** Expo SDK 55, React Native 0.83, React 19, Expo Router, Vitest, React Native Testing Library, Maestro.

---

## Scope

This phase is intentionally small enough to finish and verify in one coordinated run. It does not attempt to migrate every legacy `react-test-renderer` test. It creates a safer path for future migrations and converts representative tests that prove the pattern.

## Task 1: Shared RNTL/Vitest Foundation

**Files:**
- Modify: `apps/mobile/src/test/reactNativeTestingMocks.tsx`
- Modify: `apps/mobile/src/test/reactNativeModuleMock.tsx`
- Modify: `apps/mobile/src/test/renderWithProviders.tsx`
- Modify: `apps/mobile/src/test/setupRntl.ts`
- Modify: `docs/playbooks/frontend-mobile-testing.md`

**Work:**
- Expand central RN mocks for common components/APIs that tests currently recreate locally, especially `FlatList`, `Image`, `InteractionManager`, `useWindowDimensions`, and lightweight event APIs.
- Keep cleanup explicit through `@testing-library/react-native/pure`.
- Add a small `setupUser()` helper in the shared render utility if compatible with current RNTL/Vitest.
- Document the project convention: Vitest remains the runner; RNTL is the default for new UI behavior tests; `react-test-renderer` is legacy-only.

**Verification:**
- `pnpm --filter @lumoralingo/mobile test`
- `pnpm --filter @lumoralingo/mobile typecheck`

**Commit:** `test(mobile): strengthen shared rntl harness`

## Task 2: Representative Renderer-To-RNTL Migrations

**Files:**
- Modify: `apps/mobile/src/components/PlayerBar.test.tsx`
- Modify: `apps/mobile/src/components/nav/NavCards.test.tsx`
- Modify: `apps/mobile/src/features/reading/native/ReadingLookupSheet.test.tsx` or consolidate into its RNTL sibling if cleaner

**Work:**
- Replace renderer tree traversal/stringified snapshots with RNTL queries.
- Use visible text and accessibility labels where available.
- Use `fireEvent` for native press behavior; use `userEvent` only if stable with the current harness.
- Do not weaken existing behavioral coverage.

**Verification:**
- `pnpm --filter @lumoralingo/mobile exec vitest run src/components/PlayerBar.test.tsx src/components/nav/NavCards.test.tsx src/features/reading/native/ReadingLookupSheet.test.tsx src/features/reading/native/ReadingLookupSheet.behavior.test.tsx`
- `pnpm --filter @lumoralingo/mobile test`

**Commit:** `test(mobile): migrate representative ui tests to rntl`

## Task 3: Route Contract And Maestro Guardrails

**Files:**
- Modify or create: `apps/mobile/src/navigation/routeFiles.test.ts`
- Modify: `apps/mobile/src/navigation/routes.test.ts`
- Modify: `apps/mobile/src/utils/mobileRouteMapper.test.ts`
- Modify: `apps/mobile/package.json`
- Modify: `apps/mobile/maestro/README.md`
- Modify: `docs/playbooks/frontend-mobile-testing.md`

**Work:**
- Add a route contract smoke that checks representative Expo Router route files exist for dynamic routes used by navigation helpers.
- Keep this at filesystem/contract level rather than mounting the full Expo Router root layout.
- Clarify Maestro scripts and manual/nightly expectations. Do not add Maestro to required PR CI in this phase.

**Verification:**
- `pnpm --filter @lumoralingo/mobile run lint:routes`
- `pnpm --filter @lumoralingo/mobile exec vitest run src/navigation/routes.test.ts src/navigation/routeFiles.test.ts src/utils/mobileRouteMapper.test.ts`
- `pnpm --filter @lumoralingo/mobile test`
- `pnpm --filter @lumoralingo/mobile lint`

**Commit:** `test(mobile): add route and maestro guardrails`

## Final Verification

Run from the repository root:

```powershell
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile lint
```

Before each commit, inspect `git status` and `git diff`. Stage only files touched by the corresponding task.
