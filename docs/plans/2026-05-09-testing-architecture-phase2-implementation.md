# Testing Architecture Phase 2 Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.
> **Repo constraint:** Do not create commits, use git worktrees, or dispatch implementation subagents unless the user explicitly asks.

**Goal:** Harden the Phase 1 testing architecture with verification evidence, gate checks, targeted coverage, legacy-test migration inventory, and desktop runtime gap auditing.

**Architecture:** Keep the Phase 1 layer split intact. Add documentation and narrowly targeted tests where they reduce real regression risk. Treat Maestro and desktop runtime as separate runtime tracks instead of folding them into the Web SPA gate.

**Tech Stack:** pnpm, Vitest, Testing Library, React Native Testing Library, Playwright, Maestro, GitHub Actions, Electron/Playwright desktop runtime scripts.

---

## Task 0: Refresh Phase 1 Verification Report

**Files:**

- Modify: `docs/reports/2026-05-09-testing-architecture-phase1-verification.md`

**Step 1: Run or collect current command evidence**

Run when environment is available:

```powershell
pnpm test:ci
pnpm --filter @lumoralingo/web test:e2e
pnpm --filter @lumoralingo/api test
pnpm --filter @lumoralingo/shared test
pnpm --filter @lumoralingo/mobile test:e2e
```

Expected:

- `pnpm test:ci` exits 0.
- Web Playwright smoke exits 0.
- API/shared package tests exit 0.
- Maestro exits 0 on a sufficiently provisioned emulator or records an exact environment blocker.

**Step 2: Update the report**

Record status, duration where available, environment, known warnings, known flakes, owner, and next action for each command.

**Step 3: Verify no implementation files changed**

Run:

```powershell
git status --short
```

Expected: only intentional documentation files are modified or untracked.

## Task 1: Verify Required PR Gate Configuration

**Files:**

- Read: `.github/workflows/frontend-mobile-tests.yml`
- Optional create: `docs/reports/2026-05-09-testing-architecture-ci-gate-audit.md`

**Step 1: Confirm workflow trigger**

Check that `.github/workflows/frontend-mobile-tests.yml` runs on `pull_request` and push to `dev`.

Expected: workflow includes `pull_request`.

**Step 2: Confirm branch protection or ruleset**

Use GitHub UI or `gh` if authenticated to verify whether `Frontend Mobile Tests / frontend-mobile-fast` is a required status check for protected branches.

Expected: required status check is either confirmed or a blocker is recorded with exact repository settings that need to change.

**Step 3: Record result**

If verification is possible, add a short report with:

```text
Workflow: Frontend Mobile Tests
Job: frontend-mobile-fast
Trigger: pull_request, push to dev
Required status check: yes/no/unknown
Evidence source: GitHub UI or gh command
Next action: <required setting change or none>
```

## Task 2: Harden Playwright Failure Artifacts

**Files:**

- Modify if needed: `.github/workflows/frontend-mobile-tests.yml`
- Read: `apps/web/playwright.config.ts`

**Step 1: Inspect current artifact behavior**

Confirm that Playwright report upload exists.

Expected: workflow uploads `apps/web/playwright-report/`.

**Step 2: Decide whether `test-results` should be uploaded**

If Playwright output includes traces, screenshots, or videos under `apps/web/test-results/`, add that path to the artifact upload.

Expected: failure artifacts are enough to debug CI failures without rerunning locally.

**Step 3: Verify workflow syntax**

If YAML changed, inspect the workflow file and run a YAML-aware check if available in the environment.

Expected: workflow remains valid and still runs Playwright after installing Chromium.

## Task 3: Add Quarantine Template

**Files:**

- Modify: `docs/playbooks/frontend-mobile-testing.md`

**Step 1: Add a quarantine template section if the current playbook is too brief**

Keep the required fields:

```text
Test file:
Exact failing command:
Failure mode:
First seen date:
Owner:
Reason:
Target removal date:
Removal criteria:
```

**Step 2: Add gate policy wording**

State that required gates must not be made optional without the same metadata.

**Step 3: Verify documentation consistency**

Check `AGENTS.md` still links to the testing playbook and keeps the short memory contract.

## Task 4: Expand Web Behavior Coverage

**Files:**

- Modify: `apps/web/src/views/auth/LoginPage.behavior.test.tsx`
- Create or modify: `apps/web/src/views/navDashboard/NavDashboard.behavior.test.tsx`
- Create or modify: `apps/web/src/components/reading/ReaderView.behavior.test.tsx` or a narrower Reading component behavior test found during implementation

**Step 1: Add LoginPage behavior tests**

Cover at least two additional user-visible states, prioritizing:

- Failed login shows an error and does not navigate.
- Submitting disables or otherwise prevents duplicate submission while pending.

Run:

```powershell
pnpm --filter @lumoralingo/web test:ui
```

Expected: behavior tests pass.

**Step 2: Add nav shell behavior test**

Choose the smallest component boundary that can assert authenticated empty or loaded state without full Playwright.

Run:

```powershell
pnpm --filter @lumoralingo/web test:ui
```

Expected: behavior tests pass.

**Step 3: Add Reading behavior test**

Cover a user-facing lookup, marker, or progress-related action. Prefer accessible queries and `userEvent`.

Run:

```powershell
pnpm --filter @lumoralingo/web test:ui
```

Expected: behavior tests pass.

## Task 5: Expand Mobile RNTL Coverage

**Files:**

- Modify: `apps/mobile/src/features/auth/login-screen.behavior.test.tsx`
- Create or modify: `apps/mobile/src/features/nav/nav-entry.behavior.test.tsx`
- Modify or create: `apps/mobile/src/features/reading/native/ReadingLookupSheet.behavior.test.tsx` or another narrow native reading behavior test

**Step 1: Add LoginScreen behavior tests**

Cover at least one failed-login or loading/disabled state.

Run:

```powershell
pnpm --filter @lumoralingo/mobile test
```

Expected: mobile suite passes.

**Step 2: Add tab/nav or reading-entry behavior test**

Keep router/auth/store mocks local unless a second test needs the same helper.

Run:

```powershell
pnpm --filter @lumoralingo/mobile test
```

Expected: mobile suite passes.

**Step 3: Keep `renderWithProviders` small**

Only promote mocks to `apps/mobile/src/test/` when at least two tests need the same stable boundary.

Expected: test setup remains explicit and does not hide feature-specific contracts.

## Task 6: Add Playwright Reading Entry Smoke

**Files:**

- Modify: `apps/web/e2e/smoke.spec.ts`

**Step 1: Inspect current reading route bootstrap requests**

Use the app code and existing route mocks to identify the minimal backend calls needed for a route-mocked reading entry.

Expected: no external service or arbitrary local data dependency.

**Step 2: Add explicit route mocks**

Mock only the endpoints needed to load the reading entry. Keep the default unhandled `/api/**` failure behavior.

**Step 3: Run Playwright smoke**

Run:

```powershell
pnpm --filter @lumoralingo/web test:e2e
```

Expected: all smoke tests pass.

## Task 7: Create Legacy UI Test Inventory

**Files:**

- Create: `docs/reports/2026-05-09-legacy-ui-test-inventory.md`

**Step 1: Search for legacy implementation-detail patterns**

Search Web and Mobile tests for:

- `renderToString`
- `renderToStaticMarkup`
- `react-test-renderer`
- `.root.findByProps`
- `.toJSON()`
- source-file string scans used as component behavior tests

**Step 2: Classify each finding**

Use columns:

```text
file | app | current style | still valuable? | target replacement layer | priority | notes
```

**Step 3: Do not rewrite in this task**

This task is inventory only. Migration happens when touching the relevant feature area.

## Task 8: Audit Desktop Runtime Coverage

**Files:**

- Read: `apps/desktop/scripts/smoke-test.mjs`
- Read: `apps/desktop/scripts/e2e-runtime.mjs`
- Read: `apps/desktop/scripts/managed-backend-env.test.mjs`
- Read: `.github/workflows/desktop-build.yml`
- Create: `docs/reports/2026-05-09-electron-shell-testing-phase1-5-audit.md`

**Step 1: Record current coverage**

Document what existing desktop smoke/e2e covers:

- Launch path.
- Preload bridge.
- Runtime info.
- Settings IPC.
- Task IPC.
- File IPC.
- Deep links.
- Clean close.
- Managed backend environment checks.

**Step 2: Identify gaps**

Classify likely gaps:

- Sidecar backend startup.
- Dictionary sidecar readiness.
- Diagnostics page on boot failure.
- CI failure artifacts and logs.
- Cross-platform coverage.

**Step 3: Recommend follow-up tasks**

Do not add desktop tests before the audit identifies the smallest valuable missing coverage.

## Task 9: Final Verification

**Files:**

- All files changed during Phase 2 execution.

**Step 1: Run fast gate**

Run:

```powershell
pnpm test:ci
```

Expected: PASS.

**Step 2: Run Web Playwright smoke if changed**

Run:

```powershell
pnpm --filter @lumoralingo/web test:e2e
```

Expected: PASS.

**Step 3: Run desktop smoke/e2e only if desktop tests changed**

Run when relevant:

```powershell
pnpm test:desktop:smoke
pnpm test:desktop:e2e
```

Expected: PASS or documented environment limitation.

**Step 4: Check working tree**

Run:

```powershell
git status --short
```

Expected: only intentional files changed.
