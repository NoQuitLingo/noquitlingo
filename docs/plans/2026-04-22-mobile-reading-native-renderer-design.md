# Mobile Reading Native Renderer Design

**Date:** 2026-04-22

## Goal

Replace the mobile Reading screen's `WebView`-based article renderer with a native React Native renderer that uses structured content, stable sentence anchors, and native scrolling primitives so first-open resume and jump behavior become deterministic.

## Current Context

- Mobile Reading currently renders article bodies through `apps/mobile/src/utils/htmlGenerator.ts` and displays them inside `react-native-webview` via `apps/mobile/src/components/UniversalWebView.tsx`.
- The screen coordinator in `apps/mobile/app/reading/[id].tsx` owns article loading, collocation loading, lookup history, lookup jump, word inspector, and resume logic.
- Web Reading is already the product source of truth for sentence semantics, tokenization, study highlights, vocabulary highlights, and collocation emphasis in `apps/web/src/components/content/shared/SentenceBlock.tsx`.
- Mobile already depends on Expo, React Native 0.81, `react-native-reanimated`, and `react-native-gesture-handler`, but it only uses a thin `WebView` wrapper for article content.

## Problem Summary

The repeated "jump to target, flash to top, then jump again" behavior is not just a bad timing edge case. It is a sign that the mobile Reading architecture is working against the product model.

The current flow depends on:

1. generating HTML from structured content,
2. waiting for a native `WebView` load lifecycle,
3. injecting JavaScript to locate DOM nodes,
4. coordinating native navigation timing with DOM scroll timing,
5. preserving position through reloads that are opaque to React Native.

This is fragile for a learning product that requires sentence-level anchors, word taps, lookup jumps, collocation highlights, and reliable continue resume.

## Root Cause Summary

### 1. The renderer boundary is wrong

- The source of truth is already structured article data (`article.blocks`), but mobile converts that data into HTML and then manipulates it indirectly through DOM APIs.
- Resume and lookup jump depend on a secondary coordinate system (`data-index` elements inside injected HTML) instead of native component state and layout.

### 2. `WebView` lifecycle is not the right primitive for sentence resume

- The first-open failure only happens on cold app startup, then becomes stable on the second open.
- That pattern points to native navigation and initial surface stabilization interacting with `WebView` load timing, not to a simple deterministic content bug.
- Even when content timing is improved, the `WebView` still remains an opaque scroll container that can reset independently of the screen state.

### 3. The current architecture duplicates rendering semantics

- Web Reading uses native React rendering semantics through `SentenceBlock.tsx`.
- Mobile reimplements those semantics in HTML/CSS/DOM form.
- This makes parity drift and subtle behavioral bugs much more likely over time.

## Design Decision

Replace the mobile Reading `WebView` article body with a native renderer built on `@shopify/flash-list`, and use `@gorhom/bottom-sheet` for lookup and reading-side utility surfaces.

### Why this approach

- It aligns the renderer with the real data model: structured blocks and sentence indices.
- It removes DOM injection and `WebView` lifecycle dependencies from resume and jump behavior.
- It uses mature, focused libraries for the parts that need library support:
  - `FlashList` for stable large-content virtualization and scroll control
  - `BottomSheet` for mobile-native lookup and inspector surfaces
- It keeps the learning interactions fully under React Native state rather than inside injected HTML.

## Alternatives Considered

### 1. Keep `WebView` and adopt a different wrapper library

Rejected.

- A different `WebView` wrapper does not change the fundamental problem.
- The failure mode comes from `WebView` being an opaque DOM surface coordinated indirectly from React Native.

### 2. Use `react-native-render-html`

Rejected as the main direction.

- It removes part of the `WebView` lifecycle problem, but it still treats the article as HTML-first content.
- Word taps, sentence anchors, study highlights, collocation overlap rules, and lookup jumps would still require extensive custom logic.
- It would be a better display layer than `WebView`, but still the wrong abstraction for a learning reader.

### 3. Adopt a generic EPUB reader SDK such as Readium

Rejected for this use case.

- Those SDKs are strong when the product source of truth is EPUB pagination, CFI anchors, TOC navigation, and standard reader features.
- Our product source of truth is already transformed learning content plus sentence-level study behavior.
- A generic reader SDK would still require heavy integration work for word taps, learning highlights, lookup logs, and sentence-based resume.

## Recommended Stack

### Core libraries

- `@shopify/flash-list`
- `@gorhom/bottom-sheet`

### Existing libraries to keep using

- `react-native-reanimated`
- `react-native-gesture-handler`
- `react-native-safe-area-context`
- existing modal and analytics infrastructure

## Target Architecture

### Screen responsibility split

`apps/mobile/app/reading/[id].tsx` remains the screen coordinator.

It should continue to own:

- article loading via `useArticleReader`
- collocation loading via `useCollocationLoader`
- lookup history fetch and deletion
- word inspector and sentence inspector orchestration
- analytics and reading tracker integration

It should stop owning:

- HTML generation
- JavaScript injection for jump behavior
- `WebView` load-end resume timing

### New native renderer boundary

Create a native feature boundary under `apps/mobile/src/features/reading/native/`.

Recommended files:

- `types.ts`
- `normalizeArticleNodes.ts`
- `sentenceAnchors.ts`
- `renderSentenceTokens.tsx`
- `NativeSentence.tsx`
- `NativeParagraphBlock.tsx`
- `NativeImageBlock.tsx`
- `NativeReadingRenderer.tsx`
- `ReadingLookupSheet.tsx`

## Content Model

### Normalized render nodes

Convert `article.blocks` into native render nodes before rendering.

The normalized node shape should preserve:

- block kind (`heading`, `paragraph`, `image`, optional `meta` intro)
- stable `nodeId`
- source block index
- sentence index range for paragraph nodes
- image metadata and source URLs

### Sentence anchor model

Sentence resume and lookup jump should use a native anchor registry instead of DOM queries.

The registry should track:

- `sentenceIndex -> listItemIndex`
- `sentenceIndex -> localYWithinItem`
- whether the sentence has been measured yet

This enables a two-phase jump:

1. coarse scroll to the owning list item
2. fine adjustment once the target sentence reports layout

## Rendering Model

### Paragraph rendering

Paragraph nodes render as native containers that preserve paragraph grouping, not one sentence per list row.

Inside each paragraph:

- render sentence containers in order
- each sentence exposes `onLayout` for anchor measurement
- each sentence renders token spans as nested `Text` nodes

This preserves a natural reading surface while keeping sentence-level control.

### Token semantics

The native sentence renderer should mirror the semantics from `apps/web/src/components/content/shared/SentenceBlock.tsx`:

- shared word token normalization
- study-word highlight treatment
- study-phrase priority over collocations
- vocabulary highlight treatment
- collocation overlap filtering
- known-item suppression

The goal is semantic parity, not HTML/CSS parity.

## Resume And Jump Strategy

### Continue resume

Resume source of truth remains `resume_sentence_index` from the article metadata.

On screen mount:

1. normalize article nodes
2. build the sentence-to-item index map
3. render `FlashList`
4. perform a coarse `scrollToIndex` to the target sentence's owning paragraph item
5. wait for the target sentence anchor to measure
6. perform a fine `scrollToOffset` adjustment if needed

No `WebView`, no `onLoadEnd`, no DOM retries, no injected scripts.

### Lookup jump

Lookup jump uses the same sentence anchor controller as continue resume.

- tapping a lookup row closes the sheet
- the renderer receives a `jumpToSentence(sentenceIndex)` command
- the controller uses the anchor registry to scroll natively

## Lookup Surface

Replace the current lookup modal path for article-scoped jump behavior with `@gorhom/bottom-sheet`.

The lookup sheet should show:

- term text
- short context
- count
- delete action

It should remain separate from the dictionary detail inspector, which can stay modal-based if that remains the better UX.

## Reading Tracker Integration

Sentence visibility tracking should move from `WebView` message bridge events to native list/viewability signals.

Recommended strategy:

- use `FlashList` item visibility plus sentence-level anchor hints for coarse tracking
- emit `tracker.onSentenceView(...)` when the active visible sentence changes

This removes the dependence on `IntersectionObserver` inside HTML.

## Error Handling

- If lookup history fails, the native renderer still opens and the bottom sheet shows empty state.
- If a target sentence has not measured yet, the scroll controller keeps one pending jump request and retries only after native layout callbacks, not arbitrary timeouts.
- If an image fails to load, preserve layout chrome and render an inline fallback state.
- If a sentence index is missing from the normalized content map, the controller should no-op cleanly and log a bounded warning.

## Migration Strategy

### Phase 1: Add the native renderer in parallel

- Build the native renderer behind a local screen flag.
- Keep the old `WebView` path temporarily for comparison.

### Phase 2: Cut over Reading screen integration

- Switch continue resume, lookup jump, and sentence tracking to the native renderer.
- Keep dictionary and sentence inspector behavior consistent with the current screen.

### Phase 3: Remove the mobile article `WebView` path

- Delete `generateArticleHTML(...)` usage from mobile Reading.
- Keep `htmlGenerator.ts` only if another mobile surface still truly depends on it.

## Non-Goals

- Rewriting web Reading
- Adopting a generic EPUB SDK as the mobile source of truth
- Changing backend content bundle contracts
- Changing dictionary business logic or learning APIs outside the mobile renderer migration

## Testing Strategy

### Unit tests

- normalized node generation
- sentence anchor mapping
- sentence token rendering semantics
- lookup jump controller behavior

### Integration tests

- continue resume coarse and fine scroll behavior
- lookup jump on first open and second open
- study-word, study-phrase, vocabulary, and collocation rendering parity

### Manual verification

Verify on simulator or device:

1. first app launch -> continue -> Reading resumes without flash-to-top
2. second open behaves the same as first open
3. lookup jump lands on the correct sentence
4. word taps still open dictionary detail
5. images render and keep scroll stable

## Success Criteria

This migration is complete when:

- mobile Reading no longer uses a `WebView` to render article bodies
- continue resume is stable on both cold and warm app opens
- lookup jump and continue resume use the same native sentence-anchor controller
- mobile highlight semantics match the current web reading behavior closely enough that a dedicated HTML renderer is no longer needed
