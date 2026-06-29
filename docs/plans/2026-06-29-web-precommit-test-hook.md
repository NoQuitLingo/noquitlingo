# Web Pre-Commit Test Hook Implementation Plan

> Superseded note: the first implementation used `web-test-gate.mjs`. The active hook has since been generalized to `scripts/git-hooks/pre-commit-gate.mjs`, which runs path-scoped Web, Mobile, Python, security, Desktop, token, API, shared, and hook self-test gates.

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Run `pnpm --filter @lumoralingo/web test` before commits that stage Web-impacting files. The active implementation now extends this to additional path-scoped pre-commit checks.

**Architecture:** Keep the gate local and dependency-free by using a versioned Git hook under `scripts/git-hooks/`. The hook delegates path matching and command execution to a Node script so the logic is testable, while `pnpm hooks:install` activates it by setting `core.hooksPath` for the local clone and marking the hook executable.

**Tech Stack:** Git hooks, Node ESM, Node's built-in test runner, pnpm.

---

### Task 1: Test Web-Impact Detection

**Files:**
- Create: `scripts/git-hooks/pre-commit-gate.test.mjs`
- Create: `scripts/git-hooks/pre-commit-gate.mjs`

**Step 1: Write the failing test**

Add Node tests that assert Web package files, shared package files, root dependency/config files, and hook files trigger the Web test gate, while unrelated docs/backend files do not.

**Step 2: Run test to verify it fails**

Run: `node --test scripts/git-hooks/pre-commit-gate.test.mjs`

Expected: FAIL because `pre-commit-gate.mjs` does not exist yet.

**Step 3: Write minimal implementation**

Export pure helpers from `pre-commit-gate.mjs`: normalize Git paths, filter staged paths into path-scoped gates, and decide which commands should run.

**Step 4: Run test to verify it passes**

Run: `node --test scripts/git-hooks/pre-commit-gate.test.mjs`

Expected: PASS.

### Task 2: Implement The Hook Runner

**Files:**
- Modify: `scripts/git-hooks/pre-commit-gate.mjs`
- Create: `scripts/git-hooks/pre-commit`

**Step 1: Write failing tests for unstaged-file safety**

Add tests that assert the warning/failure path lists unstaged or untracked Web-impacting files.

**Step 2: Run test to verify it fails**

Run: `node --test scripts/git-hooks/pre-commit-gate.test.mjs`

Expected: FAIL until the formatting helper exists.

**Step 3: Write minimal implementation**

The script should read staged files using `git diff --cached --name-only --diff-filter=ACDMRT`, skip when none are Web-impacting, fail if unstaged or untracked Web-impacting files exist, and otherwise run `pnpm --filter @lumoralingo/web test`.

**Step 4: Run test to verify it passes**

Run: `node --test scripts/git-hooks/pre-commit-gate.test.mjs`

Expected: PASS.

### Task 3: Add Installer Command

**Files:**
- Create: `scripts/install-git-hooks.mjs`
- Modify: `package.json`

**Step 1: Add install script**

Create a small Node installer that runs `git config core.hooksPath scripts/git-hooks`.

**Step 2: Add root package script**

Add `hooks:install` to root `package.json`.

**Step 3: Activate locally**

Run: `pnpm hooks:install`

Expected: `git config --get core.hooksPath` prints `scripts/git-hooks`.

### Task 4: Fix Current Web Test Failures

**Files:**
- Modify: `apps/web/src/views/shadowTokenConsistency.test.ts`
- Modify: `apps/web/src/components/layout/AppTopNav.test.tsx`

**Step 1: Update assertions to current ownership**

`shadow-soft` now belongs to `AppTitlebarChrome.tsx`; the close button uses `hover:text-status-error-fg`.

**Step 2: Run Web tests**

Run: `pnpm --filter @lumoralingo/web test`

Expected: PASS.

### Task 5: Verify Hook Mechanism

**Files:**
- No additional edits.

**Step 1: Run hook unit tests**

Run: `node --test scripts/git-hooks/pre-commit-gate.test.mjs`

Expected: PASS.

**Step 2: Run hook script in current staged state**

Run: `node scripts/git-hooks/pre-commit-gate.mjs`

Expected: Either skip if nothing Web-impacting is staged, or run the Web test command successfully.
