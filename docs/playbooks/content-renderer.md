# Content Renderer System

统一的内容渲染系统，支持不同内容类型（epub、podcast、audiobook）的渲染。

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│  ContentRendererRegistry (singleton)                        │
│  - register(sourceType, renderer)                           │
│  - getRendererForBundle(bundle) → ContentRenderer           │
└───────────────────────────┬─────────────────────────────────┘
                            │
        ┌───────────────────┼───────────────────┐
        │                   │                   │
        ▼                   ▼                   ▼
┌───────────────┐   ┌───────────────┐   ┌───────────────┐
│ TextContent   │   │ AudioContent  │   │ (Future)      │
│ Renderer      │   │ Renderer      │   │ ComicRenderer │
│ epub/rss/text │   │ audiobook     │   │               │
└───────────────┘   └───────────────┘   └───────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────────┐
│  SentenceBlock (shared component)                           │
│  - Vocabulary highlights (COCA/CET) - green                 │
│  - Study word highlights - amber underline                  │
│  - Study phrase highlights - amber background               │
│  - Collocation highlights - gold dashed border              │
└─────────────────────────────────────────────────────────────┘
```

## Key Files

| File                                                                 | Description                       |
| -------------------------------------------------------------------- | --------------------------------- |
| `apps/web/src/components/content/registry.ts`                        | Renderer registry singleton       |
| `apps/web/src/components/content/types.ts`                           | Type definitions                  |
| `apps/web/src/components/content/renderers/TextContentRenderer.tsx`  | Text content (epub/rss)           |
| `apps/web/src/components/content/renderers/AudioContentRenderer.tsx` | Audio content (podcast/audiobook) |
| `apps/web/src/components/content/shared/SentenceBlock.tsx`           | Unified sentence rendering        |
| `apps/web/src/components/reading/MemoizedSentence.jsx`               | Re-exports SentenceBlock (legacy) |

## Props Interface

```typescript
interface ContentRendererProps {
  bundle: ContentBundle;
  highlightSet?: Set<string>; // Vocabulary (COCA/CET) - green
  studyWordSet?: Set<string>; // Single words looked up - amber underline
  studyPhraseSet?: Set<string>; // Phrases looked up - amber background
  knownWords?: Set<string>; // Words to exclude from highlighting
  showHighlights?: boolean;
  getCollocations?: (sentence: string) => Collocation[]; // Dynamic collocation loading
  onWordClick?: (word: string, sentence: string) => void;
  onSentenceClick?: (sentence: string, meta?: any) => void;
  onImageClick?: (src: string, alt?: string, caption?: string) => void;
  tracker?: ReadingTrackerRef;
  visibleCount?: number;
  metadata?: Record<string, any>;
}
```

## Collocation Detection System

### Architecture

```
┌─────────────────────────────────────────────────────────────┐
│  useCollocationLoader (packages/shared)                     │
│  - loadCollocations(sentences[]) → triggers API call        │
│  - getCollocations(sentence) → Collocation[]                │
│  - Frontend cache (Map<hash, Collocation[]>)                │
└───────────────────────────┬─────────────────────────────────┘
                            │ POST /api/sentence-study/detect-collocations-batch
                            ▼
┌─────────────────────────────────────────────────────────────┐
│  Backend 3-Layer Cache                                      │
│  1. Memory cache (LRU)                                      │
│  2. Database cache (collocation_cache table)                │
│  3. LLM generation (fallback)                               │
└─────────────────────────────────────────────────────────────┘
```

### Usage Pattern

```jsx
// In a view component
const { getCollocations, loadCollocations } = useCollocationLoader();

// Load collocations when content is ready
useEffect(() => {
  if (sentences.length > 0) {
    loadCollocations(sentences.slice(0, 20)); // Load first batch
  }
}, [sentences]);

// Pass to renderer
<TextContentRenderer
  getCollocations={getCollocations}
  studyWordSet={studyWordSet}
  studyPhraseSet={studyPhraseSet}
  // ... other props
/>;
```

### Prefetch Scheduling

Foreground detection owns provider capacity. If the prefetch debounce expires
while foreground work is active, retain only the latest requested window and
re-debounce after that request settles; do not require another scroll event to
resume it. Serialized foreground windows still take priority. Scope changes,
disable/re-enable, and unmount must discard deferred prefetch demand.

### Key Files

- `packages/shared/src/hooks/useCollocationLoader.ts` - Frontend hook
- `app/api/routers/learning/sentence_study.py` - `/detect-collocations-batch` endpoint
- `app/services/learning/sentence_study_service.py` - Collocation generation, validation, and span resolution

### Detection Output Contract

The LLM returns plain text rather than a JSON tool call. Each non-empty line is
`text,key_word,difficulty`; a single `-` means no collocations. The parser uses a
right split so punctuation commas inside copied `text` do not shift the final two
fields. Malformed, single-token, or wholly unmatched output gets one strict,
reason-specific retry. Transitional JSON model output and legacy indexed cache
payloads remain accepted.

The batch endpoint is partial-success: provider-generation failures are returned
under `failures[sentence]` while successful sentences remain under
`results[sentence]` when the request opts in with `allow_partial_results=true`.
The flag defaults to false so older clients retain the whole-batch 503 contract
and cannot mis-cache an omitted sentence as an empty result. Opted-in clients
cache only sentences explicitly present in `results`; failures and missing keys
remain uncached and receive a short retry cooldown. For compatibility with older
backends, a 503 batch is split with a bounded request budget so one bad sentence
does not stop later chunks. A 429 is still a whole-batch overload signal and
follows `Retry-After`.

The model does not return word indices. The backend validates that `text` is an
exact contiguous sentence phrase, repairs unusable headwords, derives
`start_word_idx` and `end_word_idx`, deduplicates rows, and expands a repeated
phrase to every matching occurrence. Web/Mobile still receive the existing
indexed API shape for rendering.

### Cache Reset After Prompt/Schema Changes

When collocation prompt/schema changes, clear historical cache to force re-detection.

```bash
uv run python scripts/clear_collocation_cache.py --yes
```

If running in Docker production:

```bash
sudo lumora compose exec -T app python scripts/clear_collocation_cache.py --yes
sudo lumora compose restart app
sudo lumora status
```

## Common Pitfalls

### 1. Renderer Bypassing Custom Logic

**Problem**: When using `rendererRegistry.getRendererForBundle()`, the renderer handles all rendering internally. Custom logic in the parent component won't be executed.

**Solution**: Pass custom logic via props to the renderer.

```jsx
// BAD - renderContent() won't be called when renderer is active
const renderer = rendererRegistry.getRendererForBundle(article);
return renderer ? renderer.render({...}) : renderContent();

// GOOD - pass getCollocations to renderer
return renderer.render({
  bundle: article,
  getCollocations,  // Pass the callback
  // ... other props
});
```

### 2. Props Interface Mismatch (studyHighlightSet)

**Problem**: Old code used `studyHighlightSet` for both words and phrases. This doesn't support different rendering styles.

**Solution**: Use `studyWordSet` + `studyPhraseSet` separately.

| Prop             | Content            | Rendering Style           |
| ---------------- | ------------------ | ------------------------- |
| `studyWordSet`   | Single words       | Amber underline           |
| `studyPhraseSet` | Multi-word phrases | Amber background + border |

```jsx
// BAD
data.studyHighlightSet = new Set(study_highlights);

// GOOD
data.studyWordSet = new Set();
data.studyPhraseSet = new Set();
study_highlights.forEach((item) => {
  if (item.includes(" ")) {
    data.studyPhraseSet.add(item.toLowerCase());
  } else {
    data.studyWordSet.add(item.toLowerCase());
  }
});
```

### 3. Static Collocations Array

**Problem**: Passing collocations as a static array doesn't work because each sentence needs its own collocations.

**Solution**: Use `getCollocations` callback pattern.

```jsx
// BAD - same collocations for all sentences
<SentenceBlock collocations={allCollocations} />

// GOOD - per-sentence collocations via callback
<SentenceBlock collocations={getCollocations(sentence)} />
```

### 4. MemoizedSentence vs SentenceBlock

**Problem**: Two similar components existed causing code duplication.

**Solution**: `MemoizedSentence.jsx` now re-exports `SentenceBlock`. Always use `SentenceBlock` for new code.

```jsx
// MemoizedSentence.jsx (current implementation)
import { SentenceBlock } from "../content/shared";
export default SentenceBlock;
```

### 5. Audio Content Collocation Support

When adding collocation support to audio content (podcast/audiobook):

1. Add `getCollocations` prop to `AudioSegmentBlockProps`
2. Pass it through: `AudioPlayerUI` → `AudioSegmentBlock` → `SentenceBlock`
3. Load collocations in the view component using `useCollocationLoader`

```jsx
// UnifiedPlayerView.jsx
const { getCollocations, loadCollocations } = useCollocationLoader();

useEffect(() => {
  if (bundle?.blocks) {
    const sentences = bundle.blocks
      .filter((b) => b.type === "audio_segment")
      .flatMap((b) => b.sentences || [b.text]);
    loadCollocations(sentences.slice(0, 20));
  }
}, [bundle]);

<AudioPlayerUI getCollocations={getCollocations} {...props} />;
```

### 6. Reading Wordlist Highlights "No Effect" Debugging

If switching CET/COCA ranges causes a visible reload but zero highlight changes, check these in order:

1. **Wordbook data exists**: `GET /api/books/` must not be empty.
   - Local recovery: `uv run python scripts/seed_word_lists.py`
2. **Bundle response actually changes**: inspect `GET /api/content/bundle?source_id=...&book_code=...`
   - Compare `highlights.length` across different `book_code` / ranges.
3. **Source content has enough text**: ad/cover chapters can legitimately return near-zero highlights.

Without seeded `word_books`/`word_book_entries`, UI switches will look broken even when frontend state updates correctly.

### 7. Separate Wordlist Toggle From Study Highlights

In Reading mode, treat these as two independent channels:

- **Wordlist highlights** (`highlightSet`, CET/COCA) -> controlled by wordlist toggle.
- **Study highlights** (`studyWordSet`/`studyPhraseSet`, lookup history) -> should remain visible independently.

Do **not** use one shared `showHighlights` boolean to gate both channels; otherwise turning off noisy wordlist highlights will also hide user-inspected words/collocations.

### 8. Cross-Mode Lookup Continuity Contract (Sentence Study -> Reading)

Reading study highlights use a two-layer model:

1. **Global baseline** from `bundle.study_highlights` (aggregated Sentence Study `word_clicks`/`phrase_clicks`).
2. **Source-scoped overlay** from `/api/vocabulary/logs?source_id=...` (for per-article lookup history/sidebar actions).
   Web and mobile use `scope=current_book` for strict EPUB artifact IDs, then retain the exact current unit plus prior-model rows whose context sentence resolves uniquely in the current unit; same-model sibling units and other artifacts stay excluded.

Implication:

- Sentence Study unknown words/collocations should still appear in Reading highlights via the global baseline even if lookup logs are not source-scoped.
- Wordlist toggle must not hide this global study-highlight layer.

## Reading WordWise Annotations

### Product Contract

- Show short **simple-English meanings directly below highlighted targets**, like
  the sibling extension / Kindle; not sentence footers, dictionary sheets, or
  explanation-locale translations. The extension is a UX reference, not a runtime
  dependency.
- Marker taps keep the existing highlight/save operation and reveal a hint without
  opening lookup. Normal clicks still open lookup. Web/Desktop Ctrl/⌘+click
  quick-marks with Marker Mode off; two short Ctrl/⌘ **key taps**, not word double
  clicks, toggle automatic hints. Ignore editing, dialogs, held/repeated keys,
  other shortcuts, pointer gestures and window blur.
- The toolbar button beside Marker Mode and Learning settings share the persisted
  `readingWordWiseEnabled` preference, default false. Automatic mode explains
  visible **rendered wordlist/study highlights** by default, not merely detected
  collocation underlines. Learning settings also sync
  `readingWordWiseIncludeUnhighlightedCollocations` (default false); opting in
  includes all visible rendered collocations. Both modes respect mastery and
  collocation-display rules and never mark words or write learning state.
  Renderers register highlighted targets separately from unhighlighted detected
  collocations; the shared WordWise owner selects demand and hides ineligible
  cached hints immediately when the setting changes, without replacing tokens.
- Web virtual-reader visible ranges belong to the article ID. Do not reset a
  range in a parent mount/passive effect: the virtual list can publish during
  layout and deduplicates unchanged ranges, leaving collocation detection idle
  until a scroll if that publication is erased. Retire old-article ranges by
  ownership instead; cover first layout publication and article transitions in
  `ReaderView.visibleRange.behavior.test.tsx`.
- Explicit marker taps work with automatic mode off. Turning automatic mode off
  hides hints and resets expansion; a later explicit tap can reveal one again.
  `markerModePrefetchExplanation` remains an independent full-explanation setting.
- Enable only in normal text Reading, not Article Review or page/image readers.

### Ownership

| Boundary                                              | Owner                                                                                                                       |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Authenticated `POST /api/reading/wordwise` and schema | `app/api/routers/content_interfaces/reading.py`, `app/models/content/reading_wordwise_schemas.py`                           |
| Provider admission, prompt, validation and cache      | `app/services/learning/reading_wordwise_service.py`                                                                         |
| Typed client                                          | `packages/api/src/readingWordWise.ts`                                                                                       |
| Scoped demand and per-sentence subscriptions          | `packages/shared/src/utils/readingWordWise.ts`, `packages/shared/src/hooks/useReadingWordWise.ts`                           |
| Shared annotation geometry                            | `packages/shared/src/utils/wordWiseLayout.ts`                                                                               |
| Web / Native measured layers                          | `apps/web/src/components/reading/ReadingWordWiseTips.tsx`, `apps/mobile/src/features/reading/native/NativeWordWiseTips.tsx` |

### Layout Guardrails

- Preserve original word/space/punctuation hosts, horizontal advances, token keys
  and touch behavior. Never widen a word for its meaning or merge native phrase
  tokens into an unbreakable box: wrapping and virtual-list anchors must not change.
- Measure relative to the existing paragraph/token row, not screen coordinates.
  Draw annotations in a separate layer with real vertical space below the text.
  Wrapped phrases anchor to their last-line fragment; repeated occurrences have
  separate anchors while sharing a contextual result.
- Measure each hint's rendered text width (including label padding) before
  allocating nearest-center slots. Character-count estimates create oversized
  boxes that push the visible text away from its word at row edges. Measurement
  probes must be independent of the clipped/expanded label and hidden from
  accessibility; invalidate their widths when text or font metrics change.
- Allocate nearest-center slots, clamp to row edges and ellipsize crowded hints.
  Web hover widens horizontally without changing lane height, avoiding pointer
  oscillation. Web focus/click or Mobile hint taps reveal the full meaning with
  opaque backing and enough wrapping space; Escape/blur collapses Web expansion.
- Re-measure on width, font scale or authoritative span changes and reject stale
  async measurements. Results update the annotation subtree, not every token;
  lane-height changes may update sentence spacing without replacing token hosts.
  Keep English content LTR inside RTL UI.
- Do not create automatic loading lanes throughout overscan. Present them when
  visible and scrolling settles; retain presented lanes while scrolling to avoid
  paragraph collapse behind the reader.

### Demand And Provider Safety

- Own one controller per backend/account/source, prepare targets at registration,
  and dispatch **one active batch of at most eight** from current visible demand,
  prioritizing manual taps. Pause during native scrolling/restoration and cancel
  on reader inactivity or owner replacement. Do not scan/prefetch the whole chapter.
- Separate settings/scroll publication from owner teardown. Stale requests cannot
  publish into a new owner; bound caches, abort/deadline timers and manual targets.
  Outcome eviction bounds unmounted contexts, not all mounted presentations.
- Authentication closes its short DB session before provider work. The service
  never acquires a DB session or writes learning state; use shared `llm_service`
  with bounded per-process admission, no waiting queue and a generation deadline.
  Admission is not a per-user billing quota. Never log quoted prompt content.
- Bound target/context sizes and center context on the target. Cache by user,
  provider/model, context and prompt version; bump the version on semantic changes.
  Keep the target's grammatical role and meaning without absorbing negation or
  borrowing surrounding subjects/objects. Exact tuning limits live in the owners.
- Validate response IDs and short English glosses. Cache explicit `unavailable`,
  not malformed/missing `error` results. Use safe busy/provider codes and explicit
  inline retry, never raw error messages or unbounded automatic retries.
  UI copy uses `reading:wordWise.*`; `annotationLabel` source-equality exceptions
  allow only a reviewed neutral separator, not untranslated product sentences.

### Verification

For cross-boundary changes run `pnpm test:ci`, the backend fast gate and
`pnpm --filter @lumoralingo/web test:e2e e2e/critical-reading.spec.ts`. Keep the
pool-size-one API test proving blocked generation holds no connection. Mocked
rectangles in geometry/component tests do not prove physical layout.

On a real device verify word/phrase marking versus normal lookup, reload
persistence, crowded/long and wrapped hints, font scaling, retry without another
mark, scroll continuation and leaving Reading. Check target/label bounds and
next-line clearance. Controlled responses establish geometry and demand bounds,
not AI quality or latency; spot-check real generation separately with public
synthetic contexts. Use the [device debugging](mobile-cdp-adb-debugging.md#foreground-and-automation-pitfalls)
and [profiler fixture/cleanup](mobile-react-profiler.md#safe-diagnostic-fixtures)
rules. Keep individual run reports in `docs/local/reading-wordwise/`.

## Native Inline-Span Preparation

`normalizeArticleNodes.ts` prepares sentence-relative inline styles once per block
through `buildNativeBlockSentenceInlineSpans`. Plain paragraphs skip offset
resolution entirely. For ordered, non-overlapping sentence ranges, distribute
each style only to its intersecting sentences; preserve source style order and
hard-break boundary rules. Unusual overlapping/out-of-order explicit ranges use
the existing slice semantics, not the ordered-range optimization. Do not put
whole-block offset resolution or a whole-style-list scan back in each chunk's
sentence mapper.

## Native Reading Vocabulary Snapshots

`renderSentenceTokens.tsx` shares known-word normalization and a first-word
study-phrase index across sentence rows using weakly held set-identity caches.
Treat vocabulary sets as immutable snapshots: replace the set when membership
changes, including local lookup overlays and account switches. Do not mutate a
previously published set in place. Phrase selection must preserve longest-first
and insertion-order overlap precedence, Unicode/apostrophe handling, ordinary
word lookup, and stable token keys/character ranges when decorations change.

`lookupNormalization.ts` separately shares known-word preparation for paragraph
late-collocation lookup. That comparison lowercases and collapses whitespace but
preserves punctuation and apostrophe forms; do not substitute the token builder's
broader alias normalization. New paragraph instances must reuse the prepared
snapshot rather than each scanning the full known-word set.

## Highlight Styling Reference

| Type             | Data Source                            | Style                     |
| ---------------- | -------------------------------------- | ------------------------- |
| Vocabulary words | `highlightSet`                         | Green underline           |
| Studied words    | `studyWordSet`                         | Amber underline           |
| Studied phrases  | `studyPhraseSet` + collocation match   | Amber background + border |
| Detected phrases | `collocations` (not in studyPhraseSet) | Gold dashed underline     |
