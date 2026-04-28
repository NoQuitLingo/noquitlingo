# Reading Virtualized Renderer Design

## Verdict

The current web Reading renderer uses progressive prefix rendering: when the user resumes or jumps to sentence `N`, the page renders every sentence from `0..N`. This is not a sound foundation for long EPUB chapters. The target architecture should replace the prefix renderer with a virtualized, windowed renderer while preserving the existing Reading business APIs and interaction model.

## Goals

- Make deep resume and sidebar jumps fast and bounded by viewport size, not chapter length.
- Keep the Reading sidebar, WordInspector, lookup logging, study highlights, and progress tracking behavior intact.
- Bound collocation work to the visible window plus overscan.
- Avoid DOM polling and broad `querySelectorAll` scans as primary orchestration mechanisms.

## Target Architecture

- `ReadingMode` remains the route-level owner for loading, article selection, sidebar state, WordInspector, and tracker lifecycle.
- The text body moves to a `ReadingVirtualizedRenderer` powered by `react-virtuoso`.
- Article `blocks` are normalized into a flat node list. Paragraph nodes keep sentence ranges so a sentence index can map to a virtual item index.
- Resume uses `initialTopMostItemIndex` or `scrollToIndex` instead of expanding `visibleCount` to the resume sentence.
- Sidebar item jumps call a renderer handle such as `scrollToSentence(index)`, which maps the sentence to a virtual item and scrolls through Virtuoso.
- Visible range changes are emitted from the virtual list and used to schedule collocation loading for nearby sentences only.
- Per-sentence filtered collocation arrays should be stable when content has not changed, so background collocation batches do not re-render the whole reader.

## Reuse

- Keep `/api/content/bundle`, `/api/content/continue`, `ContentProgressCursor`, lookup APIs, and the existing Reading heartbeat endpoint.
- Keep `SentenceBlock` as the per-sentence renderer.
- Reuse the existing `react-virtuoso` dependency and patterns from `AudioContentRenderer`.

## Replace

- Replace `TextContentRenderer` prefix loading for Reading with virtualization.
- Remove Reading resume/jump paths that rely on `visibleCount = target + 1`, DOM polling, or interval retries.
- Replace Reading collocation DOM `MutationObserver` scanning with visible-range driven loading.

## Validation

- Resume to a deep chapter should render only a bounded number of DOM sentence nodes.
- Sidebar open should be responsive even while collocations are loading.
- Sidebar item jump should complete without waiting for a large prefix render.
- Existing TypeScript/build checks should pass.
