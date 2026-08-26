# Podcast Auto Refresh Memory Optimization Design

**Date:** 2026-07-24

**Status:** Proposed

**Scope:** Backend subscribed Podcast RSS auto-refresh, refresh scheduling, PostgreSQL reconciliation, process isolation, and production observability

**Incident date:** 2026-07-24

## 1. Summary

The subscribed Podcast auto-refresh path currently performs a burst refresh of all due feeds inside the single FastAPI/Uvicorn process. A production cycle refreshed 50 of 51 due feeds and created 11 episodes, while the App process showed approximately 275–332 MiB of sustained memory growth and a transient high-water-mark increase of approximately 646 MiB. The resulting anonymous-memory pressure caused App pages to be swapped out. A later uncached word-explanation request faulted roughly 100 MiB of pages back into memory and stalled the only API event loop for 13.13 seconds.

The primary problem is not the persistent size of RSS data. The current implementation materializes several expanded representations in the App heap:

- the complete HTTP response body and decoded text;
- the `feedparser` object graph;
- a normalized list of all entries returned by the feed;
- all historical `PodcastEpisode` ORM rows for each feed;
- large columns that refresh does not need, including descriptions and transcript payloads;
- SQLAlchemy and asyncpg result state across a long refresh cycle.

Filesystem page cache does not contain these Python objects. They are anonymous process memory and can only be reused by the allocator, returned to the operating system, or moved to swap.

This design makes refresh memory bounded by one response and one database batch, avoids parsing unchanged feeds, spreads work across the freshness interval, and ultimately moves automatic refresh out of the API process.

## 2. Related Documents And Decision History

This document extends, rather than removes, the product contract established by:

- [Podcast Auto Refresh Design](./2026-05-22-podcast-auto-refresh-design.md)
- [Podcast Auto Refresh Implementation Plan](./2026-05-22-podcast-auto-refresh.md)
- [Podcast System Runtime](../playbooks/podcast-system-runtime.md)
- [Runtime Cache And Memory Diagnostics](../playbooks/runtime-cache-diagnostics.md)
- [Single-host Deployment](../playbooks/self-host-release.md)

The following existing behavior remains authoritative:

- only globally shared `PodcastFeed` rows with at least one subscription are refreshed;
- a feed is refreshed once regardless of how many users subscribe to it;
- one feed failure must not stop other feeds or later cycles;
- manual feed refresh and feed-detail silent refresh remain available;
- the default freshness interval remains 12 hours unless a later product decision changes it.

This document supersedes the original implementation choice that the entire periodic loop should live as a FastAPI lifespan task using one session and one burst cycle.

## 3. Incident Evidence

### 3.1 User-visible request impact

At approximately `2026-07-24T02:27:45Z`, a Desktop renderer connected to production requested a dictionary lookup and an uncached AI explanation for `rehearse`.

| Request                                       | Browser duration |           Actual App work after recovery | Interpretation                                                                        |
| --------------------------------------------- | ---------------: | ---------------------------------------: | ------------------------------------------------------------------------------------- |
| `GET /api/dictionary/sources/lookup/rehearse` |      14,053.8 ms |                                 113.4 ms | The request waited for the blocked App/CORS preflight; dictionary execution was fast. |
| `POST /api/sentence-study/explain-word`       |      16,252.4 ms | Approximately 2–3 seconds after recovery | The cache-miss path touched swapped pages and exposed the process stall.              |
| `POST /api/vocabulary/log`                    |      14,049.7 ms |                    Normally milliseconds | It entered the App immediately before the stall and could not resume.                 |
| `PUT /api/study-basket/podcast/22318`         |      13,901.5 ms |                                 106.8 ms | Collateral delay.                                                                     |
| Podcast session heartbeats                    | Up to 9,603.8 ms |                                78–120 ms | Collateral delay.                                                                     |

The App emitted:

```text
Event loop lag: lag_ms=13130.6
rss_mb=429.7
swap_mb=122.4
minor_fault_delta=18956
major_fault_delta=20529
```

The preceding runtime census reported:

```text
rss_mb=324.1
swap_mb=224.3
```

The approximately 102 MiB swap decrease and 106 MiB RSS increase during the stall show that cold App pages were read back into physical memory. The 20,529 major faults are consistent with tens of MiB of disk-backed page-ins.

### 3.2 Auto-refresh memory correlation

The relevant subscribed-feed cycle processed 51 feeds:

```text
Podcast subscribed feed auto-refresh complete:
checked=51 refreshed=50 failed=1 new_episodes=11
```

Runtime census values around that cycle were:

| Measurement | Before cycle | During cycle | Shortly after cycle |                               Observed increase |
| ----------- | -----------: | -----------: | ------------------: | ----------------------------------------------: |
| RSS         |    257.9 MiB |    460.2 MiB |           589.4 MiB |                                      +331.5 MiB |
| VmData      |    589.2 MiB |    697.2 MiB |           863.9 MiB |                                      +274.7 MiB |
| VmHWM       |    354.3 MiB |    691.2 MiB |          1000.3 MiB |                                 +646.0 MiB peak |
| Swap        |    132.7 MiB |     62.5 MiB |            93.9 MiB | Pages were actively moved between swap and RAM. |

The elevated RSS/VmData remained visible for more than 40 minutes. Concurrent user activity means the full increase cannot be attributed exclusively to the refresh cycle, but the timing and allocation path make the cycle the dominant correlated workload. The target implementation must add per-feed memory measurements so future attribution is exact.

### 3.3 Production data shape

At investigation time, the 51 subscribed feeds contained:

| Data                               |          Production snapshot |
| ---------------------------------- | ---------------------------: |
| Episode rows                       |                       26,733 |
| Stored descriptions                |       59.19 MiB compact text |
| Stored transcript text             |        1.61 MiB compact text |
| Stored transcript segments         |        1.33 MiB compact JSON |
| Largest feeds by episode count     | 2,770; 2,725; 2,366 episodes |
| Duplicate `(feed_id, guid)` groups |                          133 |
| Extra duplicate rows               |                          133 |

Compact database bytes understate App memory. Python strings, lists, dictionaries, SQLAlchemy instances, ORM state, and driver buffers add substantial per-object overhead.

## 4. Current Implementation

Primary locations:

- `app/services/content/podcast/podcast_feed_service.py`
- `app/services/content/podcast/podcast_service.py`
- `app/app_factory.py`
- `app/core/db.py`
- `app/models/content/podcast_orm.py`
- `tests/test_podcast_feed_service_unit.py`

Current automatic flow:

```text
FastAPI lifespan
  -> start_subscribed_feed_auto_refresher
  -> one AsyncSession for the complete cycle
  -> query every due subscribed feed ID
  -> for each feed, sequentially:
       -> fetch complete RSS body with httpx
       -> convert response to response.text
       -> feedparser.parse in a thread
       -> create normalized episode dictionaries
       -> SELECT full PodcastEpisode ORM rows for the feed
       -> build {guid: PodcastEpisode}
       -> mutate existing rows / insert new rows
       -> commit
  -> sleep 12 hours
```

### 4.1 Full-body and duplicate representation

`parse_feed` buffers the complete response and uses `response.text`. During parsing, the process can hold raw response bytes, decoded Unicode text, the `feedparser` object graph, and normalized entry dictionaries.

`run_in_threadpool` protects the event loop from the parser's CPU work, but the thread shares the same process heap. It does not provide a memory isolation or reclamation boundary.

### 4.2 Full historical ORM materialization

The refresh path currently executes the equivalent of:

```python
select(PodcastEpisode).where(PodcastEpisode.feed_id == feed.id)
```

This loads all mapped columns for all historical episodes in that feed, including:

- `description`;
- `chapters`;
- `transcript_text`;
- `transcript_segments`;
- other fields not required to reconcile RSS metadata.

It then calls `.scalars().all()` and builds another GUID dictionary. The work scales with historical feed size rather than the current RSS change set.

### 4.3 Long cycle lifetime

`AsyncSessionLocal` uses `expire_on_commit=False`, and the periodic loop holds one session across the complete feed list. Even where individual ORM objects become unreachable, CPython and the native allocator may retain arenas for process reuse rather than returning pages to the operating system. The result is a high process working-set and swap risk after the cycle ends.

### 4.4 Burst scheduling in the API process

All feeds become due in a narrow window because one cycle refreshes them together and the next cycle sleeps for 12 hours after completion. The same single Uvicorn worker owns API traffic and the refresh scheduler, so memory pressure or accidental synchronous work affects every endpoint.

## 5. Root-cause Chain

```text
All due feeds refresh in one burst
  -> complete RSS documents are buffered and expanded in Python
  -> all historical full Episode ORM rows are materialized per feed
  -> allocator/process high-water mark approaches 1 GiB
  -> background file/index activity and normal host pressure reclaim App pages
  -> anonymous App pages move to swap
  -> a later request touches a cold App working set
  -> tens of MiB are faulted back from swap
  -> the only Uvicorn event loop stalls
  -> dictionary, learning mutations, analytics, and Podcast heartbeats wait together
```

## 6. Goals

1. Refresh memory must be bounded by one configured RSS document and one fixed database batch, not by total historical episodes or total subscribed feeds.
2. Existing Episode descriptions, transcripts, and unrelated columns must never be loaded by metadata refresh.
3. Unchanged feeds should avoid feed parsing and Episode reconciliation.
4. Each feed must have an isolated transaction and session lifetime.
5. Automatic refresh must not execute in the API process in the final architecture.
6. Feed work must be spread across the 12-hour freshness window rather than executed as one burst.
7. A failed, malformed, oversized, or slow feed must not affect other feeds or API availability.
8. Existing manual refresh, silent refresh, subscription deduplication, metadata update, and new-episode behavior must remain correct.
9. Memory, event-loop lag, page faults, body size, and stage latency must be measurable per feed and per cycle.
10. Every phase must be independently deployable and reversible.

## 7. Non-goals

- Increasing host RAM or adding Uvicorn workers as the primary fix.
- Moving Podcast audio media into this RSS metadata flow.
- Removing stored Episode descriptions or transcripts from the product.
- Replacing `feedparser` in the first phase.
- Introducing Redis solely for this scheduler.
- Running multiple feed parses concurrently.
- Treating `gc.collect()`, `del`, `malloc_trim`, or temporary files as the main memory contract.
- Changing the user-visible 12-hour freshness target in this phase.

## 8. Design Principles And Invariants

### 8.1 Bounded work

Each refresh has explicit limits:

- maximum response bytes;
- maximum feeds per scheduler tick;
- fixed database query/write batch size;
- concurrency of one per worker;
- maximum elapsed time per feed;
- cancellation and failure isolation.

### 8.2 Reconcile the incoming change set

Database reads are restricted to GUIDs present in the current RSS document. Historical episodes absent from the current document do not need to be loaded to refresh current metadata.

### 8.3 Do not cross large-column seams

The refresh implementation may read only the Episode columns required to decide and apply an RSS metadata update. Transcript and description payloads remain behind their existing content/player interfaces.

### 8.4 One feed, one ownership guard and one reconcile transaction

Fetch ownership and database mutation have different lifetimes. A feed-level ownership guard prevents concurrent manual and scheduled refresh, but the implementation must not hold a row transaction open during network fetch or parsing. After the document is ready, a short reconcile transaction locks and rechecks the feed row, applies changes, and commits. No session or transaction crosses feed boundaries, and no `AsyncSession` is shared across concurrent tasks.

### 8.5 Process exit is the final reclamation boundary

Threads and logical object cleanup cannot guarantee that allocator arenas return to the operating system. Automatic parsing therefore moves behind a recyclable process boundary in the final phase.

### 8.6 Preserve shared-feed ownership

`PodcastFeed` remains globally shared. Multiple user subscriptions do not create duplicate fetch or reconciliation work.

## 9. Target Architecture

```text
                         manual/silent refresh
API process --------------------------------------------+
                                                        |
                                                        v
                                              PodcastFeedRefreshRunner
                                                        ^
                                                        |
Scheduled refresh worker -> due-feed scheduler ---------+
                              |
                              +-> bounded document fetch
                              +-> conditional validation
                              +-> recyclable parse process
                              +-> bounded PostgreSQL reconcile
                              +-> per-feed result/metrics
```

### 9.1 Deep module and interface

Introduce a deep `PodcastFeedRefreshRunner` module. Callers and tests use a small interface while scheduling, HTTP validation, parsing, locking, transactions, batching, and metrics remain implementation details.

Illustrative interface:

```python
@dataclass(frozen=True)
class RefreshBudget:
    max_feeds: int
    max_body_bytes: int
    max_elapsed_seconds: float

@dataclass(frozen=True)
class FeedRefreshResult:
    feed_id: int
    status: Literal["refreshed", "not_modified", "skipped", "failed"]
    new_episodes: int
    response_bytes: int
    entries: int

class PodcastFeedRefreshRunner:
    async def refresh_one(self, feed_id: int, *, reason: str) -> FeedRefreshResult:
        ...

    async def run_due(self, budget: RefreshBudget) -> RefreshRunStats:
        ...
```

The interface contract includes:

- concurrency is bounded and defaults to one;
- one result is returned per selected feed;
- failure is represented in the result and logged without leaking credentials or full signed URLs;
- per-feed commit/rollback is complete before the next feed begins;
- cancellation stops scheduling new feeds and rolls back the active feed.

### 9.2 External HTTP seam

RSS origins are true external dependencies. Define one internal fetch port with:

- an HTTP adapter for production;
- an in-memory fixture adapter for tests.

The adapter returns either `NotModified` or a bounded byte document plus validators. It never returns unbounded text.

### 9.3 Database implementation

Keep SQLAlchemy/PostgreSQL inside the runner implementation. Do not expose a repository port solely for unit tests. PostgreSQL integration tests exercise the same module interface with a local test database.

## 10. Phase 1 — Bounded In-process Refresh

Phase 1 keeps the scheduler in the App temporarily but removes the largest allocations without changing schema or product behavior.

### 10.1 Restrict existing-Episode queries to incoming GUIDs

After parsing, normalize and deduplicate incoming GUIDs. Query in fixed batches, initially 300–500 GUIDs per batch:

```python
select(PodcastEpisode).options(
    load_only(
        PodcastEpisode.id,
        PodcastEpisode.guid,
        PodcastEpisode.file_size,
        PodcastEpisode.duration_seconds,
        PodcastEpisode.chapters,
        PodcastEpisode.image_url,
    )
).where(
    PodcastEpisode.feed_id == feed_id,
    PodcastEpisode.guid.in_(guid_batch),
)
```

The statement must not load `description`, `transcript_text`, `transcript_segments`, or other unrelated columns.

Because only incoming GUIDs are loaded, `feed.episode_count` can no longer be derived from `len(existing_episodes)`. Use a separate indexed `COUNT(*)` after inserts, or maintain a reviewed authoritative count with a periodic repair path. The initial implementation should prefer the explicit count for correctness.

### 10.2 Preserve current update semantics

For existing rows, retain the current metadata behavior unless a separate product change is approved:

- update `file_size`;
- update `chapters`;
- update `duration_seconds`;
- update `image_url` when present;
- do not overwrite existing transcript fields;
- do not silently broaden title, description, audio URL, or publish-date mutation semantics.

New rows receive the complete currently supported RSS metadata.

### 10.3 Isolate ownership and sessions per feed

Split due-feed discovery, network work, and reconciliation:

1. Open a short session and read scalar due feed IDs.
2. Close that session.
3. For each selected feed ID, acquire the shared feed-refresh ownership guard used by manual and scheduled callers.
4. Read the feed URL and current refresh metadata in a short session, then close it.
5. Fetch and parse outside a row transaction.
6. Open a fresh reconcile session, lock and recheck the feed row, apply bounded changes, and commit.
7. Close the reconcile session and release ownership in all outcomes.

The transitional implementation may use an in-process guard while there is exactly one App process, but the dedicated worker phase must use PostgreSQL advisory ownership or an equivalent cross-process lease. A guard or row-lock skip must produce `status="skipped"`, not be counted as a successful refresh.

### 10.4 Use bounded bytes

Replace `response.text` with bounded byte acquisition. The implementation must:

- reject a `Content-Length` already above the configured limit;
- also enforce the limit while streaming because the header can be absent or false;
- pass bytes to the parser;
- stop downloading immediately after crossing the limit;
- record a categorized `rss_body_too_large` failure;
- preserve the previous successful feed state.

The initial byte limit must be selected after measuring current production feeds. A 16–32 MiB range is a candidate, not a hard-coded decision in this document.

### 10.5 Reuse one bounded HTTP client per run

Reuse an `httpx.AsyncClient` within one runner execution to avoid repeated TLS/client allocation. Retries should use the same client and remain bounded. The client must continue to honor the existing proxy and outbound TLS policy.

### 10.6 Yield between database batches and feeds

The App-hosted transitional implementation must yield after bounded reconciliation batches and before starting another feed. Yielding does not replace process isolation, but it prevents a long pure-Python reconciliation loop from monopolizing the event loop.

### 10.7 Phase 1 expected outcome

- Database materialization no longer scales with all 26,733 historical rows.
- Large description/transcript columns do not enter the refresh heap.
- Session state cannot span all 51 feeds.
- One oversized feed has a deterministic failure boundary.
- API memory may still reflect feedparser's largest document, so Phase 1 is not the final isolation boundary.

## 11. Phase 2 — Conditional Fetch And Distributed Scheduling

### 11.1 Persist validators and check state

Add reviewed fields to `PodcastFeed`, for example:

- `rss_etag`;
- `rss_last_modified`;
- `rss_content_sha256`;
- `last_checked_at`;
- `next_refresh_at`.

`last_checked_at` records a completed origin check, including `304 Not Modified`. `last_fetched_at` continues to describe the last successfully downloaded/parsed document until callers have migrated to the clearer semantics.

### 11.2 Conditional request flow

```text
Fetch with If-None-Match / If-Modified-Since
  -> 304: update check timestamps; skip parser and Episode query
  -> 200:
       -> enforce byte limit
       -> compare body hash when useful
       -> unchanged hash: update validators/check time; skip parser and Episode query
       -> changed: parse and reconcile
```

Validators are committed only after a valid outcome. A malformed changed document must not poison the last known-good validator state in a way that prevents retry.

### 11.3 Spread work over the freshness window

Replace the 12-hour burst loop with a short scheduler tick that selects a bounded number of rows ordered by `next_refresh_at`. With 51 feeds and a 12-hour target, work should naturally spread to approximately one feed every 14 minutes rather than refreshing all feeds together.

The scheduler must support:

- small deterministic `max_feeds` per tick, initially one;
- jitter so restart/deployment does not synchronize all feeds;
- exponential backoff for repeated origin failures;
- a maximum backoff that still permits manual refresh;
- manual refresh priority without creating concurrent work for the same feed;
- `FOR UPDATE SKIP LOCKED` or an equivalent feed-level ownership guard.

The 12-hour contract becomes “each healthy subscribed feed is checked within the target window,” not “all feeds start one cycle every 12 hours.”

### 11.4 Refresh budget

Each scheduler tick receives a `RefreshBudget`. When the feed or time budget is exhausted, remaining feeds stay due for a later tick. No cycle builds a large in-memory list of rich feed objects.

## 12. Phase 3 — Dedicated Refresh Worker

### 12.1 Remove automatic refresh from API lifespan

The final production architecture runs the scheduled loop in a dedicated `podcast-refresh-worker` process or service using the same application image. `app/app_factory.py` must no longer start the subscribed-feed auto-refresh task for the API role.

Manual refresh may continue to call the bounded runner for one feed, or enqueue work to the worker if product latency and job-state UX are explicitly designed. It must never reintroduce an unbounded multi-feed cycle into the API process.

### 12.2 Single active scheduler

Use a PostgreSQL advisory lock or equivalent database ownership record so only one scheduled refresh worker is active. A second process exits or waits safely without duplicating origin traffic.

### 12.3 Recyclable parser process

Run `feedparser` behind a recyclable child-process adapter. Recommended policies:

- one parse at a time;
- recycle after one or a small bounded number of documents;
- enforce a child timeout;
- return only the compact normalized payload;
- terminate the child on cancellation or limit violation.

A process boundary ensures parser heap and allocator arenas are reclaimed when the child exits. A persistent thread pool does not provide that guarantee.

### 12.4 Same-host containment

Even on the same machine, separate process/container controls keep API latency independent:

- concurrency one;
- explicit worker memory ceiling;
- bounded or disabled worker swap where supported;
- lower scheduling priority than the API;
- no API health dependency on worker readiness;
- worker failure leaves feed data stale but does not make the App unhealthy.

If `deploy/self-host/compose.yml`, the installed Runtime, or lifecycle behavior changes to add this worker, `deploy/self-host/runtime-version` must be bumped according to the Self-host release contract.

## 13. Phase 4 — Bulk Reconcile And Uniqueness

Phase 1 can avoid full ORM materialization without a uniqueness migration. A true PostgreSQL bulk upsert should follow only after duplicate cleanup.

### 13.1 Duplicate cleanup prerequisite

Production currently has 133 duplicate `(feed_id, guid)` groups. The migration must:

1. Select a canonical Episode row for each group.
2. Merge richer Episode metadata and completed transcript state deliberately.
3. Repoint or merge references in at least:
   - `podcast_episode_progress`;
   - `podcast_transcription_jobs`;
   - `podcast_favorite_episodes`;
   - `podcast_playlist_items`;
   - `podcast_playback_contexts.current_episode_id`;
   - `podcast_listening_sessions`;
   - `podcast_listening_deltas`.
4. Resolve conflicts where a target table already contains a row for both canonical and duplicate episodes.
5. Delete duplicate Episode rows only after reference verification.
6. Add a unique constraint/index on `(feed_id, guid)`.

The migration needs its own design review and PostgreSQL integration tests because progress, favorites, playlists, transcription, and analytics have different merge semantics.

### 13.2 Bulk operation after uniqueness

Once uniqueness is guaranteed, reconcile incoming entries in fixed chunks using PostgreSQL insert/update operations rather than ORM object graphs. Updates must continue to exclude transcript fields. Feed-level locking and the unique constraint together prevent manual and scheduled refresh from creating duplicates.

## 14. Configuration

Existing configuration remains:

- `PODCAST_AUTO_REFRESH_ENABLED`
- `PODCAST_AUTO_REFRESH_INTERVAL_SECONDS`
- `PODCAST_AUTO_REFRESH_STARTUP_DELAY_SECONDS`

Proposed operational controls should remain small and reviewed. Candidate settings are:

- maximum RSS response bytes;
- scheduler tick interval;
- maximum feeds per tick;
- maximum elapsed seconds per feed;
- parser recycle count.

Batch sizes and internal yield cadence should initially remain implementation constants unless operational evidence demonstrates a real need to tune them. Do not expose every internal detail as environment configuration.

## 15. Observability And Circuit Breaking

### 15.1 Per-feed structured fields

Record:

- `feed_id`;
- refresh reason (`scheduled`, `manual`, `silent`);
- result (`refreshed`, `not_modified`, `skipped`, `failed`);
- response bytes;
- parsed entry count;
- incoming unique GUID count;
- matched existing row count;
- inserted row count;
- fetch, parse, query, reconcile, and commit milliseconds;
- process RSS/swap before and after;
- high-water-mark delta where available;
- minor/major fault deltas;
- categorized failure code.

Do not log authorization values, proxy credentials, complete signed URLs, or RSS query secrets. Origin logs should prefer feed ID and hostname.

### 15.2 Run-level fields

Record:

- feeds selected, refreshed, unchanged, skipped, and failed;
- new episodes;
- total downloaded bytes;
- elapsed time;
- process RSS/swap start, peak, and end;
- largest feeds by response bytes, entries, and memory delta.

### 15.3 Circuit breaker

The transitional App-hosted runner should stop dispatching new feeds when reviewed thresholds detect:

- rapid RSS growth;
- non-zero major-fault growth consistent with page-in pressure;
- swap growth;
- event-loop lag over the warning threshold;
- repeated oversized or parser-timeout failures.

Stopping leaves remaining feeds due; it does not mark them refreshed. In the dedicated worker architecture, the process memory ceiling and child timeout are the stronger containment mechanisms.

## 16. Verification Plan

### 16.1 Unit tests

Extend `tests/test_podcast_feed_service_unit.py` and add focused runner tests covering:

- due selection uses scalar IDs only;
- no session or transaction crosses feed boundaries;
- one failure does not stop later feeds;
- lock contention returns `skipped`;
- body limits are enforced with and without `Content-Length`;
- parser receives bytes rather than decoded text;
- `304` skips parser and Episode queries;
- unchanged content hash skips parser and Episode queries;
- validators are not advanced after malformed content;
- scheduler budgets and backoff are deterministic with a fake clock;
- cancellation rolls back the active feed and dispatches no new feed;
- structured logs omit secrets.

### 16.2 PostgreSQL integration tests

Use PostgreSQL rather than relying on the SQLite fast gate for query-shape and locking behavior. Cover:

- a feed with thousands of historical Episode rows and a small incoming GUID set;
- no refresh query loads description or transcript columns;
- only incoming GUIDs are materialized before Phase 4;
- metadata updates preserve transcript payloads;
- new rows are inserted once;
- concurrent manual and scheduled refresh obey feed ownership;
- failure rolls back only the active feed;
- Episode count remains correct;
- existing duplicate GUIDs do not cause new duplicates in the transitional implementation;
- the later deduplication migration safely merges all referencing tables.

### 16.3 Memory and event-loop benchmark

Add a deterministic benchmark harness, for example:

```text
scripts/benchmark_podcast_feed_refresh.py
```

The fixture should approximate the observed production shape:

- 51 subscribed feeds;
- 26,733 historical Episode rows;
- several feeds with 2,000–3,000 episodes;
- large descriptions;
- completed transcript payloads that must not be selected;
- unchanged, changed, oversized, and failed RSS responses.

Run the benchmark in a subprocess and measure process peak RSS using operating-system counters rather than `tracemalloc` alone. Run an event-loop heartbeat concurrently and record maximum scheduling lag.

### 16.4 Acceptance budgets

Phase 1 targets:

- no full historical Episode query;
- no description/transcript columns in refresh query shape;
- peak RSS increase below 200 MiB on the production-shaped fixture;
- retained RSS increase below 50 MiB after one complete run;
- maximum event-loop lag below 500 ms;
- identical refresh outcomes to the legacy implementation.

Final isolated architecture targets:

| Metric                                                |                                          Target |
| ----------------------------------------------------- | ----------------------------------------------: |
| API-process RSS increase during automatic refresh     |                                        < 20 MiB |
| API maximum event-loop lag attributable to refresh    |                                        < 500 ms |
| Parser/worker peak RSS                                | < 384 MiB or fail within the configured ceiling |
| API retained memory after a scheduled cycle           |                              Approximately zero |
| API swap/major-fault increase attributable to refresh |                                            Zero |
| New Episode and metadata behavior                     |      Equivalent to the accepted legacy contract |
| Transcript fields                                     |          Never loaded or overwritten by refresh |

Budgets must be measured against the same fixture and semantic completion point before and after each phase.

## 17. Rollout Plan

### Stage 0 — Instrumentation

Deploy per-feed stage timing, body size, row count, and memory deltas without changing behavior. Observe one complete production window to identify the largest feed documents and choose the body limit.

Rollback: remove or disable the new metrics; behavior is unchanged.

### Stage 1 — Query/session/body bounding

Deploy incoming-GUID queries, `load_only`, per-feed sessions, bounded bytes, and fixed database batches. Start with a manually selected small set, then run the complete due set during a reviewed low-traffic window.

Rollback: revert to the legacy runner. No schema change is required.

### Stage 2 — Conditional fetch and distributed schedule

Deploy validator fields and `next_refresh_at`. Backfill schedules with jitter so existing feeds do not all become due at deployment time. Observe `304`, unchanged-hash, parse, and failure rates.

Rollback: ignore the new fields and return to interval-based due selection. The additive columns may remain.

### Stage 3 — Dedicated worker

Start the worker with automatic API refresh disabled. Verify advisory-lock ownership, worker restart behavior, and API health independence. Keep manual one-feed refresh on the bounded path.

Rollback: stop the worker and re-enable the bounded App-hosted scheduler. Do not re-enable the legacy unbounded implementation.

### Stage 4 — Deduplication and bulk upsert

Take a verified backup, migrate duplicate references, validate zero duplicate groups, add uniqueness, and enable bulk reconcile.

Rollback follows the database-management and Self-host recovery playbooks. Because uniqueness cleanup mutates references, the migration requires explicit backup and downgrade/restore planning.

## 18. Implementation Sequence And Primary Files

### Change 1 — Bounded query and session lifetime

- Modify `app/services/content/podcast/podcast_feed_service.py`.
- Modify `app/services/content/podcast/podcast_service.py` only as needed to delegate to the runner.
- Add or deepen the refresh runner module under `app/services/content/podcast/`.
- Extend `tests/test_podcast_feed_service_unit.py`.
- Add PostgreSQL-focused refresh integration tests.

### Change 2 — Bounded document fetch

- Add an internal fetch adapter under `app/services/content/podcast/`.
- Change parsing input to bytes.
- Add body-limit, timeout, retry, and redacted-log tests.

### Change 3 — Validators and distributed scheduling

- Modify `app/models/content/podcast_orm.py`.
- Add an Alembic migration.
- Modify scheduler startup/delegation in `app/app_factory.py`.
- Add deterministic clock and scheduler-budget tests.

### Change 4 — Worker isolation

- Add a worker entry point under `app/workers/` or the reviewed backend worker location.
- Remove scheduled refresh ownership from the API lifespan role.
- Modify `deploy/self-host/compose.yml` and environment templates if a separate service is installed.
- Bump `deploy/self-host/runtime-version` if the installed Runtime changes.
- Add worker readiness, ownership, restart, and lifecycle tests.

### Change 5 — Duplicate cleanup and bulk reconcile

- Add a dedicated duplicate-audit command/report.
- Add a reviewed data migration and Alembic revision.
- Add `(feed_id, guid)` uniqueness.
- Replace transitional ORM updates with bounded PostgreSQL bulk operations.

### Change 6 — Documentation

- Update `docs/playbooks/podcast-system-runtime.md` with the final scheduler/worker contract.
- Update `docs/playbooks/runtime-cache-diagnostics.md` with refresh metrics and triage commands.
- Update Self-host documentation when the worker becomes part of the installed Runtime.

## 19. Risks And Mitigations

| Risk                                                   | Mitigation                                                                                                           |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| Some feeds legitimately exceed the body limit          | Measure first, log feed ID/hostname and size, use a reviewed configurable limit, preserve manual diagnosis.          |
| Conditional validators are incorrect or unstable       | Use validators only for the matching URL, retain content hash fallback, never advance state after malformed content. |
| Feed ordering means a simple entry cap misses episodes | Do not introduce a product-level entry cap in Phase 1; bound bytes and database batches instead.                     |
| Incoming `IN` lists become too large                   | Deduplicate and split into fixed GUID batches.                                                                       |
| Manual and scheduled refresh race                      | Retain feed-level row locking; later add uniqueness.                                                                 |
| Closing sessions changes detached-object behavior      | Return immutable result data rather than ORM objects across the runner interface.                                    |
| Parser child startup adds latency                      | Automatic refresh is background work; bounded startup cost is preferable to API-process memory retention.            |
| Worker on the same host still creates memory pressure  | Spread feeds, concurrency one, enforce worker memory ceiling, recycle parser children, keep API health independent.  |
| Existing duplicate Episodes block uniqueness           | Complete the explicit reference-merge migration before adding the constraint.                                        |
| Multiple scheduler instances duplicate work            | PostgreSQL advisory lock plus row-level `SKIP LOCKED`.                                                               |
| Too many environment knobs make operation fragile      | Expose only body/time/feed budgets; keep batch internals fixed until evidence requires tuning.                       |

## 20. Rejected Alternatives

### Write RSS to a temporary file

This can move the raw transport buffer to file-backed storage, but `feedparser` and ORM reconciliation still expand data into Python objects. It adds I/O without fixing the dominant heap path.

### Call `gc.collect()` after every feed

This may collect cycles but cannot guarantee native allocator arenas are returned. It can also create additional stop-the-world pauses. It is diagnostic or supplemental only.

### Add more Uvicorn workers

Additional workers duplicate the App baseline and do not remove the unbounded refresh path. On a constrained host they can increase swap pressure. Worker isolation is a clearer ownership model.

### Keep the thread pool and add a semaphore

Concurrency is already effectively sequential. A semaphore does not reclaim shared-process parser memory.

### Increase the 12-hour interval

A longer interval postpones the same burst and makes feeds staler. Distributed scheduling removes the burst while preserving freshness.

## 21. Acceptance Criteria

The design is complete only when all of the following are demonstrated:

- Automatic refresh never selects full historical `PodcastEpisode` objects or transcript/description columns.
- Work is bounded by response, batch, feed, and elapsed-time budgets.
- Every feed uses an isolated transaction/session.
- Unchanged feeds can complete without parsing or Episode queries.
- Scheduled feeds are spread across the freshness window.
- The final scheduled runner does not live in the API process.
- Parser memory is reclaimed through a recyclable process boundary.
- API event-loop lag remains below the acceptance budget during a production-shaped refresh benchmark.
- API RSS and swap remain within the acceptance budgets.
- Manual refresh, silent refresh, new Episode creation, metadata updates, and per-feed failure isolation do not regress.
- Duplicate Episode cleanup is verified before uniqueness/upsert is enabled.
- Production rollout includes metrics, a canary, and an independently tested rollback for each phase.
