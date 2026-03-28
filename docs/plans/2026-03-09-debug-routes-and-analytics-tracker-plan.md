# Debug Routes and Analytics Tracker Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build a unified `/debug/*` web route namespace and add a frontend analytics tracker debug page for local troubleshooting.

**Architecture:** Introduce a dedicated debug route group with a lightweight debug index page and compatibility redirects from older debug URLs. Extend the existing analytics tracker with a small observable debug snapshot so a React debug page can inspect queue and flush behavior without altering the production analytics contract.

**Tech Stack:** React, React Router, TypeScript, Vitest

---

### Task 1: Add Tracker Debug State Surface

**Files:**

- Modify: `apps/web/src/utils/analyticsTracker.ts`
- Test: `apps/web/src/utils/analyticsTracker.test.ts`

**Step 1: Write the failing test**

Add regression tests that prove the tracker exposes readable debug snapshots for queue state and recent flush attempts.

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- src/utils/analyticsTracker.test.ts`
Expected: FAIL because the debug snapshot helpers do not exist yet.

**Step 3: Write minimal implementation**

- add a lightweight in-memory debug snapshot
- update tracker lifecycle to record queue length, recent events, and flush attempts
- expose `getAnalyticsTrackerDebugSnapshot()` and subscription support

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test -- src/utils/analyticsTracker.test.ts`
Expected: PASS

### Task 2: Add `/debug` Route Group and Redirects

**Files:**

- Modify: `apps/web/src/App.tsx`
- Modify: `apps/web/src/components/performance/PerformanceReport.tsx`
- Create: `apps/web/src/views/debug/DebugIndexView.tsx`
- Test: add or extend the narrowest route-level web test file if practical; otherwise verify via targeted route rendering test for the new debug index component

**Step 1: Write the failing test**

Add a test that proves the debug index renders expected entries and that legacy debug locations resolve through redirects or updated links.

**Step 2: Run test to verify it fails**

Run the narrowest vitest command for the chosen test file.
Expected: FAIL before route/index implementation exists.

**Step 3: Write minimal implementation**

- add `/debug`, `/debug/review-schedule`, `/debug/memory-curve`, `/debug/analytics-tracker`
- keep `/performance/debug` and `/performance/memory-debug` as redirects
- update `PerformanceReport` debug links to use `/debug/*`
- show the index-page entry links only in development mode

**Step 4: Run test to verify it passes**

Run the same narrow vitest command.
Expected: PASS

### Task 3: Add Analytics Tracker Debug Page

**Files:**

- Create: `apps/web/src/views/debug/AnalyticsTrackerDebugView.tsx`
- Possibly create: `apps/web/src/views/debug/debugViewShared.ts` or similar helper if needed
- Test: `apps/web/src/views/debug/AnalyticsTrackerDebugView.test.tsx` or a narrow equivalent

**Step 1: Write the failing test**

Add a test proving the page renders tracker snapshot data and triggers sample-event / flush actions through the tracker debug surface.

**Step 2: Run test to verify it fails**

Run the narrowest vitest command for the new debug view test.
Expected: FAIL before the page exists.

**Step 3: Write minimal implementation**

- build a simple debug page with state summary, recent events, recent flush attempts, and action buttons
- subscribe the page to tracker debug snapshots
- add sample-event and flush-now actions using the tracker module

**Step 4: Run test to verify it passes**

Run the same narrow vitest command.
Expected: PASS

### Task 4: Final Verification

**Files:**

- Verify only

**Step 1: Run focused web tests**

Run: `pnpm --filter @lumoralingo/web test -- src/utils/analyticsTracker.test.ts`
Run: `pnpm --filter @lumoralingo/web test -- <new debug test files>`
Expected: PASS

**Step 2: Run web typecheck**

Run: `pnpm --filter @lumoralingo/web typecheck`
Expected: PASS

**Step 3: Commit**

```bash
git add apps/web/src/utils/analyticsTracker.ts apps/web/src/utils/analyticsTracker.test.ts apps/web/src/App.tsx apps/web/src/components/performance/PerformanceReport.tsx apps/web/src/views/debug docs/plans/2026-03-09-debug-routes-and-analytics-tracker-design.md docs/plans/2026-03-09-debug-routes-and-analytics-tracker-plan.md
git commit -m "feat: add unified debug routes and tracker inspector"
```
