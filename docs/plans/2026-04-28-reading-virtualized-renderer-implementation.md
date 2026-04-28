# Reading Virtualized Renderer Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace the web Reading page's deep-resume prefix rendering path with a virtualized renderer so long EPUB chapters remain responsive.

**Architecture:** Keep Reading business state in `ReadingMode`, but move long-form text rendering to a `react-virtuoso`-based renderer. Normalize article blocks into virtual nodes, map sentence indexes to node indexes, and drive resume, jump, tracking, and collocation loading from virtual-list range changes instead of DOM polling.

**Tech Stack:** React 19, TypeScript, Vite, `react-virtuoso`, existing `SentenceBlock`, existing Reading APIs.

---

## Repo Constraints

- Do not create a git worktree.
- Do not commit unless the user explicitly asks.
- Keep the change minimal enough to verify with `pnpm --filter @lumoralingo/web run typecheck` and targeted tests where available.

## Task 1: Add Reading Node Normalization

**Files:**
- Create: `apps/web/src/components/reading/readingNodes.ts`

**Steps:**
1. Define `ReadingNode` variants for `heading`, `subtitle`, `image`, and `paragraph`.
2. Implement `normalizeReadingNodes(articleId, title, blocks)`.
3. Return `{ nodes, sentenceToNodeIndex, totalSentenceCount }`.
4. Preserve existing title-dedup by consuming `blocksForDisplay` from `ReaderView` rather than duplicating the rule.

**Validation:**
- Add pure function tests if a nearby Vitest pattern exists; otherwise rely on typecheck for this pass.

## Task 2: Add Virtualized Reading Renderer

**Files:**
- Create: `apps/web/src/components/reading/ReadingVirtualizedRenderer.tsx`
- Modify: `apps/web/src/components/reading/ReaderView.tsx`

**Steps:**
1. Render `ReadingNode[]` with `Virtuoso`.
2. Use `initialTopMostItemIndex` from `resume_sentence_index` mapped to node index.
3. Expose an imperative handle with `scrollToSentence(index, align?)`.
4. Use `rangeChanged` to report visible sentence range to the parent.
5. Render paragraph sentences with existing `SentenceBlock` and `data-sentence-idx` attributes.
6. Render images through existing `MemoizedImage` and `buildContentAssetUrl`.
7. Keep click delegation at the renderer container level.

**Validation:**
- Deep resume should not require `visibleCount = resumeIndex + 1`.
- DOM sentence count should stay bounded by Virtuoso window and overscan.

## Task 3: Replace Reading Resume and Jump Wiring

**Files:**
- Modify: `apps/web/src/components/reading/ReaderView.tsx`
- Modify: `apps/web/src/components/reading/ReadingMode.tsx`

**Steps:**
1. Add an optional `readerHandleRef` prop to `ReaderView`.
2. Remove renderer-mode resume logic that expands `visibleCount` to the target sentence.
3. In `ReadingMode`, replace `document.querySelector` jump logic with `readerHandleRef.current?.scrollToSentence(index, "center")`.
4. Keep old DOM fallback only for non-virtual legacy content if needed.

**Validation:**
- Sidebar item click should not trigger full prefix rendering.

## Task 4: Bound Collocation Loading by Visible Range

**Files:**
- Modify: `apps/web/src/components/reading/ReaderView.tsx`
- Modify: `apps/web/src/components/reading/ReadingMode.tsx`

**Steps:**
1. Remove Reading renderer collocation `MutationObserver` scans for the virtualized path.
2. Use virtual visible sentence range to call `loadCollocations` for current range plus overscan.
3. Prefetch a small forward range with `prefetchCollocations`.
4. Ensure collocation loading is not called with the whole article.

**Validation:**
- Collocation requests should track visible movement, not total rendered history.

## Task 5: Stabilize Filtered Collocation Props

**Files:**
- Modify: `apps/web/src/components/reading/ReadingMode.tsx`

**Steps:**
1. Wrap Reading `getCollocations` in a small per-sentence cache keyed by sentence, display level, and raw collocation array reference.
2. Return the previous filtered array when the raw data and display level have not changed.
3. Keep the existing `filterCollocationsByLevel` behavior unchanged.

**Validation:**
- Background collocation batches should not recreate filtered arrays for unaffected sentences.

## Task 6: Verify

**Commands:**
- `pnpm --filter @lumoralingo/web run typecheck`
- `pnpm --filter @lumoralingo/web run test -- --runInBand` only if Vitest supports the flag; otherwise run `pnpm --filter @lumoralingo/web run test` if time allows.
- `pnpm --filter @lumoralingo/web run lint:asset-url`

**Manual Checks:**
- Resume a long Reading chapter from `/nav`.
- Scroll upward immediately after resume.
- Open/collapse the lookup sidebar while collocations are loading.
- Click several lookup cards targeting far-apart sentence indexes.
