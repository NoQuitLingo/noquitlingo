# Mobile Reading Bounded Retention Design

## Context

The `renderer=pinned` real Reading experiment showed that `ScrollView` plus accumulated rich token trees is not viable for production Reading. React profiler captures showed multi-second commits and eventual app instability when many `NativeSentence` and `Text` nodes stayed mounted. This matches the guardrails in `docs/playbooks/mobile-dev-pitfalls.md` section 20: real Reading must keep the conservative `FlatList` virtualized path and avoid full-document rich/token rendering.

The product goal remains valid: paragraphs should appear with lookup highlights and collocation underline already applied where practical, instead of visibly hydrating from plain/partial styles after the row appears.

## Goal

Use the existing virtualized `NativeReadingRenderer` and add bounded retention plus decoration readiness:

- Keep recently visible rows/chunks mounted or rich-rendered for a short backward window.
- Prepare lookup highlights and collocations ahead of the visible boundary.
- Render near-visible rows with stable semantic token styling once their decoration data is ready.
- Preserve virtualization for far-away content to avoid the `ScrollView` memory/render cliff.

## Non-Goals

- Do not re-enable `NativePinnedReadingRenderer` in real Reading.
- Do not keep the entire chapter mounted from top to current position.
- Do not merge study phrases into single RN `Text` spans.
- Do not make collocation results drive `FlatList extraData` or whole-list rerenders.
- Do not delay word lookup interaction until collocations are available.

## Architecture

The real Reading path stays on `NativeReadingRenderer`:

- `apps/mobile/app/reading/[id].tsx` owns article, lookup, collocation loading, and high-level window state.
- `NativeReadingRenderer` owns virtualized list rendering, layout tracking, lightweight decisions, and local row rendering.
- `NativeParagraphBlock` and `NativeSentence` keep the existing semantic token tree for interactive rows.

Add a bounded retention model around the existing item range reporting:

- Track the current visible item range.
- Derive a retained item range that includes the visible range plus a small backward and forward margin.
- Rows inside the retained range are eligible for rich semantic rendering.
- Rows outside the retained range can remain virtualized or lightweight when mounted by `FlatList`.

Initial suggested values:

- Backward retention: 2 chunks or roughly 8-12 paragraph nodes.
- Forward preparation: 1 chunk or roughly 4-6 paragraph nodes.
- Keep existing conservative `FlatList` settings unless profiler data proves a small change is safe.

## Decoration Readiness

Decoration readiness means the row has stable inputs for its first rich render:

- Lookup/study highlights are available from the content bundle `study_highlights` overlay.
- Collocation detection has been requested for the row's sentence window.
- Loaded collocation results can arrive later as decoration-only updates, but they must not change token keys, token count, line height, padding, or wrapper structure.

The backend bundle overlay now includes current-source `VocabLearningLog` words in `study_highlights`, so lookup highlights should not wait for `/api/vocabulary/logs` drawer data.

Collocation readiness should be tracked separately from lookup readiness:

- Near/visible sentences use foreground `loadCollocations`.
- Far lookahead uses `prefetchCollocations` only.
- Rows may rich-render before collocation is fully loaded if delaying would cause blank content, but the target is to make the forward preparation window load collocations before the row becomes visible.

## Rendering Policy

For each paragraph row:

- If it is visible, critical, or inside the retained/prepared range, render semantic tokens.
- If it is mounted during active scroll but outside the retained/prepared range, render lightweight plain text.
- On scroll idle, hydrate only rows in the retained range, not the entire mounted set.
- Do not pass transient global scroll state as a prop that causes all mounted paragraphs to rerender.

The existing `NativeSentence` styling rules remain:

- Study word/phrase uses pale yellow background plus orange bottom border.
- Collocation uses black/transparent black bottom border.
- Phrase spans preserve word boundaries.
- Token structure remains stable when collocation arrives.

## Data Flow

1. Article bundle loads.
2. `useArticleReader` normalizes `study_highlights` into `studyWordSet` and `studyPhraseSet`.
3. Reading screen computes visible/retained/prepared item ranges from renderer callbacks.
4. Reading screen requests foreground collocation loads for visible and near-forward sentence windows.
5. Reading screen prefetches farther lookahead sentences without forcing visual refresh.
6. `NativeParagraphBlock` subscribes to collocation store only when rich-rendered.
7. Collocation updates notify only subscribed paragraph rows.

## Performance Guardrails

- Real Reading must stay virtualized.
- Avoid `ScrollView` for full chapter rich text.
- Avoid growing mounted rich rows without bounds.
- Keep batch rendering conservative.
- Keep collocation updates localized through `useSyncExternalStore` subscriptions.
- Avoid changing high-cardinality props for all rows during scrolling.

Profiler success criteria:

- No multi-second commits during boundary scrolling.
- Chunk/boundary commits should stay far below 1s on the emulator/dev-client capture.
- `Memo(NativeSentence)` count per commit should reflect the bounded window, not the whole article up to current scroll position.

## Testing And Verification

Automated checks:

- Unit tests for retained range calculation.
- Renderer tests confirming far rows can remain lightweight during active scroll.
- Renderer tests confirming rows in retained/prepared range rich-render without relying on whole-list extraData.
- Existing `renderSentenceTokens` tests stay green.
- Mobile typecheck.

Manual checks:

- Open real Reading through normal route and `renderer=pinned` fallback route.
- Confirm pinned fallback still uses the stable virtualized renderer.
- Scroll down to loading boundary and back up.
- Confirm recent backward rows do not visibly reload.
- Confirm new rows usually appear with lookup highlight and collocation underline already present.
- Capture profiler/HAR again and compare commit size.

## Open Decisions

- Exact backward retention size should be tuned from profiler data after implementation.
- Whether rows should wait briefly for collocations before first rich render needs manual feel testing; a short wait may reduce visual hydration but risks blank/loading delay.
- If JS token tree remains too expensive even with bounded retention, the next architectural option is a carefully measured native attributed text renderer, but previous native text experiments must not be reintroduced without separate recycling/measurement proof.
