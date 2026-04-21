# Reading Mobile Web Parity Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Fix the mobile Reading parity regressions so images, highlight styling, lookup history, and top-level alignment match the current web Reading experience.

**Architecture:** Keep the mobile `WebView` renderer, but port the current web Reading contracts into focused mobile helpers and the existing HTML generator. Wire the mobile screen to article-scoped lookup history, protected content-asset URLs, and a native lookup drawer without changing backend APIs.

**Tech Stack:** React Native, Expo Router, TypeScript, `react-native-webview`, Vitest, shared `@lumoralingo/api` auth helpers

---

### Task 1: Add mobile Reading parity helpers for lookup logs and asset URLs

**Files:**
- Create: `apps/mobile/src/features/reading/lookupItems.ts`
- Create: `apps/mobile/src/features/reading/lookupItems.test.ts`
- Create: `apps/mobile/src/features/reading/readingAssetUrl.ts`
- Create: `apps/mobile/src/features/reading/readingAssetUrl.test.ts`

**Step 1: Write the failing tests**

Add tests that require:

- repeated lookup logs in the same sentence to collapse into one item with an incremented count
- lookup items to stay ordered by earliest `created_at`
- fallback to the current article `source_id` when a lookup log omits it
- reading asset URLs to resolve from canonical `source_id`
- protected `/api/content/asset` URLs to append a `token` query when an access token exists
- existing `token` or `access_token` query params to remain untouched

**Step 2: Run tests to verify they fail**

Run: `pnpm --filter @lumoralingo/mobile exec vitest run apps/mobile/src/features/reading/lookupItems.test.ts apps/mobile/src/features/reading/readingAssetUrl.test.ts`

Expected: FAIL because the new Reading parity helpers do not exist yet.

**Step 3: Write the minimal implementation**

Port the lookup-log mapping rules from `apps/web/src/components/reading/lookupItems.ts` into a mobile-safe helper and add a dedicated asset URL builder for Reading images that uses canonical `source_id`, the active backend origin, and token fallback for `/api/content/asset`.

**Step 4: Run tests to verify they pass**

Run: `pnpm --filter @lumoralingo/mobile exec vitest run apps/mobile/src/features/reading/lookupItems.test.ts apps/mobile/src/features/reading/readingAssetUrl.test.ts`

Expected: PASS.

**Step 5: Commit**

```bash
git add apps/mobile/src/features/reading/lookupItems.ts apps/mobile/src/features/reading/lookupItems.test.ts apps/mobile/src/features/reading/readingAssetUrl.ts apps/mobile/src/features/reading/readingAssetUrl.test.ts
git commit -m "fix: add mobile reading parity helpers"
```

### Task 2: Port the current web Reading visual language into the mobile HTML generator

**Files:**
- Modify: `apps/mobile/src/utils/htmlGenerator.ts`
- Test: `apps/mobile/src/utils/htmlGenerator.test.ts`

**Step 1: Write the failing tests**

Add tests that require `generateArticleHTML(...)` to:

- build image tags from a provided canonical `source_id` asset URL instead of numeric article IDs
- remove the legacy `Reading Mode` badge markup
- emit web-aligned highlight classes for studied words, vocabulary highlights, and collocations
- render the article intro with title and sentence or word metadata
- expose a `window.jumpToSentence` bridge in the injected script

**Step 2: Run tests to verify they fail**

Run: `pnpm --filter @lumoralingo/mobile exec vitest run apps/mobile/src/utils/htmlGenerator.test.ts`

Expected: FAIL because the current generator still emits the old badge, old classes, and old asset URL shape.

**Step 3: Write the minimal implementation**

Update `htmlGenerator.ts` so the mobile HTML mirrors the current web Reading hierarchy and highlight semantics while preserving the existing tap, sentence-view, and lightbox bridge behavior. Add `jumpToSentence(index)` with bounded retry logic and align the `showHighlights` off-state with the new class names.

**Step 4: Run tests to verify they pass**

Run: `pnpm --filter @lumoralingo/mobile exec vitest run apps/mobile/src/utils/htmlGenerator.test.ts`

Expected: PASS.

**Step 5: Commit**

```bash
git add apps/mobile/src/utils/htmlGenerator.ts apps/mobile/src/utils/htmlGenerator.test.ts
git commit -m "fix: align mobile reading html renderer with web"
```

### Task 3: Wire lookup history, jump-back behavior, and balanced header actions into the mobile Reading screen

**Files:**
- Modify: `apps/mobile/app/reading/[id].tsx`
- Read for reference: `apps/web/src/components/reading/ReadingMode.tsx`
- Read for reference: `apps/web/src/components/reading/lookupItems.ts`

**Step 1: Re-run the failing parity guard tests before screen wiring**

Run the helper and HTML regression tests from Tasks 1 and 2 before touching the screen so the integration work starts from known parity contracts.

Run: `pnpm --filter @lumoralingo/mobile exec vitest run apps/mobile/src/features/reading/lookupItems.test.ts apps/mobile/src/features/reading/readingAssetUrl.test.ts apps/mobile/src/utils/htmlGenerator.test.ts`

Expected: PASS, giving a stable contract for screen integration.

**Step 2: Write the minimal implementation**

In `apps/mobile/app/reading/[id].tsx`:

- fetch article-scoped lookup logs from `/api/vocabulary/logs?source_id=...`
- map them through the new `lookupItems` helper
- load the current access token for Reading image asset URLs
- pass the canonical image URL builder into `generateArticleHTML(...)`
- add a native lookup drawer or modal with empty state, delete action, and sentence jump action
- call `webViewRef.current.injectJavaScript(...)` to trigger `window.jumpToSentence(index)` when a lookup row is tapped
- rebalance the top-right header controls so `Study`, `Lookups`, and `Settings` read as one aligned action cluster

**Step 3: Run focused regression tests again**

Run: `pnpm --filter @lumoralingo/mobile exec vitest run apps/mobile/src/features/reading/lookupItems.test.ts apps/mobile/src/features/reading/readingAssetUrl.test.ts apps/mobile/src/utils/htmlGenerator.test.ts`

Expected: PASS.

**Step 4: Manually verify the React Native integration**

Open mobile Reading mode and verify:

- article images render
- highlights match the current web treatment
- the lookup drawer opens from the header
- tapping a lookup jumps to the correct sentence
- deleting a lookup updates the drawer and survives API success or rollback on failure
- the top controls and in-page intro feel visually aligned

**Step 5: Commit**

```bash
git add apps/mobile/app/reading/[id].tsx
git commit -m "fix: add mobile reading lookup drawer parity"
```

### Task 4: Run final verification and capture parity evidence

**Files:**
- Modify if needed: `apps/mobile/app/reading/[id].tsx`
- Modify if needed: `apps/mobile/src/utils/htmlGenerator.ts`
- Modify if needed: `apps/mobile/src/features/reading/*`

**Step 1: Run the focused automated checks**

Run: `pnpm --filter @lumoralingo/mobile exec vitest run apps/mobile/src/features/reading/lookupItems.test.ts apps/mobile/src/features/reading/readingAssetUrl.test.ts apps/mobile/src/utils/htmlGenerator.test.ts`

Expected: PASS.

**Step 2: Run the mobile style guardrail**

Run: `pnpm --filter @lumoralingo/mobile lint`

Expected: PASS.

**Step 3: Perform the final parity walkthrough**

Validate the original report end-to-end:

1. images render correctly on mobile Reading
2. highlights are consistent with the current web design
3. the lookup sidebar capability exists as a mobile-native drawer
4. the learning-mode or Reading identity and top controls are aligned

**Step 4: Commit**

```bash
git add apps/mobile/app/reading/[id].tsx apps/mobile/src/utils/htmlGenerator.ts apps/mobile/src/utils/htmlGenerator.test.ts apps/mobile/src/features/reading
git commit -m "fix: restore mobile reading web parity"
```
