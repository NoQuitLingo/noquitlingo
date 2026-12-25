# Content Renderer System

Use this playbook when changing shared rendering for EPUB, Podcast, Audiobook,
Sentence Study, or native Reading.

## Architecture And Ownership

```text
ContentRendererRegistry
├─ TextContentRenderer      EPUB, RSS, and plain text
├─ AudioContentRenderer     Podcast and audiobook
└─ SentenceBlock            Shared sentence/token presentation
   ├─ vocabulary highlights
   ├─ studied word/phrase highlights
   └─ detected collocations
```

| Boundary                  | Owner                                                                |
| ------------------------- | -------------------------------------------------------------------- |
| Renderer selection        | `apps/web/src/components/content/registry.ts`                        |
| Renderer types            | `apps/web/src/components/content/types.ts`                           |
| Text renderer             | `apps/web/src/components/content/renderers/TextContentRenderer.tsx`  |
| Audio renderer            | `apps/web/src/components/content/renderers/AudioContentRenderer.tsx` |
| Shared sentence rendering | `apps/web/src/components/content/shared/SentenceBlock.tsx`           |
| Native Reading            | `apps/mobile/src/features/reading/native/`                           |

`MemoizedSentence.jsx` is a compatibility re-export of `SentenceBlock`. New
content rendering uses `SentenceBlock`; do not create another sentence renderer.

Renderer behavior is passed through the renderer interface. Parent-only logic is
not invoked after `ContentRendererRegistry` selects a renderer.

## Rendering Contract

The important renderer inputs are:

| Input                                 | Meaning                                               |
| ------------------------------------- | ----------------------------------------------------- |
| `bundle`                              | Canonical content blocks and metadata.                |
| `highlightSet`                        | CET/COCA vocabulary highlights.                       |
| `studyWordSet`                        | Single words from learner lookup/study history.       |
| `studyPhraseSet`                      | Multi-word phrases from learner lookup/study history. |
| `knownWords`                          | Items excluded from unfamiliar highlighting.          |
| `getCollocations(sentence)`           | Per-sentence detected collocations.                   |
| click callbacks                       | Word, sentence, and image interactions.               |
| `tracker`, `visibleCount`, `metadata` | Progress and presentation context.                    |

Keep vocabulary and study channels independent. The Reading wordlist toggle may
control `highlightSet`, but it must not hide `studyWordSet` or
`studyPhraseSet`. Never reintroduce a combined `studyHighlightSet`.

Collocation display filtering follows the global `collocationDisplayLevel`
(`basic|core|full`) for Web, audio and native consumers. Shared filtering logic
lives in `packages/shared/src/utils/collocationHighlight.ts`; do not duplicate
platform-specific level policies.

Collocations are sentence-specific. Pass `getCollocations` through every
renderer layer; do not pass one static array to all sentences. Audio content must
forward it through `AudioPlayerUI` and `AudioSegmentBlock` before
`SentenceBlock`.

| Type            | Data source                         | Presentation                |
| --------------- | ----------------------------------- | --------------------------- |
| Vocabulary word | `highlightSet`                      | Green underline             |
| Studied word    | `studyWordSet`                      | Amber underline             |
| Studied phrase  | `studyPhraseSet` plus phrase match  | Amber background and border |
| Detected phrase | `collocations`, not already studied | Gold dashed underline       |

## Source-Aware Reading Typography

Web structured prose renders learning-sentence interactions inline; only the
paragraph owner supplies paragraph spacing. Bounded virtual chunks retain their
existing sentence anchors and add no paragraph gap before a continuation chunk
(the bounded virtual seam can still begin a new line). WordWise sentences with
presented hints retain a block-local annotation coordinate space and restore
inline flow when hints disappear; do not position annotations against fragmented
inline boxes. Standalone sentence/audio cards keep their block presentation.

Native ordinary prose uses one wrapping token row for a bounded, unambiguous
source paragraph (up to eight sentences and 512 UTF-16 code units). Preserve the
source spaces, existing styled/tappable token hosts and sentence indices. Record
each sentence's vertical extent from its first and last laid-out units in the
cell, not from assumed line counts or divided paragraph height. The mobile
paragraph node keeps the same ownership when the presentation changes.
WordWise hints for flowing prose are measured against the shared paragraph row,
including when one line contains words from multiple sentences. A fixed
single-line gutter gives hints space without moving the text when they appear,
resolve or disappear. Keep standalone WordWise layout for non-flowing
sentences. Review, lists, explicit breaks, unusual source gaps, oversized
paragraphs and temporary off-viewport lightweight rows retain the existing
stacked presentation. Retain bounded scrolling and collocation work; do not
replace interactive tokens with plain text or reintroduce native WebView
Reading.

EPUB blocks may carry `first_line_indent_em` (finite, 0–4) and `text_align`
(`start|end|left|right|center|justify`). Missing/null values retain Reader defaults;
explicit zero is meaningful. The parser consumes simple nonnegative `em` indents
and zero, using the existing bounded source CSS cascade. Unsupported winning
layout declarations must not expose an older supported value. Fonts, line height,
publisher margins and arbitrary layout CSS remain Reader-owned.

Carry these optional values through canonical storage, public projections and
Reading caches without changing prose, sentence/inline spans or stable anchors.
Apply indentation only at the original paragraph's first virtual chunk, not at
every sentence/chunk. Native first-line spacing must use layout, never inserted
text; token-flow alignment must not simulate full justification with word gaps.
Use restrained responsive quote presentation from `semantic_role=blockquote`,
not nested source margins. Keep original source-layout comparison evidence
available and explicitly label any normalized reading presentation.

## Collocation Detection

`packages/shared/src/hooks/useCollocationLoader.ts` owns client loading and a
sentence-keyed memory cache. It calls
`POST /api/sentence-study/detect-collocations-batch`; generation, validation, and
span resolution live in `app/services/learning/sentence_study_service.py`.
Backend lookup proceeds through bounded memory cache, database cache, and then
shared LLM generation.

Foreground detection owns provider capacity. When a prefetch debounce expires
during foreground work, retain only the newest requested window and re-debounce
after foreground settlement. Scope replacement, disable/re-enable, and unmount
discard deferred demand.

### Output And Partial Success

The model output is line-oriented text: `text,key_word,difficulty`; a single `-`
means no matches. The parser splits from the right so commas inside copied text
do not shift the last two fields. Malformed, single-token, or wholly unmatched
output receives one strict reason-specific retry. Transitional JSON output and
legacy indexed cache payloads remain readable.

The model does not choose word indices. The backend:

- requires `text` to be an exact contiguous phrase in the sentence;
- repairs unusable headwords;
- derives `start_word_idx` and `end_word_idx`;
- deduplicates rows and expands repeated phrases to every occurrence.

With `allow_partial_results=true`, the batch route returns successful sentences
under `results` and generation failures under `failures`. Clients cache only
explicit `results` entries; failures and missing keys remain uncached and receive
a short retry cooldown. Without the flag, a generation failure preserves the
legacy whole-batch 503 behavior. Compatibility splitting of a 503 must have a
bounded request budget. A 429 remains a whole-batch overload signal and follows
`Retry-After`.

When prompt or cache schema semantics change, clear historical results and
restart the backend:

```bash
uv run python scripts/clear_collocation_cache.py --yes
```

For Self-host, run the script through `sudo noquitlingo compose exec -T app ...`,
restart App, and verify `sudo noquitlingo status`.

### Reading Highlight Continuity

Reading study highlights combine:

1. a global baseline from `bundle.study_highlights`, aggregated from Sentence
   Study word and phrase clicks;
2. a source-scoped overlay from `/api/vocabulary/logs?source_id=...` for current
   article history and sidebar actions.

Web and Mobile use `scope=current_book` for strict EPUB artifact IDs. They retain
the exact current unit and legacy rows whose context sentence resolves uniquely
within it; same-model sibling units and other artifacts remain excluded.
Sentence Study highlights therefore remain visible in Reading even when lookup
logs are not source-scoped.

If changing CET/COCA range appears ineffective, verify in order that
`GET /api/books/` returns seeded wordbooks, the content-bundle highlight count
changes with `book_code`, and the selected chapter contains enough prose. A
cover or advertisement chapter may legitimately have few matches.

## Reading WordWise

WordWise shows short, simple-English meanings directly beneath highlighted
targets in normal text Reading. It is not enabled for Article Review or
page/image readers.

### Product Behavior

- A marker tap saves a highlight and reveals a hint without opening lookup.
  Quick-marking a mastered target commits Keep Learning before restoring its
  highlight and hint. If the write fails, the term stays mastered. On Mobile,
  a marker tap also plays the selected term when Auto-Pronunciation is enabled.
  A normal click outside Marker Mode opens lookup.
- Web/Desktop Ctrl/Command-click quick-marks while Marker Mode is off. Two short
  Ctrl/Command key taps toggle automatic hints; ignore editing, dialogs,
  held/repeated keys, unrelated shortcuts, pointer gestures, and window blur.
- The Reading toolbar and Learning settings share persisted
  `readingWordWiseEnabled`, default false.
- Automatic mode targets visible rendered vocabulary/study highlights.
  `readingWordWiseIncludeUnhighlightedCollocations`, also default false, may add
  visible detected collocations. Both respect mastery and collocation-display
  rules and never mutate learning state.
- Register highlighted targets separately from unhighlighted collocations. When
  eligibility changes, hide cached ineligible hints immediately without
  replacing token hosts.
- Turning automatic mode off hides hints and resets expansion; a later explicit
  tap may reveal one. `markerModePrefetchExplanation` remains independent.
- A Web virtual-reader range belongs to its article. Do not erase the range in a
  parent passive effect after the virtual list published during layout. Retire
  ranges by owner/article instead.

### Quick Highlight And Global Mark Known

- Web captures lexical gestures at the ordinary Reading boundary. Native text
  Reading and Reading Review use `ReadingLexicalGestureContext`. Review scopes
  pending taps to the current task and cycle, without enabling Quick Highlight
  or ordinary long-press lookup. Players, PDF, and comics do not opt in.
- A highlighted single activation waits 400 ms for a second activation. A double
  activation marks the whole lexical target known through the existing mastery
  API, without opening lookup or writing another lookup log. Unhighlighted
  singles remain immediate; their second activation is suppressed using the
  first activation's eligibility snapshot, even after an optimistic repaint.
- Detected-only collocations are not saved highlights. Wordbook/study words and
  phrases are eligible; sentence markings and WordWise labels are not.
- Web Ctrl/Command gestures share the same arbitration. Native adapters must
  distinguish duplicate responder callbacks from a second physical tap, retain
  scroll cancellation, and use one occurrence anchor for all phrase tokens.
- Native long-press opens word/collocation lookup even in Quick Highlight mode,
  without disabling that mode or treating release as another tap. Keep physical
  drag/scroll cancellation. A single action uses one haptic; successful double-tap
  mastery uses two spaced, preference/owner-guarded confirmation pulses.
- Mastery updates the visible state only after persistence succeeds. Clear manually
  revealed WordWise hints in the captured chapter owner as well as token highlights.
  Failure retains the highlight and offers retry; lookup history is never deleted.

### Ownership

| Boundary                                             | Owner                                                                                             |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Authenticated route and schema                       | `app/api/routers/content_interfaces/reading.py`, `app/models/content/reading_wordwise_schemas.py` |
| Provider admission, prompt, validation, result cache | `app/services/learning/reading_wordwise_service.py`                                               |
| Typed client                                         | `packages/api/src/readingWordWise.ts`                                                             |
| Demand and subscriptions                             | `packages/shared/src/utils/readingWordWise.ts`, `packages/shared/src/hooks/useReadingWordWise.ts` |
| Annotation geometry                                  | `packages/shared/src/utils/wordWiseLayout.ts`                                                     |
| Web and Native layers                                | `ReadingWordWiseTips.tsx`, `NativeWordWiseTips.tsx`                                               |

### Layout Guardrails

- Preserve word, whitespace, and punctuation hosts; horizontal advances; token
  keys; and touch behavior. Never widen a word for its label or merge a native
  phrase into an unbreakable token group.
- Measure relative to the paragraph/token row, not screen coordinates. Give the
  annotation layer real vertical space. Wrapped phrases anchor to their final
  line fragment; repeated occurrences have distinct anchors.
- Measure rendered label width including padding before slot allocation. Hidden
  measurement probes are accessibility-inert and independent of clipping or
  expansion. Invalidate them when text or font metrics change. Native probe keys
  and width validity are per hint: adding/removing a target or receiving another
  gloss must not clear unchanged labels while awaiting native layout.
- Allocate nearest-center slots, clamp them to row edges, and ellipsize crowding.
  Web hover may widen horizontally without changing lane height. Focus/click or
  Mobile tap reveals the full label; Web Escape/blur collapses it.
- Reject stale asynchronous measurements after width, font scale, or span
  changes. Update annotation subtrees, not every token. Keep English content LTR
  inside RTL interfaces. Native list cell component identity must remain stable
  when layout/report callbacks change; remounting cells erases all sentence-local
  annotation measurements and expansion state together.
- Do not create loading lanes throughout overscan. Present them once visible and
  scrolling settles, then retain presented lanes during scrolling.

### Demand And Provider Safety

Own one controller per backend/account/source. Prepare targets at registration
and dispatch one active batch of at most eight current-visible targets, with
manual taps first. Pause during native scrolling/restoration; cancel on reader
inactivity or owner replacement. Never prefetch an entire chapter.

Owner replacement fences stale publication. Bound request deadlines, abort
timers, manual targets, and outcome caches. Authentication releases its short DB
session before provider work. WordWise uses the shared `llm_service`, bounded
per-process admission, no waiting queue, and a generation deadline; it never
acquires a DB session during provider work or writes learning state.

Bound target/context length and center context on the target. Cache by user,
provider/model, context, and prompt version. Validate response IDs and short
English glosses. Cache explicit `unavailable`, not malformed or missing error
results. Ordinary transient failures may offer safe inline retry. A structured
usage denial instead pauses automatic demand for this reader owner, removes
failed/unstarted annotations and their empty lanes, and retains ready meanings.
Report it once in a non-blocking notice using the platform's default placement.
On Web/Desktop a transient hint failure uses a brief notice and keeps the batch
retry as an icon in the Reading toolbar after the notice disappears. Explicit
reveals may request their own target again without restarting automatic demand.
Never expose raw errors or retry indefinitely.

### Verification

For cross-boundary changes run `pnpm test:ci`, the backend fast gate, and:

```bash
pnpm --filter @noquitlingo/web test:e2e e2e/critical-reading.spec.ts
```

Keep the pool-size-one API test proving provider generation holds no database
connection. On a real device verify marking versus lookup, reload persistence,
crowded/wrapped hints, font scaling, retry, scroll continuation, leaving Reading,
target/label bounds, and next-line clearance. Mock rectangles establish geometry
and demand bounds, not physical layout. Put run evidence in
`docs/local/reading-wordwise/`.

## Native Rendering Performance Contracts

`normalizeArticleNodes.ts` prepares sentence-relative inline styles once per
block through `buildNativeBlockSentenceInlineSpans`. Plain paragraphs skip offset
resolution. Ordered, non-overlapping ranges distribute styles only to intersected
sentences. Overlapping or out-of-order ranges preserve existing slice semantics.
Do not move whole-block resolution or whole-style scans back into each sentence.

`renderSentenceTokens.tsx` weakly caches known-word normalization and a
first-word study-phrase index by set identity. Treat vocabulary sets as immutable
snapshots: replace them after membership changes or account switches. Preserve
longest-first then insertion-order phrase precedence, Unicode/apostrophe handling,
ordinary word lookup, stable keys, and stable character ranges when decoration
changes.

`lookupNormalization.ts` separately prepares known words for late paragraph
collocation lookup. It lowercases and collapses whitespace while preserving
punctuation and apostrophe forms; do not replace it with the token builder's
broader alias normalization. New paragraphs reuse the prepared snapshot instead
of rescanning the full set.
