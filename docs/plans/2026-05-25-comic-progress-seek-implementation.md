# Comic Progress Seek Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add click-to-seek support to the bottom comic progress control on Web and Mobile.

**Architecture:** Add per-platform ratio-to-page helpers and wire the existing bottom progress controls to a dedicated seek path. Scroll-mode seeks must reset the target-centered image loading window and jump without animation so skipped pages do not trigger image rendering/loading.

**Tech Stack:** React 19, Vite/Vitest, Expo React Native, FlatList, expo-image, existing comic content APIs.

---

### Task 1: Add Ratio-To-Page State Helpers

**Files:**

- Modify: `apps/web/src/views/comic/comicReaderState.ts`
- Modify: `apps/web/src/views/comic/comicReaderState.test.ts`
- Modify: `apps/mobile/src/features/visual-reading/comicReaderState.ts`
- Modify: `apps/mobile/src/features/visual-reading/comicReaderState.test.ts`

**Step 1: Write failing tests**

Add tests that assert:

- ratio `0` maps to page `0`.
- ratio `0.5` maps to the middle page for a 10-page comic.
- ratio `1` maps to the last page.
- ratios below `0` and above `1` clamp.
- empty page counts return `0`.

**Step 2: Run focused tests and verify failure**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- src/views/comic/comicReaderState.test.ts
pnpm --filter @lumoralingo/mobile test -- src/features/visual-reading/comicReaderState.test.ts
```

Expected: fail because `getComicPageIndexFromProgressRatio` is not exported.

**Step 3: Implement helpers**

Add `getComicPageIndexFromProgressRatio(ratio, pageCount)` to both state files. Clamp non-finite ratios to `0`, clamp finite ratios to `[0, 1]`, and calculate `Math.round(clampedRatio * (pageCount - 1))` through `getBoundedComicPageIndex`.

**Step 4: Run focused tests and verify pass**

Run the same two commands. Expected: pass.

### Task 2: Wire Web Bottom Progress Seek

**Files:**

- Modify: `apps/web/src/views/comic/ComicReaderView.tsx`

**Step 1: Add a target window helper**

Add a local callback that returns a fresh `Set` from `getComicPageIndexesToLoad` without `alreadyLoadedIndexes`. Use the existing scroll load/retain constants.

**Step 2: Add dedicated seek callback**

Add `jumpToProgressRatio(ratio)` that:

- Converts ratio to target page with `getComicPageIndexFromProgressRatio`.
- Updates `currentPageRef` and `currentPage`.
- Clears page image error/retry state.
- In scroll mode, replaces `scrollLoadedPageIndexes` with the fresh target window and calls `scrollToPage(target, "auto")` in `requestAnimationFrame`.
- Records interaction and schedules progress save for the target page.

**Step 3: Make bottom progress clickable**

Create a small reusable progress pill component in the same file. Use pointer/click coordinates from the progress track bounding rect to compute ratio. Keep the previous visual style and add button/accessibility semantics.

**Step 4: Replace both Web bottom progress pills**

Use the component in paged and scroll render branches. Keep previous/next buttons unchanged.

**Step 5: Verify manually by code review**

Confirm scroll-mode seeks use `behavior: "auto"` and do not call the animated `goToPage` path.

### Task 3: Wire Mobile Bottom Progress Seek

**Files:**

- Modify: `apps/mobile/src/features/visual-reading/ComicReaderScreen.tsx`

**Step 1: Update `PageProgressPill`**

Make it pressable and accept `onSeekRatio`. Measure width with `onLayout`; compute ratio from `event.nativeEvent.locationX / width`.

**Step 2: Add target window helper**

Add a local callback that returns a fresh `Set` from `getComicPageIndexesToLoad` without `alreadyLoadedIndexes`.

**Step 3: Add dedicated seek callback**

Add `jumpToProgressRatio(ratio)` that:

- Converts ratio to target page with `getComicPageIndexFromProgressRatio`.
- Updates `currentPageRef` and `currentPage`.
- Clears image error/retry state.
- In scroll mode, replaces `scrollLoadedPageIndexes` with the fresh target window and calls `scrollToPage(target, false)`.
- Records interaction and schedules progress save for the target page.

**Step 4: Attach `PageProgressPill`**

Pass `onSeekRatio={jumpToProgressRatio}` to the existing bottom progress pill.

**Step 5: Verify manually by code review**

Confirm scroll-mode seeks call `FlatList.scrollToIndex` with `animated: false` and do not animate through skipped pages.

### Task 4: Verification

**Commands:**

```powershell
pnpm --filter @lumoralingo/web test -- src/views/comic/comicReaderState.test.ts
pnpm --filter @lumoralingo/mobile test -- src/features/visual-reading/comicReaderState.test.ts
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/mobile typecheck
```

Expected: all commands pass.

Do not commit unless the user explicitly asks.
