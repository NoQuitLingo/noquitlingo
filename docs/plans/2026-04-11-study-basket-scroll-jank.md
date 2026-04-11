# Study Basket Scroll Jank Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make the right-side `Study Basket` drawer keep scrolling smoothly after item clicks in Electron.

**Architecture:** Keep interaction state and scroll-performance controls local to `PlayerPanels.tsx` so the drawer is insulated from unrelated player updates. Add an explicit scroll mode that temporarily disables expensive hover/transition work and apply DOM containment to the drawer scroll subtree.

**Tech Stack:** React, TypeScript, Vite, Vitest, Tailwind utility classes, Electron renderer runtime.

---

### Task 1: Add failing tests for scroll-mode helpers

**Files:**

- Modify: `apps/web/src/views/player/PlayerPanels.test.tsx`
- Modify: `apps/web/src/views/player/PlayerPanels.tsx`

**Step 1: Write the failing test**

Add tests that assert:

- a helper enters `isScrolling` immediately and clears it after debounce
- scroll mode removes expensive hover transitions from drawer item classes

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- PlayerPanels.test.tsx`

Expected: FAIL because the helper/class behavior does not exist yet.

**Step 3: Write minimal implementation**

Implement local scroll-mode helpers and class branching in `PlayerPanels.tsx`.

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test -- PlayerPanels.test.tsx`

Expected: PASS.

### Task 2: Localize drawer scroll state and degrade hover during scroll

**Files:**

- Modify: `apps/web/src/views/player/PlayerPanels.tsx`

**Step 1: Write the failing test**

Add a test that checks drawer item/button classes switch to low-cost variants while scrolling.

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- PlayerPanels.test.tsx`

Expected: FAIL.

**Step 3: Write minimal implementation**

Add local desktop scroll state, attach `onScroll`, debounce scroll-stop, and use that state to suppress hover/transition-heavy classes.

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test -- PlayerPanels.test.tsx`

Expected: PASS.

### Task 3: Add paint/layout containment to drawer subsections

**Files:**

- Modify: `apps/web/src/views/player/PlayerPanels.tsx`
- Modify: `apps/web/src/views/player/PlayerPanels.test.tsx`

**Step 1: Write the failing test**

Add assertions for `content-visibility` / `contain` styles on drawer section wrappers.

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- PlayerPanels.test.tsx`

Expected: FAIL.

**Step 3: Write minimal implementation**

Apply safe containment styles to section wrappers and item stacks.

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test -- PlayerPanels.test.tsx`

Expected: PASS.

### Task 4: Verify and keep types clean

**Files:**

- Modify: `apps/web/src/views/player/PlayerPanels.tsx`
- Modify: `apps/web/src/views/player/PlayerPanels.test.tsx`

**Step 1: Run focused test suite**

Run: `pnpm --filter @lumoralingo/web test -- PlayerPanels.test.tsx AudioContentRenderer.test.ts`

Expected: PASS.

**Step 2: Run typecheck**

Run: `pnpm --filter @lumoralingo/web typecheck`

Expected: PASS.
