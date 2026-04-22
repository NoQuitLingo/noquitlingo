# Mobile Reading Native Renderer Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace the mobile Reading screen's `WebView` article body with a native `FlashList`-based renderer and `BottomSheet` lookup surface so sentence resume and lookup jumps are reliable on first open.

**Architecture:** Keep `apps/mobile/app/reading/[id].tsx` as the screen coordinator, but move rendering into a new native feature boundary under `apps/mobile/src/features/reading/native/`. Use structured render nodes, a native sentence anchor registry, and one shared jump controller for continue resume and lookup jumps.

**Tech Stack:** React Native, Expo, TypeScript, `@shopify/flash-list`, `@gorhom/bottom-sheet`, `react-native-reanimated`, `react-native-gesture-handler`, Vitest

---

### Task 1: Add the native Reading dependencies

**Files:**
- Modify: `apps/mobile/package.json`

**Step 1: Add the dependencies**

Add:

- `@shopify/flash-list`
- `@gorhom/bottom-sheet`

**Step 2: Install workspace dependencies**

Run: `pnpm install`
Expected: lockfile and mobile package dependency graph update successfully.

**Step 3: Verify type resolution**

Run: `pnpm --filter @lumoralingo/mobile exec tsc --noEmit -p tsconfig.json`
Expected: PASS.

**Step 4: Commit**

```bash
git add apps/mobile/package.json pnpm-lock.yaml
git commit -m "feat: add native mobile reading renderer dependencies"
```

### Task 2: Normalize article blocks into native render nodes

**Files:**
- Create: `apps/mobile/src/features/reading/native/types.ts`
- Create: `apps/mobile/src/features/reading/native/normalizeArticleNodes.ts`
- Test: `apps/mobile/src/features/reading/native/normalizeArticleNodes.test.ts`

**Step 1: Write the failing test**

Add tests that require `normalizeArticleNodes(...)` to:

- preserve block order for headings, paragraphs, and images
- assign stable `nodeId` values
- compute sentence index ranges for paragraph nodes
- expose a `sentenceToNodeIndex` lookup map

**Step 2: Run the test to verify it fails**

Run: `pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/normalizeArticleNodes.test.ts`
Expected: FAIL because the native normalization helper does not exist yet.

**Step 3: Write the minimal implementation**

Implement `normalizeArticleNodes(article)` so it returns:

- `nodes`
- `sentenceToNodeIndex`
- `totalSentenceCount`

with paragraph node metadata shaped for sentence anchors.

**Step 4: Run the test to verify it passes**

Run: `pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/normalizeArticleNodes.test.ts`
Expected: PASS.

**Step 5: Commit**

```bash
git add apps/mobile/src/features/reading/native/types.ts apps/mobile/src/features/reading/native/normalizeArticleNodes.ts apps/mobile/src/features/reading/native/normalizeArticleNodes.test.ts
git commit -m "feat: normalize mobile reading nodes"
```

### Task 3: Add sentence anchor helpers for coarse and fine native scrolling

**Files:**
- Create: `apps/mobile/src/features/reading/native/sentenceAnchors.ts`
- Test: `apps/mobile/src/features/reading/native/sentenceAnchors.test.ts`

**Step 1: Write the failing test**

Add tests that require the anchor helpers to:

- register paragraph ownership for sentence indices
- store per-sentence layout offsets once measured
- return a coarse jump target when only paragraph ownership is known
- return a fine jump plan when local sentence layout is known

**Step 2: Run the test to verify it fails**

Run: `pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/sentenceAnchors.test.ts`
Expected: FAIL because the anchor helper does not exist yet.

**Step 3: Write the minimal implementation**

Implement a small anchor registry with helpers such as:

- `createSentenceAnchorRegistry()`
- `registerSentenceOwner(...)`
- `registerSentenceLayout(...)`
- `getSentenceScrollPlan(...)`

**Step 4: Run the test to verify it passes**

Run: `pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/sentenceAnchors.test.ts`
Expected: PASS.

**Step 5: Commit**

```bash
git add apps/mobile/src/features/reading/native/sentenceAnchors.ts apps/mobile/src/features/reading/native/sentenceAnchors.test.ts
git commit -m "feat: add sentence anchor helpers for native reading"
```

### Task 4: Port sentence token semantics from web into native helpers

**Files:**
- Create: `apps/mobile/src/features/reading/native/renderSentenceTokens.tsx`
- Test: `apps/mobile/src/features/reading/native/renderSentenceTokens.test.tsx`
- Read for reference: `apps/web/src/components/content/shared/SentenceBlock.tsx`
- Read for reference: `packages/shared/src/utils/collocationHighlight.ts`

**Step 1: Write the failing test**

Add tests that require the helper to render native token spans with the same semantic priorities as web:

- study phrase beats collocation styling
- study word styling applies to isolated tokens
- vocabulary highlight styling applies only when appropriate
- known items suppress collocation or highlight emphasis

**Step 2: Run the test to verify it fails**

Run: `pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/renderSentenceTokens.test.tsx`
Expected: FAIL because the native token renderer does not exist yet.

**Step 3: Write the minimal implementation**

Implement the normalization and overlap rules in a React Native-safe token renderer that returns nested `Text` nodes or token descriptors ready for `Text` rendering.

**Step 4: Run the test to verify it passes**

Run: `pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/renderSentenceTokens.test.tsx`
Expected: PASS.

**Step 5: Commit**

```bash
git add apps/mobile/src/features/reading/native/renderSentenceTokens.tsx apps/mobile/src/features/reading/native/renderSentenceTokens.test.tsx
git commit -m "feat: port sentence token semantics to native mobile reading"
```

### Task 5: Build native sentence and block components

**Files:**
- Create: `apps/mobile/src/features/reading/native/NativeSentence.tsx`
- Create: `apps/mobile/src/features/reading/native/NativeParagraphBlock.tsx`
- Create: `apps/mobile/src/features/reading/native/NativeImageBlock.tsx`
- Test: `apps/mobile/src/features/reading/native/NativeParagraphBlock.test.tsx`

**Step 1: Write the failing test**

Add tests that require:

- `NativeParagraphBlock` to render sentences in order
- each sentence to expose layout callbacks with its sentence index
- token taps to emit the selected word and sentence text
- image blocks to render from the provided mobile asset URL

**Step 2: Run the test to verify it fails**

Run: `pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/NativeParagraphBlock.test.tsx`
Expected: FAIL because the native block components do not exist yet.

**Step 3: Write the minimal implementation**

Implement the paragraph, sentence, and image block components without list orchestration yet.

**Step 4: Run the test to verify it passes**

Run: `pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/NativeParagraphBlock.test.tsx`
Expected: PASS.

**Step 5: Commit**

```bash
git add apps/mobile/src/features/reading/native/NativeSentence.tsx apps/mobile/src/features/reading/native/NativeParagraphBlock.tsx apps/mobile/src/features/reading/native/NativeImageBlock.tsx apps/mobile/src/features/reading/native/NativeParagraphBlock.test.tsx
git commit -m "feat: add native reading block components"
```

### Task 6: Build the `FlashList`-based native Reading renderer

**Files:**
- Create: `apps/mobile/src/features/reading/native/NativeReadingRenderer.tsx`
- Test: `apps/mobile/src/features/reading/native/NativeReadingRenderer.test.tsx`

**Step 1: Write the failing test**

Add tests that require `NativeReadingRenderer` to:

- render normalized nodes through `FlashList`
- expose an imperative `jumpToSentence(sentenceIndex)` API
- perform coarse paragraph scroll first
- request fine sentence adjustment after layout measurement

**Step 2: Run the test to verify it fails**

Run: `pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/NativeReadingRenderer.test.tsx`
Expected: FAIL because the native renderer does not exist yet.

**Step 3: Write the minimal implementation**

Implement `NativeReadingRenderer` with:

- `FlashList`
- anchor registry wiring
- imperative ref methods for `jumpToSentence(...)`
- `onVisibleSentenceChange` callback for tracker integration

**Step 4: Run the test to verify it passes**

Run: `pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/NativeReadingRenderer.test.tsx`
Expected: PASS.

**Step 5: Commit**

```bash
git add apps/mobile/src/features/reading/native/NativeReadingRenderer.tsx apps/mobile/src/features/reading/native/NativeReadingRenderer.test.tsx
git commit -m "feat: add native flash-list reading renderer"
```

### Task 7: Add the lookup bottom sheet surface

**Files:**
- Create: `apps/mobile/src/features/reading/native/ReadingLookupSheet.tsx`
- Test: `apps/mobile/src/features/reading/native/ReadingLookupSheet.test.tsx`

**Step 1: Write the failing test**

Add tests that require the lookup sheet to:

- show article-scoped lookup rows
- emit jump events for the tapped sentence index
- emit delete events for row removal
- render a stable empty state when no items exist

**Step 2: Run the test to verify it fails**

Run: `pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/ReadingLookupSheet.test.tsx`
Expected: FAIL because the lookup sheet does not exist yet.

**Step 3: Write the minimal implementation**

Implement the bottom-sheet wrapper and row rendering with mobile-native interactions.

**Step 4: Run the test to verify it passes**

Run: `pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/ReadingLookupSheet.test.tsx`
Expected: PASS.

**Step 5: Commit**

```bash
git add apps/mobile/src/features/reading/native/ReadingLookupSheet.tsx apps/mobile/src/features/reading/native/ReadingLookupSheet.test.tsx
git commit -m "feat: add mobile reading lookup sheet"
```

### Task 8: Integrate the native renderer into the Reading screen behind a temporary cutover flag

**Files:**
- Modify: `apps/mobile/app/reading/[id].tsx`
- Modify if needed: `apps/mobile/src/features/reading/resume.ts`
- Modify if needed: `apps/mobile/src/features/reading/lookupItems.ts`

**Step 1: Write the failing integration test**

Add or extend a screen-level test that requires the Reading screen to:

- render `NativeReadingRenderer` when the native path is enabled
- pass lookup items into `ReadingLookupSheet`
- route continue resume through the renderer ref instead of JavaScript injection

**Step 2: Run the test to verify it fails**

Run: `pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/resume.test.ts src/features/reading/lookupItems.test.ts`
Expected: FAIL because the screen still depends on the `WebView` path.

**Step 3: Write the minimal implementation**

Update the Reading screen to:

- stop rendering `UniversalWebView` for the native path
- mount `NativeReadingRenderer`
- call `rendererRef.current?.jumpToSentence(...)` for continue resume and lookup jumps
- use `onVisibleSentenceChange` to drive `tracker.onSentenceView(...)`

**Step 4: Run the focused tests to verify they pass**

Run: `pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/resume.test.ts src/features/reading/lookupItems.test.ts src/features/reading/native/NativeReadingRenderer.test.tsx`
Expected: PASS.

**Step 5: Commit**

```bash
git add apps/mobile/app/reading/[id].tsx apps/mobile/src/features/reading/resume.ts apps/mobile/src/features/reading/lookupItems.ts apps/mobile/src/features/reading/native
git commit -m "feat: integrate native mobile reading renderer"
```

### Task 9: Remove mobile Reading's `WebView` body path

**Files:**
- Modify: `apps/mobile/app/reading/[id].tsx`
- Delete or stop using: `apps/mobile/src/components/UniversalWebView.tsx` (only if unused elsewhere)
- Delete or stop using: `apps/mobile/src/utils/htmlGenerator.ts` (only if unused elsewhere)
- Delete or update: `apps/mobile/src/utils/htmlGenerator.test.ts`

**Step 1: Verify whether `UniversalWebView` and `htmlGenerator` are still used elsewhere**

Run: `rg "UniversalWebView|generateArticleHTML" apps/mobile`
Expected: either mobile Reading is the last consumer or remaining consumers are explicit.

**Step 2: Remove the dead Reading path only**

Delete or detach the old `WebView` Reading code, but keep any shared utility that still has real consumers.

**Step 3: Run regression tests**

Run: `pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/*.test.ts* src/features/reading/*.test.ts src/components/dictionaryModalState.test.ts`
Expected: PASS.

**Step 4: Commit**

```bash
git add apps/mobile/app/reading/[id].tsx apps/mobile/src/features/reading apps/mobile/src/components apps/mobile/src/utils
git commit -m "refactor: remove webview-based mobile reading path"
```

### Task 10: Run final verification on the native renderer migration

**Files:**
- Modify if needed: `apps/mobile/app/reading/[id].tsx`
- Modify if needed: `apps/mobile/src/features/reading/native/*`

**Step 1: Run the focused automated checks**

Run: `pnpm --filter @lumoralingo/mobile exec vitest run src/features/reading/native/*.test.ts* src/features/reading/*.test.ts src/components/dictionaryModalState.test.ts`
Expected: PASS.

**Step 2: Run TypeScript**

Run: `pnpm --filter @lumoralingo/mobile exec tsc --noEmit -p tsconfig.json`
Expected: PASS.

**Step 3: Run the mobile style guardrail**

Run: `pnpm --filter @lumoralingo/mobile lint`
Expected: PASS.

**Step 4: Manual verification**

Verify on device or simulator:

1. cold app launch -> homepage continue -> Reading opens directly at saved sentence with no flash-to-top
2. warm reopen behaves the same as cold open
3. lookup sheet jump lands on the correct sentence
4. word taps still open dictionary detail
5. images render without destabilizing scroll position

**Step 5: Commit**

```bash
git add apps/mobile/app/reading/[id].tsx apps/mobile/src/features/reading/native apps/mobile/src/features/reading apps/mobile/src/components apps/mobile/src/utils
git commit -m "feat: migrate mobile reading to native renderer"
```
