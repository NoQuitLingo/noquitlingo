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

Reading WordWise meanings belong directly below their highlighted word or phrase,
not in sentence footers. Keep original token wrapping and lookup hosts; use
measured annotation lanes, visible-only demand and per-sentence subscriptions.
See [Reading WordWise](reading-wordwise.md) for gestures, ownership, provider
bounds, layout edge cases and real-device verification.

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
