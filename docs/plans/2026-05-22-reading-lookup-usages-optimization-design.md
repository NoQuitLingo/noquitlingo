# Reading Lookup Usages Optimization Design

## Goal

Make Reading word lookup responsive on mobile and web by removing heavy `usages` work from the initial dictionary popup path and bounding `usages` to the current EPUB book.

## Problem

Opening the dictionary popup currently triggers AI explanation, dictionary lookup, lookup logging, history, and `Other Usages` together. HAR and direct endpoint checks showed `/api/vocabulary/usages` can take 30-60 seconds on a cold path. While it runs, unrelated requests such as lookup log, dictionary proxy calls, analytics, and content activity can queue behind server-side work.

The expensive part is not the final response size. The backend `usages` pipeline can scan recent EPUB sources and dynamically load/parse content during the request. Lookup logging also bumps broad vocabulary cache versions, so a normal lookup can invalidate `usages` caches and cause repeated cold recomputation.

## Scope

This first phase is a latency and complexity reduction. It does not add a new global sentence inverted index.

`Other Usages` should be scoped to the current book: for EPUB content, this means the same EPUB/source item across all chapters, not all books and not only the current chapter.

## Backend Design

Extend `/api/vocabulary/usages` with optional source scope parameters:

- `source_type=epub`
- `source_id=<current chapter source id>`
- `scope=current_book`

When the scope is `current_book`, parse the EPUB source id to derive the book/source item identity, then restrict usage candidates to rows from that book. The first-phase candidate sources are existing database-backed rows:

- `VocabLearningLog`
- `SentenceLearningRecord`
- `ReviewItem`

Remove the request-time scan of recent EPUB sources from this endpoint. If current-book dynamic full-text discovery is needed later, it should come from a prebuilt content sentence index instead of parsing EPUB content in the request.

## Lookup Log Design

Keep `POST /api/vocabulary/log` synchronous so lookup history and source-scoped highlights stay immediately consistent. Change cache invalidation so ordinary lookup logs do not bump the broad `vocab` cache version used by `usages`.

History and source-highlight freshness should be handled separately from expensive usage exploration caching. If a new lookup should appear in history immediately, the frontend can update local state or refetch history directly; it should not force all `usages` caches cold.

## Frontend Design

Apply the same behavior on mobile and web:

- Opening the dictionary popup does not automatically request `Other Usages`.
- The first switch to the `USAGES` tab requests `/api/vocabulary/usages`.
- The request includes the current reading source metadata so the backend can use `scope=current_book`.
- Switching words, changing source, or closing the popup clears stale usages state.
- Lookup history can remain eager because it is a lightweight, explicit-log query.

## Complexity Target

Before this change, a cold `usages` request could behave like:

```text
O(recent_sources * (parse_epub + split_sentences + scan_text))
```

After this phase, `usages` should be bounded to current-book database rows:

```text
O(indexed_database_rows + bounded_result_processing)
```

Lookup logging remains near:

```text
O(log user_word_logs + recent_duplicate_rows)
```

but no longer causes broad `usages` cache invalidation.

## Follow-Up

If current-book usages still need examples from sentences the user has not clicked or reviewed, add a persistent content sentence index. That would move query complexity toward `O(log index + limit)` with storage proportional to indexed sentences and tokens.

## Testing

Backend tests should verify that current-book scoped usages exclude other books, include relevant rows from all chapters in the same book, and no longer call dynamic EPUB content parsing. Frontend tests should verify that `usages` is lazy-loaded on tab selection on both web and mobile and that source scope parameters are sent.
