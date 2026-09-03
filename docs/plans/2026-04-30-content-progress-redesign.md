# Content Progress Redesign

Date: 2026-04-30

## Problem

EPUB reading progress currently mixes several incompatible concepts:

- current reading position
- highest sentence reached
- completed state
- reading session analytics
- media-style cursor fields such as `position_seconds`

This causes web and mobile readers to disagree about progress, restoration, and completion. The same underlying content can also be opened through Reading or Sentence Study, but these modes currently risk writing different progress concepts for the same unit.

## Goals

- Use one shared progress model for anchor-based content units.
- Make Reading and Sentence Study share the same content progress.
- Restore cross-platform readers to the same semantic unit, not the same pixel offset.
- Derive list progress and completion from the same anchor used for restoration.
- Separate current progress from activity/statistics.
- Canonicalize source identity before persistence so every client writes the same unit row.
- Remove product reliance on `ReadingSession`, `max_sentence_reached`, `validated_word_count`, and `reading_quality`.

## Non-Goals

- Do not cover Podcast or Audiobook playback progress.
- Do not provide pixel-perfect cross-device restoration.
- Do not preserve old progress/session semantics for compatibility.
- Do not solve complex offline cross-device conflict resolution.

## Core Concepts

### ContentProgress

`ContentProgress` is the current position for a content unit. It belongs to the content unit, not to a learning mode.

It is the only source for:

- list progress numerator
- next restoration position
- completed vs in-progress status
- Continue Learning ordering for anchor-based content

Reading and Sentence Study both read and write `ContentProgress`.

### ContentAnchor

`ContentAnchor` is the semantic location within a unit.

```ts
type ContentAnchor =
  { kind: "sentence"; index: number } | { kind: "page"; index: number };
```

Rules:

- Text units use `sentence` anchors.
- Image-page and fixed-layout units use `page` anchors.
- `page` anchors are dense provider-normalized page ordinals from `0` to `total - 1`, not arbitrary EPUB page labels.
- API and database indexes are 0-based.
- UI display is 1-based.
- No progress row means not started, shown as `0 / total`.
- `anchor.index = 0` means started at the first unit, shown as `1 / total`.
- Completion is non-sticky: `anchor.index >= total - 1` means completed; moving back and saving an earlier anchor returns the unit to in-progress.

### ContentActivityDaily

`ContentActivityDaily` records best-effort learning activity by day, source, and mode. It does not affect restoration, list progress, or completion.

Modes:

- `reading`
- `sentence_study`

## Scope

`ContentProgress` applies only to anchor-based content:

- EPUB
- future RSS/text article units after they have a provider metadata resolver
- future text/page content units

The first implementation scope is EPUB only because the current unified catalog/bundle endpoints are EPUB-only. RSS/plain-text support must add its own source resolver, total calculation, and access checks before it can use this API.

It does not apply to media playback:

- Podcast normal playback keeps its playback progress model.
- Audiobook playback keeps its playback progress model.
- Future transcript learning progress should be designed separately if needed.

## Data Model

### content_progress

```sql
content_progress (
  id,
  user_id,
  source_type,
  source_id,
  anchor_kind,
  anchor_index,
  created_at,
  updated_at,
  unique(user_id, source_type, source_id)
)
```

Required database constraints/indexes:

- unique `(user_id, source_type, source_id)`
- index `(user_id, updated_at)` for Continue Learning
- check `anchor_kind in ('sentence', 'page')`
- check `anchor_index >= 0`

Persisted fields:

- source identity
- anchor kind
- anchor index
- timestamps

Not persisted:

- total
- status
- mode
- completed flag
- media position
- highest reached index

Validation on save:

- source/unit must exist
- `anchor_kind` must match the unit `progress_unit`
- `anchor_index` must satisfy `0 <= index < total`
- invalid anchors are rejected, not clamped
- EPUB `source_id` is canonicalized before persistence and response to `epub:{stable_book_id}:{unit_index}`
- fixed-layout provider metadata must normalize `progress_unit` to `page` for this redesign

Validation data comes from provider unit metadata/cache. The backend must not trust client-provided totals.

Every successful `PUT` updates `updated_at`, commits the progress write, and bumps the user's `content` cache version.

### content_activity_daily

```sql
content_activity_daily (
  id,
  user_id,
  source_type,
  source_id,
  mode,
  local_date,
  active_seconds,
  created_at,
  updated_at,
  unique(user_id, source_type, source_id, mode, local_date)
)
```

Required database constraints/indexes:

- unique `(user_id, source_type, source_id, mode, local_date)`
- index `(user_id, local_date)` for stats queries
- check `mode in ('reading', 'sentence_study')`
- check `active_seconds >= 0`

Rules:

- `active_seconds_delta <= 0` is rejected.
- Single deltas have an upper bound, for example 300 seconds.
- Rows are accumulated by `user_id + source_type + source_id + mode + local_date`.
- `local_date` is supplied by the client as `YYYY-MM-DD` because activity is best-effort analytics.
- `local_date` is authoritative for `ContentActivityDaily`. Stats queries should filter and bucket content activity by this stored local date instead of re-bucketing it from a timestamp.
- Activity cache invalidation must be throttled or versioned separately so frequent deltas do not invalidate expensive stats caches every few seconds.

## API Contract

### Progress

```http
GET /api/content/progress?source_type=epub&source_id=...
PUT /api/content/progress
```

PUT body:

```json
{
  "source_type": "epub",
  "source_id": "epub:book:0",
  "anchor": { "kind": "sentence", "index": 42 }
}
```

GET response with progress:

```json
{
  "source_type": "epub",
  "source_id": "epub:book:0",
  "anchor": { "kind": "sentence", "index": 42 },
  "updated_at": "2026-04-30T..."
}
```

GET response without progress:

```json
{
  "source_type": "epub",
  "source_id": "epub:book:0",
  "anchor": null,
  "updated_at": null
}
```

`PUT /api/content/progress` is an upsert. The client does not send an observed timestamp. Cross-device conflicts use Last Server Write Wins.

The response returns the canonical `source_id`. For EPUB this must be the stable-book-id source id, even if the request used a filename alias.

If the saved anchor derives `completed`, the progress service is the completion authority for Reading content-review enrollment. It must perform the existing reading-chapter review enqueue side effect idempotently, or the product contract must explicitly remove that auto-enrollment before implementation.

### Activity

```http
POST /api/content/activity
```

Body:

```json
{
  "source_type": "epub",
  "source_id": "epub:book:0",
  "mode": "reading",
  "local_date": "2026-04-30",
  "active_seconds_delta": 15
}
```

Activity reporting is best-effort and must not block progress saves or navigation.

## Frontend And Mobile Behavior

### Reading Mode

Reading saves the first valid content unit near the viewport top.

Top-anchor algorithm:

- compute the scroll container viewport top in content coordinates
- inspect measured sentence/page elements, not virtualized rendered ranges
- choose the first valid anchor whose top is at or after the top threshold
- if no valid anchor is after the threshold, choose the last valid anchor before it
- ignore headings, blank blocks, and unnumbered blocks for sentence anchors
- use dense page ordinals for page anchors
- use the same algorithm on web and native; platform implementation details may differ

Text rules:

- save the top sentence anchor
- if the top area is a title, blank area, or unnumbered block, choose the next body-text sentence
- near the end, if no later sentence exists, choose the last body-text sentence

Page rules:

- save the top page anchor

Save timing:

- debounce saves after user scroll
- force flush on exit, page hide, and app background
- do not save during programmatic restoration
- ignore visibility/range/layout events until restoration has completed
- restoration uses an explicit state machine: `idle -> restoring -> restored`
- imperative jump/scroll APIs must never write progress directly
- suppression ends only after the programmatic scroll has settled and at least one post-layout frame has completed

### Sentence Study

Sentence Study saves the current sentence being studied.

Rules:

- save the current sentence when the current item changes, with debounce
- force flush on exit, page hide, and app background
- do not save the highest sentence reached
- if the user returns to an earlier sentence and exits, shared progress moves back to that sentence
- on startup, Sentence Study restores from `GET /api/content/progress` when the anchor kind is `sentence`
- `sentence-study` learning-record APIs do not write `ContentProgress`; the client-side current-position tracker is the authority
- per-sentence dwell time may remain on `SentenceLearningRecord` as learning-record metadata, but performance/study-time totals must not double-count it with `ContentActivityDaily`

Sentence answer history, clarity, lookups, and review signals remain separate learning records. They do not determine `ContentProgress`.

### Restoration

On opening a unit, the client reads:

- server `ContentProgress`
- local pending progress for the same unit

If local pending progress exists, the current device may restore from it first and immediately retry syncing it. If there is no pending progress, the device uses server progress. If no progress exists, the unit starts from the beginning.

Restoration targets the same sentence/page start area, not a pixel offset.

## Pending Progress

Progress saves are strong user state. A failed save must not be silently lost.

Rules:

- network or 5xx failures store local pending progress
- 4xx validation errors do not enter pending retry, because they indicate a contract bug
- pending progress is retried on later opportunities, such as app start, content open, network recovery, or exit flush
- successful retry removes the pending item
- complex offline cross-device conflict handling is intentionally out of scope

Pending storage contract:

- key scope includes active account id, backend origin, source type, and canonical source id
- payload contains `source_type`, `source_id`, `anchor`, `saved_at`, and `attempt_count`
- local pending progress is used for same-device restoration before the retry succeeds
- a successful retry removes only the matching pending item

## Derived State

Lists and bundles derive state from `ContentProgress` plus provider metadata.

```ts
const current = anchor == null ? 0 : anchor.index + 1;
const status =
  anchor == null
    ? "not_started"
    : anchor.index >= total - 1
      ? "completed"
      : "in_progress";
```

Backend status names should be:

- `not_started`
- `in_progress`
- `completed`

The old `new` and `read` statuses are removed from backend product payloads. UI components may map `not_started` to display copy, but backend status values are only `not_started`, `in_progress`, and `completed`.

Content bundle metadata should expose:

- `resume_anchor`
- `resume_progress_current`
- `resume_progress_total`

Bundle metadata should not expose `resume_sentence_index`, `resume_progress_count`, or `resume_locator` as product concepts after the coordinated web/mobile switch.

Continue Learning should sort anchor-based content by `content_progress.updated_at` and compute progress percent from the anchor and provider total.

Chapter cards should not show `N reads`. They should emphasize unified progress, status, and optionally last progress time. List progress must come from `ContentProgress` only; it must not be computed as the max of study history and reading history.

## Statistics

Stats use `content_activity_daily` for active time:

- reading active seconds
- sentence study active seconds
- active days
- active sources/units
- completed units from derived progress state

For this redesign, `ContentActivityDaily` is the authority for study-time totals for both `reading` and `sentence_study`. Existing `SentenceLearningRecord.dwell_time_ms` may remain as per-record metadata, but performance totals must not add it on top of `ContentActivityDaily(mode='sentence_study')`.

The product no longer computes or displays:

- validated reading words
- reading quality
- session count as a reading concept

If effective reading words are needed later, they should be redesigned from the new model instead of reusing `ReadingSession` quality logic.

`UserActionEvent` analytics remains a separate factual event timeline. It is not the authority for study-time totals.

## Source Titles And Vocabulary Context

Reading source titles must not depend on `ReadingSession.article_title`. Vocabulary context and usage APIs should resolve EPUB titles through a shared source-title resolver backed by provider/catalog metadata and `source_id` parsing.

## Old Model Retirement

The following should stop driving EPUB/RSS progress:

- `ReadingSession`
- `max_sentence_reached`
- `content_progress_cursors.position_seconds`
- `content_progress_cursors.is_finished`

Implementation may leave old tables in place temporarily, but new product behavior must stop reading or writing them for anchor-based content progress.

Old `/api/reading/start`, `/api/reading/heartbeat`, and `/api/reading/end` routes are retired for EPUB/RSS progress. If retained temporarily, they must not write EPUB/RSS `ContentProgressCursor` rows or drive product progress state.

## Acceptance Criteria

- Reading and Sentence Study share one progress anchor for the same content unit.
- Opening a unit restores to the saved sentence/page, not a historical maximum.
- List numerator and restoration position always come from the same anchor.
- Completed state changes back to in-progress if the user saves an earlier anchor.
- Programmatic restoration does not overwrite progress.
- EPUB/RSS progress no longer uses media-style `position_seconds`.
- EPUB progress rows use canonical stable source IDs.
- Image-page/fixed-layout units expose stable dense page anchors.
- Reading activity failure cannot prevent progress save or navigation.
- Chapter cards no longer show `N reads`.
- Stats no longer depend on `ReadingSession.reading_quality` or `validated_word_count`.
- Vocabulary context/source-title display no longer depends on `ReadingSession.article_title`.
