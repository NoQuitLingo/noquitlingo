# PDF Continuous Scroll Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add a switchable continuous scroll mode for the web PDF reader with a left page thumbnail rail and a right expandable highlights tab.

**Architecture:** Keep the current single-page mode intact and add a separate scroll mode inside `PdfReaderView`. Scroll mode renders page slots in one vertical viewport, mounts `PdfJsPage` only near the active page, uses page refs for jump targets, and syncs active page from observed visibility. Thumbnails use existing fallback page assets, and highlights reuse existing annotation data.

**Tech Stack:** React, TypeScript, PDF.js wrapper components, Vitest, Testing Library, Tailwind utility classes.

---

### Task 1: Reader Mode Toggle

**Files:**
- Modify: `apps/web/src/views/pdf/PdfReaderView.tsx`
- Test: `apps/web/src/views/pdf/PdfReaderView.behavior.test.tsx`

**Step 1: Write failing tests**

Add tests that assert:

- The reader starts in page mode.
- Clicking `Scroll mode` switches to scroll mode.
- Clicking `Page mode` switches back.
- The current page label is preserved across mode switches.

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test:ui -- PdfReaderView.behavior.test.tsx`

Expected: FAIL because mode controls do not exist.

**Step 3: Implement minimal code**

Add `readerMode: "page" | "scroll"` state, header segmented buttons with `aria-label="Page mode"` and `aria-label="Scroll mode"`, and conditionally keep the existing single-page section as the page-mode body.

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test:ui -- PdfReaderView.behavior.test.tsx`

Expected: PASS.

---

### Task 2: Continuous Page Slots

**Files:**
- Modify: `apps/web/src/views/pdf/PdfReaderView.tsx`
- Test: `apps/web/src/views/pdf/PdfReaderView.behavior.test.tsx`

**Step 1: Write failing tests**

Add tests that assert scroll mode:

- Renders a `PDF continuous scroll` region.
- Renders page slots for every page.
- Mounts `PdfJsPage` only near the active page.
- Hides page-mode bottom navigation and gutters.

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test:ui -- PdfReaderView.behavior.test.tsx`

Expected: FAIL because scroll mode body does not exist.

**Step 3: Implement minimal code**

Add scroll-mode rendering inside the existing reader viewport. Each page slot gets `data-pdf-scroll-page-index`. Mount `PdfJsPage` for pages with `Math.abs(index - pageIndex) <= 3`; render placeholders for distant pages using the best known page aspect ratio. Reuse `savedHighlights` and existing selection handlers.

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test:ui -- PdfReaderView.behavior.test.tsx`

Expected: PASS.

---

### Task 3: Active Page Sync In Scroll Mode

**Files:**
- Modify: `apps/web/src/views/pdf/PdfReaderView.tsx`
- Test: `apps/web/src/views/pdf/PdfReaderView.behavior.test.tsx`

**Step 1: Write failing tests**

Mock `IntersectionObserver` and assert that when page 3 becomes most visible:

- Header updates to page 3.
- `putPdfProgress(sourceId, 2)` is called.
- The active thumbnail state moves to page 3 after Task 4 adds thumbnails.

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test:ui -- PdfReaderView.behavior.test.tsx`

Expected: FAIL because scroll visibility is not observed.

**Step 3: Implement minimal code**

Add page slot refs and an `IntersectionObserver` effect scoped to scroll mode. Choose the intersecting entry with the largest ratio. Use the existing `goToPage` persistence path without scrolling when the page came from visibility.

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test:ui -- PdfReaderView.behavior.test.tsx`

Expected: PASS.

---

### Task 4: Left Thumbnail Rail

**Files:**
- Modify: `apps/web/src/views/pdf/PdfReaderView.tsx`
- Test: `apps/web/src/views/pdf/PdfReaderView.behavior.test.tsx`

**Step 1: Write failing tests**

Add tests that assert:

- Desktop thumbnail rail appears with `aria-label="PDF page thumbnails"`.
- Thumbnails use `buildContentAssetUrl(sourceId, "pages/{index}")`.
- Clicking a thumbnail calls page navigation in page mode.
- Clicking a thumbnail scrolls the page slot into view in scroll mode.

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test:ui -- PdfReaderView.behavior.test.tsx`

Expected: FAIL because thumbnail rail does not exist.

**Step 3: Implement minimal code**

Add a left rail for `lg` screens. Render page-number buttons with optional images. Use `goToPage` in page mode and `scrollPageIntoView(index)` in scroll mode.

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test:ui -- PdfReaderView.behavior.test.tsx`

Expected: PASS.

---

### Task 5: Right Highlights Tab

**Files:**
- Modify: `apps/web/src/views/pdf/PdfReaderView.tsx`
- Test: `apps/web/src/views/pdf/PdfReaderView.behavior.test.tsx`

**Step 1: Write failing tests**

Add tests that assert:

- `Highlights` tab can expand and collapse.
- Saved highlights are grouped by page and include text snippets.
- Clicking a highlight jumps to that page.
- In scroll mode, clicking a highlight scrolls the page slot into view.

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test:ui -- PdfReaderView.behavior.test.tsx`

Expected: FAIL because highlight tab does not exist.

**Step 3: Implement minimal code**

Add right-side highlight panel state. Group annotations by `anchor.page_index`, filter to PDF text highlights, and render clickable items. Add a short-lived `focusedHighlightId` state for visual emphasis.

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test:ui -- PdfReaderView.behavior.test.tsx`

Expected: PASS.

---

### Task 6: Mobile Drawers

**Files:**
- Modify: `apps/web/src/views/pdf/PdfReaderView.tsx`
- Test: `apps/web/src/views/pdf/PdfReaderView.behavior.test.tsx`

**Step 1: Write failing tests**

Add tests that assert:

- Compact `Open page thumbnails` and `Open highlights` controls exist.
- Opening either drawer renders the same list content.
- Closing the drawer removes it.

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test:ui -- PdfReaderView.behavior.test.tsx`

Expected: FAIL because mobile drawers do not exist.

**Step 3: Implement minimal code**

Add `mobilePanel: "pages" | "highlights" | null`, header buttons visible below `lg`, and an overlay drawer that hosts thumbnails or highlights. Opening a drawer clears active selection state.

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test:ui -- PdfReaderView.behavior.test.tsx`

Expected: PASS.

---

### Task 7: Final Verification

**Files:**
- Modify as needed based on failures.

**Step 1: Run focused PDF suite**

Run: `pnpm --filter @lumoralingo/web test:ui -- contentAnnotations.behavior.test.ts PdfJsPage.behavior.test.tsx PdfReaderView.behavior.test.tsx pdfTextLayer.behavior.test.ts pdfDocumentLoader.behavior.test.ts`

Expected: PASS.

**Step 2: Run typecheck**

Run: `pnpm --filter @lumoralingo/web typecheck`

Expected: PASS.

**Step 3: Check diff whitespace**

Run: `git diff --check`

Expected: no whitespace errors.

**Step 4: Commit implementation**

Run: `git add apps/web/src/views/pdf/PdfReaderView.tsx apps/web/src/views/pdf/PdfReaderView.behavior.test.tsx docs/plans/2026-06-21-pdf-continuous-scroll-implementation.md && git commit -m "feat: add pdf continuous scroll mode"`
