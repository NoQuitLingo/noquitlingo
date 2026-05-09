# Testing Architecture Upgrade Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.
> **Repo constraint:** Do not create commits, use git worktrees, or dispatch implementation subagents unless the user explicitly asks.

**Goal:** Add a full-chain frontend/mobile testing architecture that catches UI behavior and runtime smoke failures, not just pure logic regressions.

**Architecture:** Keep existing Vitest logic tests. Add Testing Library for Web behavior tests, React Native Testing Library for Mobile behavior tests, Playwright for Web smoke flows, Maestro for Mobile smoke flows, and CI scripts that make the fast gates enforceable. Migrate legacy implementation-detail UI tests incrementally rather than rewriting all of them.

**Tech Stack:** React/Vite/Vitest, Expo React Native/Vitest, Testing Library, React Native Testing Library, Playwright, Maestro, pnpm/Turborepo, GitHub Actions.

---

## Reference Documents

- Design: `docs/plans/2026-05-09-testing-architecture-upgrade-design.md`
- Current verification playbook: `docs/playbooks/post-change-verification.md`
- Mobile architecture constraints: `docs/playbooks/mobile-architecture.md`
- Root agent memory: `AGENTS.md`

## Current Baseline To Preserve

- Web unit suite currently passes with `pnpm --filter @lumoralingo/web test`.
- Web and mobile typechecks currently pass.
- Web and mobile lint currently pass with warnings.
- Mobile unit suite is currently red; do not wire it into a required CI gate until it is green or explicitly quarantined with owner/reason/removal criteria.
- Desktop already has `pnpm test:desktop:smoke` and `pnpm test:desktop:e2e`; this plan does not replace Electron shell coverage with Web Playwright SPA coverage.

## Task 0: Baseline Audit And Gate Matrix

**Files:**

- Read: `package.json`
- Read: `turbo.json`
- Read: `apps/web/package.json`
- Read: `apps/mobile/package.json`
- Read: `apps/desktop/package.json`
- Read: `.github/workflows/*.yml`
- Create or update later: `docs/playbooks/frontend-mobile-testing.md`

**Step 1: Record current package scripts**

Inspect root, web, mobile, desktop, api, shared, store, and ui-tokens package scripts. Record which packages have stable `test`, `typecheck`, and `lint` scripts.

**Step 2: Run current fast checks**

Run:

```powershell
pnpm --filter @lumoralingo/web test
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/web lint
pnpm --filter @lumoralingo/mobile test
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile lint
pnpm --filter @lumoralingo/api test
pnpm --filter @lumoralingo/shared test
```

Expected: document exact pass/fail status. Do not proceed as if mobile tests are green unless the command exits 0.

**Step 3: Define Phase 1 CI gate matrix**

Create a small matrix for the implementation notes/playbook:

| Package | Required PR Gate | Condition |
| --- | --- | --- |
| `@lumoralingo/web` | test, typecheck, lint, later Playwright smoke | Required once local green |
| `@lumoralingo/mobile` | test, typecheck, lint | `test` requires Task 1 green or formal quarantine |
| `@lumoralingo/api` | test | Required if root CI script includes JS package tests |
| `@lumoralingo/shared` | test | Required if root CI script includes JS package tests |
| `@lumoralingo/desktop` | existing smoke/e2e | Phase 1.5 or existing desktop workflows |

**Step 4: Do not broaden scope implicitly**

Do not add store/ui-tokens test/typecheck gates unless their scripts exist and are green. If they are out of Phase 1, document why.

## Task 1: Stabilize Existing Mobile Vitest Suite

**Files:**

- Inspect/modify as needed: `apps/mobile/src/lib/authenticatedSse.ts`
- Inspect/modify as needed: `apps/mobile/src/lib/authenticatedSse.test.ts`
- Inspect/modify as needed: `apps/mobile/src/features/reading/resume.ts`
- Inspect/modify as needed: `apps/mobile/src/features/reading/resume.test.ts`
- Inspect/modify as needed: `apps/mobile/src/features/reading/useReadingTracker.tsx`
- Inspect/modify as needed: `apps/mobile/src/features/reading/useReadingTracker.test.tsx`
- Inspect/modify as needed: `apps/mobile/src/features/reading/native/NativeSentenceStyle.ts`
- Inspect/modify as needed: `apps/mobile/src/features/reading/native/NativeSentenceStyle.test.ts`

**Step 1: Reproduce focused failures**

Run:

```powershell
pnpm --filter @lumoralingo/mobile exec vitest run src/lib/authenticatedSse.test.ts src/features/reading/resume.test.ts src/features/reading/useReadingTracker.test.tsx src/features/reading/native/NativeSentenceStyle.test.ts
```

Expected: FAIL with the existing 9 failing assertions.

**Step 2: Investigate root cause before fixing**

For each failed file, compare the failed assertion with current implementation. Do not update expectations until confirming the current behavior is intentional and product-correct.

Known failure categories:

- SSE token leakage between test cases or implementation calls.
- Reading resume `waitForInteractions` behavior changed from expected immediate resume.
- Reading collocation window size changed from expected rich window.
- Reading progress save no longer emits content progress event.
- Native phrase highlight style no longer matches the expected visible border/padding contract.

**Step 3: Apply minimal fixes**

Fix the implementation when the test reflects the intended contract. Fix the test setup only when leakage/mock isolation is the root cause. Do not skip tests.

**Step 4: Verify focused failures are resolved**

Run the focused command from Step 1.

Expected: PASS.

**Step 5: Verify full mobile suite**

Run:

```powershell
pnpm --filter @lumoralingo/mobile test
```

Expected: PASS before adding mobile CI gate.

## Task 2: Add Web Testing Library Infrastructure

**Files:**

- Modify: `apps/web/package.json`
- Create: `apps/web/vitest.ui.config.ts`
- Create: `apps/web/src/test/setup.ts`
- Create: `apps/web/src/views/auth/LoginPage.behavior.test.tsx` or another auth/login behavior target found during implementation.
- Create: one additional `/nav` or Reading behavior test, for example `apps/web/src/views/navDashboard/<target>.behavior.test.tsx` or `apps/web/src/components/reading/<target>.behavior.test.tsx`.

**Step 1: Write failing Web behavior tests**

Add at least two Testing Library tests:

- One public auth/login behavior test.
- One `/nav` or Reading behavior test that exercises user-visible state or interaction.

Do not use only a static loading skeleton as the representative behavior test unless there is no better target after inspection.

Example shape:

```tsx
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

describe("Nav dashboard behavior", () => {
  it("shows the loading state using accessible text", () => {
    render(<NavDashboardLoadingSkeleton />);

    expect(screen.getByText(/loading home dashboard/i)).toBeTruthy();
  });
});
```

**Step 2: Run test to verify it fails before tooling exists**

Run:

```powershell
pnpm --filter @lumoralingo/web exec vitest run --config vitest.ui.config.ts
```

Expected: FAIL because `vitest.ui.config.ts`, Testing Library/jsdom setup, or dependencies are missing.

**Step 3: Add dependencies**

Run:

```powershell
pnpm --filter @lumoralingo/web add -D @testing-library/react @testing-library/user-event @testing-library/jest-dom jsdom
```

**Step 4: Add UI-only Vitest config**

Create `apps/web/vitest.ui.config.ts` with jsdom environment and setup file. Do not switch the entire existing Web suite to jsdom. Existing `pnpm --filter @lumoralingo/web test` should continue to run Node-oriented logic/contract/guard tests unless a later project config deliberately splits both environments.

Expected shape:

```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    globals: false,
    include: ["src/**/*.behavior.test.{ts,tsx}"],
    setupFiles: ["./src/test/setup.ts"],
  },
});
```

**Step 5: Add setup file**

Create `apps/web/src/test/setup.ts`:

```ts
import "@testing-library/jest-dom/vitest";
```

**Step 6: Verify behavior test passes**

Run:

```powershell
pnpm --filter @lumoralingo/web exec vitest run --config vitest.ui.config.ts
```

Expected: PASS.

**Step 7: Add package script**

Add to `apps/web/package.json`:

```json
"test:ui": "vitest run --config vitest.ui.config.ts"
```

**Step 8: Verify existing web suite still passes in Node-oriented path**

Run:

```powershell
pnpm --filter @lumoralingo/web test
pnpm --filter @lumoralingo/web test:ui
```

Expected: both PASS.

## Task 3: Add Mobile React Native Testing Library Infrastructure

**Files:**

- Modify: `apps/mobile/package.json`
- Create: `apps/mobile/src/test/renderWithProviders.tsx`
- Create or modify one auth/login RNTL behavior test.
- Create or modify one Reading or tab-entry RNTL behavior test.

**Step 1: Write failing RNTL behavior tests**

Choose two representative targets:

- Auth/login behavior, because it exercises screen-level dependencies and user-visible form/action state.
- Reading or tab-entry behavior, because it exercises a high-value app path.

Do not satisfy this task with only a static leaf component that has no providers, mocks, or runtime-adjacent dependencies. RNTL is acceptable even though it uses the RN test renderer internally; avoid direct `react-test-renderer` tree/props assertions for these new behavior tests.

Example shape:

```tsx
import { render, screen } from "@testing-library/react-native";
import { describe, expect, it } from "vitest";

describe("LoginScreen behavior", () => {
  it("renders the login action", () => {
    render(<LoginScreen />);

    expect(screen.getByText(/login/i)).toBeTruthy();
  });
});
```

**Step 2: Run test to verify it fails before tooling exists**

Run the focused test with `pnpm --filter @lumoralingo/mobile exec vitest run <path>`.

Expected: FAIL because RNTL is missing or provider setup is incomplete.

**Step 3: Add dependency**

Run:

```powershell
pnpm --filter @lumoralingo/mobile add -D @testing-library/react-native
```

**Step 4: Add provider-aware render helper**

Create `apps/mobile/src/test/renderWithProviders.tsx`. Start with the real wrappers needed by the two representative tests, not a permanently empty helper. Centralize shared mocks/wrappers for safe area, router, store, query client, and common Expo/RN native shims when those dependencies are needed.

Expected shape:

```tsx
import type React from "react";
import { render } from "@testing-library/react-native";

export function renderWithProviders(element: React.ReactElement) {
  return render(element);
}
```

If a dependency cannot be wrapped cleanly, use a local `vi.mock` and document why. Do not duplicate large mock scaffolds across tests.

**Step 5: Document RNTL mock strategy**

Record in the later testing playbook which mocks are global helper concerns and which should remain local to a test. Include Expo Router, safe area, AsyncStorage, Reanimated/Gesture Handler, store selectors, and native module boundaries if touched.

**Step 6: Verify representative RNTL tests pass**

Run the focused tests.

Expected: PASS.

**Step 7: Verify existing mobile suite still passes**

Run:

```powershell
pnpm --filter @lumoralingo/mobile test
```

Expected: PASS.

## Task 4: Add Web Playwright Smoke Infrastructure

**Files:**

- Modify: `apps/web/package.json`
- Create: `apps/web/playwright.config.ts`
- Create: `apps/web/e2e/smoke.spec.ts`
- Optional modify: `.gitignore` for Playwright reports if needed.

**Step 1: Write failing Playwright smoke tests**

Create two smoke tests:

- Public login smoke: open `/login` and verify the primary login action is visible.
- Authenticated shell smoke: open `/nav` with route-mocked or seeded auth/backend state and verify the primary nav shell is visible.

Do not depend on real external services or arbitrary local backend data.

Expected shape:

```ts
import { expect, test } from "@playwright/test";

test("login page loads", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByText(/login/i)).toBeVisible();
});

test("authenticated nav shell loads", async ({ page }) => {
  // During implementation, replace these placeholder endpoint names and payloads
  // with the actual minimal requests observed during /nav auth/bootstrap.
  await page.route("**/api/auth/me", async (route) => {
    await route.fulfill({
      json: {
        id: "test-user",
        email: "test@example.com",
      },
    });
  });

  await page.route("**/api/nav/bootstrap", async (route) => {
    await route.fulfill({
      json: {
        items: [],
        continueReading: null,
      },
    });
  });

  await page.route("**/api/**", async (route) => {
    throw new Error(`Unhandled API route in smoke test: ${route.request().url()}`);
  });

  await page.goto("/nav");
  await expect(page.getByText(/continue|library|discover/i)).toBeVisible();
});
```

Implementation note: inspect actual `/nav` bootstrap requests before finalizing mocks. Route mocks must be specific and return realistic minimal payloads; unexpected API requests should fail the smoke test instead of receiving blanket `{}` responses.

**Step 2: Run test to verify it fails before Playwright setup exists**

Run:

```powershell
pnpm --filter @lumoralingo/web exec playwright test
```

Expected: FAIL because Playwright dependency/config/browser setup is missing.

**Step 3: Add dependency**

Run:

```powershell
pnpm --filter @lumoralingo/web add -D @playwright/test
pnpm --filter @lumoralingo/web exec playwright install chromium
```

**Step 4: Add Playwright config**

Create `apps/web/playwright.config.ts` with Vite web server.

Expected shape:

```ts
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  use: {
    baseURL: "http://127.0.0.1:5173",
    screenshot: "only-on-failure",
    trace: "on-first-retry",
    video: "retain-on-failure",
  },
  webServer: {
    command: "pnpm exec vite --host 127.0.0.1 --port 5173 --strictPort",
    url: "http://127.0.0.1:5173/login",
    reuseExistingServer: !process.env.CI,
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
```

**Step 5: Add scripts**

Add to `apps/web/package.json`:

```json
"test:e2e": "playwright test",
"test:e2e:headed": "playwright test --headed"
```

**Step 6: Verify Playwright smoke passes**

Run:

```powershell
pnpm --filter @lumoralingo/web test:e2e
```

Expected: PASS.

## Task 5: Add Mobile Maestro Smoke Infrastructure

**Files:**

- Modify: `apps/mobile/package.json`
- Create: `apps/mobile/maestro/smoke.yaml`
- Create: `apps/mobile/maestro/README.md`

**Step 1: Add a minimal Maestro flow**

Create `apps/mobile/maestro/smoke.yaml` with a short launch/navigation flow. Keep assertions stable and product-specific. Do not use `assertVisible` with `text: ".*"`.

Expected shape:

```yaml
appId: com.lumoralingo.practice
---
- launchApp
- assertVisible:
    text: "Lumora Lingo|Log in|Continue"
```

The app id comes from `apps/mobile/app.json`. During implementation, prefer a stable id such as `login-screen` if the screen already exposes one; otherwise use stable visible text.

**Step 2: Add local script**

Add to `apps/mobile/package.json`:

```json
"test:e2e": "maestro test maestro"
```

**Step 3: Document prerequisites**

Create `apps/mobile/maestro/README.md` documenting:

- Maestro must be installed outside pnpm.
- A simulator/device and development/native build must be running.
- Phase 1 Maestro targets a development/native build, not plain Expo Go. If only Expo Go is available, document the alternate launch/deep-link flow separately and keep it non-required.
- Command: `pnpm --filter @lumoralingo/mobile test:e2e`.
- First phase is manual/nightly, not required PR gate.

**Step 4: Verify syntax where possible**

If Maestro CLI is installed, run:

```powershell
pnpm --filter @lumoralingo/mobile test:e2e
```

Expected: either PASS on a prepared simulator or a documented environment error. Do not claim the Maestro flow passes unless it actually runs.

## Task 6: Add Fast CI Scripts And Workflow

**Files:**

- Modify: `package.json`
- Modify: `apps/web/package.json`
- Modify: `apps/mobile/package.json`
- Modify: `scripts/test.ps1`
- Create: `.github/workflows/frontend-mobile-tests.yml`

**Step 1: Add root CI script**

Add an explicit Phase 1 root script to root `package.json`. Do not use broad `pnpm test && pnpm typecheck && pnpm lint` in Phase 1.

Minimum script after Task 1 is green or formally quarantined:

```json
"test:ci": "pnpm --filter @lumoralingo/web test && pnpm --filter @lumoralingo/web test:ui && pnpm --filter @lumoralingo/mobile test && pnpm --filter @lumoralingo/web typecheck && pnpm --filter @lumoralingo/mobile typecheck && pnpm --filter @lumoralingo/web lint && pnpm --filter @lumoralingo/mobile lint"
```

Hard condition: include `pnpm --filter @lumoralingo/mobile test` only after Task 1 is green or after formal quarantine is documented. If Task 1 is not green, use a temporary script without mobile test:

```json
"test:ci": "pnpm --filter @lumoralingo/web test && pnpm --filter @lumoralingo/web test:ui && pnpm --filter @lumoralingo/web typecheck && pnpm --filter @lumoralingo/mobile typecheck && pnpm --filter @lumoralingo/web lint && pnpm --filter @lumoralingo/mobile lint"
```

When using the temporary script, include the required TODO metadata next to the workflow step or in the playbook:

```yaml
# TODO(testing-architecture): enable after mobile Vitest suite is green.
# Owner: <owner>
# Reason: <exact failing tests or quarantine reason>
# Removal criteria: <specific command exits 0>
```

If Task 0 confirms `@lumoralingo/api` and `@lumoralingo/shared` have stable green test scripts and the Phase 1 gate intentionally includes JS package tests beyond Web/Mobile, extend the script explicitly:

```json
"test:ci": "pnpm --filter @lumoralingo/web test && pnpm --filter @lumoralingo/web test:ui && pnpm --filter @lumoralingo/mobile test && pnpm --filter @lumoralingo/api test && pnpm --filter @lumoralingo/shared test && pnpm --filter @lumoralingo/web typecheck && pnpm --filter @lumoralingo/mobile typecheck && pnpm --filter @lumoralingo/web lint && pnpm --filter @lumoralingo/mobile lint"
```

**Step 2: Update PowerShell test script**

Modify `scripts/test.ps1` so it either calls the real fast gate or clearly labels backend-only behavior. Preferred first-phase change:

```powershell
Write-Host "=== Running JS/Web/Mobile Fast CI Gate ==="
pnpm test:ci
if ($LASTEXITCODE -ne 0) {
    Write-Error "JS/Web/Mobile CI Gate Failed!"
    exit 1
}

Write-Host "=== Running Backend Unit Tests ==="
uv run pytest tests --ignore=tests/e2e
if ($LASTEXITCODE -ne 0) {
    Write-Error "Backend Tests Failed!"
    exit 1
}
```

If keeping Python e2e in this script makes it too slow or environment-dependent, document the split explicitly.

**Step 3: Add GitHub Actions workflow**

Create `.github/workflows/frontend-mobile-tests.yml`.

Expected shape:

```yaml
name: Frontend Mobile Tests

on:
  pull_request:
  push:
    branches: [dev]

jobs:
  frontend-mobile-fast:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout
        uses: actions/checkout@v4

      - name: Setup pnpm
        uses: pnpm/action-setup@v4

      - name: Setup Node
        uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm

      - name: Install dependencies
        run: pnpm install --frozen-lockfile

      - name: Run web tests
        run: pnpm --filter @lumoralingo/web test

      - name: Run web behavior tests
        run: pnpm --filter @lumoralingo/web test:ui

      # Enable only after Task 1 is green or formally quarantined. If that condition is met,
      # replace this commented block with a real required step.
      # TODO(testing-architecture): enable after mobile Vitest suite is green.
      # Owner: <owner>
      # Reason: <exact failing tests or quarantine reason>
      # Removal criteria: pnpm --filter @lumoralingo/mobile test exits 0
      # - name: Run mobile tests
      #   run: pnpm --filter @lumoralingo/mobile test

      - name: Typecheck web
        run: pnpm --filter @lumoralingo/web typecheck

      - name: Typecheck mobile
        run: pnpm --filter @lumoralingo/mobile typecheck

      - name: Lint web
        run: pnpm --filter @lumoralingo/web lint

      - name: Lint mobile
        run: pnpm --filter @lumoralingo/mobile lint
```

**Step 4: Add Playwright smoke to CI after local stability**

Add a separate job or step only after `pnpm --filter @lumoralingo/web test:e2e` is stable locally and in CI.

Use:

```yaml
      - name: Install Playwright browsers
        run: pnpm --filter @lumoralingo/web exec playwright install --with-deps chromium

      - name: Run web smoke e2e
        run: pnpm --filter @lumoralingo/web test:e2e

      - name: Upload Playwright report
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: playwright-report
          path: apps/web/playwright-report/
          if-no-files-found: ignore
```

Do not add Maestro as required PR gate in first pass.

**Step 5: Verify CI script locally**

Run:

```powershell
pnpm test:ci
```

Expected: PASS.

## Task 7: Add Testing Playbook Documentation

**Files:**

- Create: `docs/playbooks/frontend-mobile-testing.md`
- Modify: `AGENTS.md`
- Optional modify: `docs/playbooks/post-change-verification.md`

**Step 1: Create testing playbook**

Document:

- Test layer decision table.
- Recommended tools per layer.
- Examples of good UI behavior tests.
- Web behavior coverage rule: at least one first-phase behavior test must use `userEvent` or a real DOM event, not only render plus `getByText`.
- Anti-patterns: source-string component tests, `renderToString` for interaction, `react-test-renderer` for new mobile behavior tests.
- Local commands.
- CI commands.
- Migration policy for old tests.
- Quarantine policy for red tests: owner, reason, exact failing command, removal criteria, and target removal date.
- Fixture/mock policy for Web Testing Library, RNTL, and Playwright route mocks.
- Electron Phase 1.5 note: Web Playwright does not cover Electron preload/IPC/window boot; existing `pnpm test:desktop:smoke` and `pnpm test:desktop:e2e` remain the desktop checks.

**Step 2: Update agent memory**

Add a concise stable memory section to `AGENTS.md` summarizing:

- Web UI behavior tests should use Testing Library.
- Mobile UI behavior tests should use React Native Testing Library.
- Playwright/Maestro own runtime smoke coverage.
- Electron shell coverage remains separate from browser SPA coverage.
- Existing plain Vitest remains correct for logic/contract/guard tests.

**Step 3: Update post-change verification if useful**

If the new test playbook supersedes parts of `post-change-verification.md`, add a short cross-reference rather than duplicating all commands.

## Task 8: Final Verification

**Files:**

- All files changed by prior tasks.

**Step 1: Run fast unit suites**

Run:

```powershell
pnpm --filter @lumoralingo/web test
pnpm --filter @lumoralingo/web test:ui
pnpm --filter @lumoralingo/mobile test
```

Expected: PASS.

Run only if Task 0 confirmed these package tests are stable and intentionally included in Phase 1:

```powershell
pnpm --filter @lumoralingo/api test
pnpm --filter @lumoralingo/shared test
```

Expected: PASS. Do not add store/ui-tokens here unless Task 0 confirmed relevant stable scripts.

**Step 2: Run typechecks**

Run:

```powershell
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/mobile typecheck
```

Expected: PASS.

**Step 3: Run lints**

Run:

```powershell
pnpm --filter @lumoralingo/web lint
pnpm --filter @lumoralingo/mobile lint
```

Expected: PASS. Existing warnings are acceptable only if exit code is 0.

**Step 4: Run Web e2e smoke**

Run:

```powershell
pnpm --filter @lumoralingo/web test:e2e
```

Expected: PASS after Playwright is installed.

**Step 5: Check desktop smoke status if touched or if CI wiring changed**

Run if implementation touched root CI/test scripts in a way that affects desktop commands:

```powershell
pnpm test:desktop:smoke
```

Expected: PASS or documented environment limitation. Full `pnpm test:desktop:e2e` remains heavier and should be run when desktop runtime changes are part of the implementation.

**Step 6: Check Maestro status**

Run only if a simulator/device and Maestro are available:

```powershell
pnpm --filter @lumoralingo/mobile test:e2e
```

Expected: PASS or documented environment limitation. Do not mark complete without recording actual output.

**Step 7: Inspect working tree**

Run:

```powershell
git status --short
```

Expected: only intentional files changed.

## Completion Criteria

- Current mobile Vitest suite is green or any remaining failures are explicitly quarantined with owner/reason/removal criteria.
- Web Testing Library infrastructure exists with auth/login and `/nav` or Reading representative behavior tests, with at least one test using `userEvent` or a real DOM event.
- Mobile React Native Testing Library infrastructure exists with auth/login and Reading or tab-entry representative behavior tests.
- Playwright smoke infrastructure exists with public login and authenticated `/nav` shell smoke, and it has been run successfully or documented with exact blocker.
- Maestro smoke infrastructure exists with real app id, stable assertion, and documented local prerequisites.
- PR CI workflow exists for explicit-filter web/mobile fast tests, behavior tests, typechecks, and lints.
- Testing playbook exists and `AGENTS.md` records the stable testing architecture decision.
