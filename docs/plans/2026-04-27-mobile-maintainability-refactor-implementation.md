# Mobile Maintainability Refactor Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Land the first mobile maintainability refactors in small commits that reduce duplicated collocation logic, tighten Reading subscriptions, and harden mobile architecture guardrails.

**Architecture:** Keep behavior unchanged while moving duplicated policy to existing shared helpers and moving automated checks closer to known mobile pitfalls. Route/screen extraction and player cleanup are deferred until the low-risk guardrails are in place.

**Tech Stack:** Expo Router, React Native, Zustand, NativeWind, Vitest, Node audit scripts, `@lumoralingo/shared`.

---

### Task 1: Collocation Filtering Convergence

**Files:**
- Modify: `apps/mobile/app/podcast/intensive.tsx`
- Modify: `apps/mobile/app/audiobook/[bookId].tsx`

**Step 1: Inspect local filters**

Find local `filterByDifficulty` implementations and confirm they duplicate `filterCollocationsByLevel` semantics.

**Step 2: Replace local filters**

Import `filterCollocationsByLevel` from `@lumoralingo/shared` and call it where segment collocations are filtered.

**Step 3: Run targeted checks**

Run: `pnpm --filter @lumoralingo/mobile run test -- src scripts`

Expected: PASS.

**Step 4: Commit**

Commit message: `refactor: share mobile collocation filtering`

### Task 2: Reading Settings Store Selectors

**Files:**
- Modify: `apps/mobile/app/reading/[id].tsx`

**Step 1: Inspect setting usage**

Identify every `settings.*` access in the Reading route.

**Step 2: Replace full-store subscription**

Use `useSettingsStore((state) => state.field)` selectors for only the fields used by Reading.

**Step 3: Run targeted checks**

Run: `pnpm --filter @lumoralingo/mobile run test -- src scripts`

Expected: PASS.

**Step 4: Commit**

Commit message: `refactor: scope mobile reading settings`

### Task 3: Mobile Route Audit Guardrails

**Files:**
- Modify: `apps/mobile/scripts/route-audit.mjs`
- Modify: `apps/mobile/scripts/route-audit.test.mjs`

**Step 1: Add architecture warnings**

Return warnings for large route files so existing debt is visible without blocking current builds.

**Step 2: Test warnings**

Add Vitest coverage for large route warning output and preserve existing hard failures for tests/Vitest imports under `app/`.

**Step 3: Run checks**

Run: `pnpm --filter @lumoralingo/mobile run test -- scripts/route-audit.test.mjs`

Expected: PASS.

Run: `pnpm --filter @lumoralingo/mobile run lint:routes`

Expected: PASS with warnings if current route debt exists.

**Step 4: Commit**

Commit message: `chore: report large mobile route files`

### Task 4: Mobile Style Audit Guardrails

**Files:**
- Modify: `apps/mobile/scripts/style-audit.mjs`

**Step 1: Expand strict alpha checks safely**

Keep existing historical reporting and strict podcast border checks, then add strict coverage for known high-risk player surfaces if current files can pass or emit warnings instead of failures if they cannot.

**Step 2: Run checks**

Run: `pnpm --filter @lumoralingo/mobile run lint:styles`

Expected: PASS.

**Step 3: Commit**

Commit message: `chore: harden mobile style audit`

## Notes

- Do not use a git worktree for this repository.
- Do not dispatch implementation subagents unless the user explicitly requests it.
- Do not change mobile Reading back to WebView rendering.
- Do not introduce native dependencies into shared packages.
