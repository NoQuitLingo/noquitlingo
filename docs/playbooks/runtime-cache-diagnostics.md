---
name: Runtime Cache Diagnostics
description: Use when backend latency coincides with high RSS, swap use, page faults, or suspected process-local cache growth.
---

# Runtime Cache And Memory Diagnostics

## Scope

Use this playbook when backend latency coincides with high RSS, swap use, page faults, or suspected in-process cache growth. It covers the bounded runtime caches and the diagnostics emitted by each API process.

## Cache Boundaries

Client rebuildable read caches have separate ownership and budgets; see
[Client Read Cache](client-read-cache.md). They do not change the process-local
backend cache policy below.

Both process-local caches use `BoundedMemoryCache`, which enforces TTL, least-recently-used eviction, a maximum entry count, and an estimated-byte budget.

| Cache   | Fixed limit    | Purpose                                  |
| ------- | -------------- | ---------------------------------------- |
| General | 2,000 / 64 MiB | Shared `CacheService` payloads           |
| SWR     | 500 / 32 MiB   | Stale-while-revalidate response payloads |

Deep-copying and deep-size estimation run in a worker thread so large cache values do not monopolize the event loop. Cache writes serialize this copy phase to limit temporary allocations. An item larger than the entire byte budget is returned to its caller but rejected before the cache makes a retained copy.

Podcast player bundles are deliberately not stored in either process cache. The route selects only required database columns and builds the response in a worker thread. Keep this boundary unless measurements demonstrate a safe, bounded alternative.

These are intentionally internal defaults rather than deployment settings. Change them only when measurements justify changing the application-wide memory policy.

## Diagnostic Logs

### Runtime Census

Each API process logs `Runtime census:` at startup and every five minutes:

- `rss_mb`, `hwm_mb`, `data_mb`, and `swap_mb` come from `/proc/self/status` on Linux.
- `minor_faults` and `major_faults` come from `/proc/self/stat`.
- `cache_*` and `swr_*` fields report entries, estimated bytes, budget, hits, misses, evictions, rejected oversized values, namespace totals, and the three largest entries.
- `cache_versions` reports retained namespace-version records.
- `pool_checked_out`, `pool_checked_in`, `pool_overflow`, and `pool_capacity` report the process-local SQLAlchemy pool state when supported.
- `db_hold_*`, `db_checkout_wait_*`, and `db_checkout_timeouts` report observed connection hold duration, measured short-session acquisition wait, and QueuePool timeouts.
- `collocation_active`, `collocation_queued`, `collocation_rejected`, `collocation_cancelled`, and `collocation_queue_timeouts` report finite admission state and outcomes.
- `collocation_queue_wait_*` and `collocation_provider_*` report observation counts and process-lifetime maximum durations.

The process also emits a census during shutdown, before clearing the caches.

These are process-local diagnostics, not a cross-instance metrics system. Counts and maxima reset on process restart. Dimensions are deliberately fixed and contain no sentence text, prompt, URL, user/request/source identifier, exception text, or cache key.

An immediate `Database pool checkout timeout:` warning includes only checked-out count, configured capacity, and the process-local observed timeout count. `Collocation admission overload:` similarly includes only reason, active/queued counts, configured limits, and retry delay.

### Event Loop Lag

`Event loop lag:` is logged when the one-second scheduler wakes at least 500 ms late. The line includes elapsed lag, page-fault deltas since the previous check, current RSS/swap, and cache footprints.

One delayed sample can be caused by process suspension or host contention. Repeated lag with rising `major_fault_delta` and non-zero swap strongly indicates memory paging rather than a slow database query.

### Local Reading Source Refresh And EPUB Indexing

Built-in Reading source discovery runs metadata work in a worker thread. Any checksum still required after `(source_mtime_ns, size_bytes)` reuse checks also runs in the bounded thread pool; never call `_path_checksum` on the asyncio event-loop thread.

Legacy rows with a checksum and matching mtime but `size_bytes = NULL` require one final hash because reuse cannot prove the file is unchanged. That refresh must persist the discovered size without invalidating the existing index when the checksum and source identity match. The next refresh then reuses the checksum. If startup repeatedly logs multi-second lag immediately after `Reading source refresh discovered local entries`, verify that size metadata heals and that the second unchanged refresh does not invoke hashing.

A thread pool is not a sufficient boundary for full EPUB parser workloads: parser work can monopolize the GIL and its provider caches can retain hundreds of MiB in the API process during a version-driven rebuild. `reading_content_indexer` therefore builds each production EPUB candidate in a fresh spawned process and joins that worker off-loop after the candidate returns. Keep index database access and activation in the parent. Do not replace this parser boundary with `run_in_threadpool`, and do not reuse one parser worker across the full corpus without a measured memory budget and an explicit recycling policy.

The post-index access-sidecar backfill shares the same one-shot worker slot and RSS boundary as indexing, one active artifact key at a time. There is no default time deadline. It verifies canonical containers incrementally and retains descriptor fields, not entire documents/articles; sampled seek validation follows the same rule. Indexing spills rich/projection records and uses a disk-backed DOM for large valid XHTML. See [EPUB storage boundaries](content-protocol-epub.md#load-and-cache-concurrency). Persist index database work before waiting for the slot or each child, and do not collapse a corpus backfill into one reused process. Check temporary-disk space and whether the system temporary directory is disk-backed, not tmpfs, before running a large-book benchmark on a small host.

During index metadata materialization, keep the already-plain whole-book `epub_parse_report` shared. Recursively converting that report once per unit introduces document-count × unit-count growth even when parsing and artifact encoding stay small. Convert worker-private anchors and spans separately; persist the report once on the candidate/SourceItem, not on each unit. Memory probes must include both a large single XHTML and a many-document book, with the full candidate crossing IPC.

When lag aligns with `Reading index building EPUB units`, compare the next `activated EPUB artifact` timestamp, RSS/swap, and page-fault deltas. Verify the worker PID differs from the API PID through the process-boundary regression test, then reproduce with a production-shape corpus while an asyncio ticker runs. Parent RSS should remain stable after the child exits; transient child memory remains visible in container-level metrics.

### Podcast Bundle Stages

Every Podcast player response logs `Podcast player bundle built:` with:

- `query_ms`: ORM query and row materialization.
- `build_ms`: lean response construction in a worker thread.
- `route_ms`: route work through user-state merge.
- `segments`: transcript size context.

It then logs `Podcast player response encoded:` with `gzip`, `raw_bytes`,
`body_bytes`, and `encode_ms`. JSON encoding and optional GZip compression run in
a worker thread; the response sets an explicit content encoding so the global
GZip middleware does not repeat that CPU work on the event loop.

Compare both stage lines with the request middleware's `HTTP request duration:`
line or `X-App-Process-Time-Ms`. A large remainder after `encode_ms` points to
ASGI send delay, event-loop starvation, or paging outside the measured route
stages. A large `encode_ms` with simultaneous major faults points to the worker
paging in the process working set; other API requests should nevertheless stay
responsive.

### Podcast Feed Refresh Stages

Each feed check logs `Podcast feed refresh:` with the feed ID and reason, categorized result/failure, response bytes, parsed and unique-GUID counts, matched/inserted rows, fetch/parse/query/reconcile/commit/total milliseconds, RSS/swap/HWM before/after values and deltas, and page-fault deltas when the operating system exposes them. Logs intentionally omit the full RSS URL and query string; fetch retry logs contain only the origin hostname.

Each scheduled pass logs `Podcast subscribed feed refresh run:` with due/checked/refreshed/skipped/failed counts, new Episodes, total bytes, elapsed time, and largest per-feed response/entry/RSS deltas. If swap or major-fault growth crosses the fixed transitional safety threshold, the runner stops dispatching feeds and leaves the remainder due for the next pass.

Phase 1 still parses in a worker thread inside the API process. A low `parse_ms` does not prove memory reclamation, and the later parser-process/worker phases remain necessary if retained RSS or swap stays high.

The Self-host App image uses Python 3.13 with `PYTHONMALLOC=mimalloc`,
`MIMALLOC_PURGE_DELAY=0`, and `MIMALLOC_PURGE_DECOMMITS=1`. A frozen 53-feed
production-data replay across Python 3.13 and 3.14 showed that changing the
interpreter minor alone did not solve feed-parser retention. With eager
mimalloc purge, both runtimes retained about 63 MiB and peaked near 380 MiB;
Python 3.13 with pymalloc retained about 149 MiB. Keep the sequential runner,
circuit breaker, and memory diagnostics: this allocator policy mitigates
retained memory but does not establish a lower peak-memory boundary. Re-run the
allocator matrix before changing the Python base image or removing these
settings.

The deterministic production-shape benchmark contains 51 feeds and 26,733 historical Episode rows:

```bash
uv run python scripts/benchmark_podcast_feed_refresh.py --assert-budgets
```

On Linux it samples process RSS from `/proc` in a separate thread and enforces peak/retained RSS plus event-loop lag budgets. Platforms without `/proc` report RSS fields as `null` but still verify refresh outcomes and event-loop lag.

### Connection Lifecycle Capacity Harness

The safe default runs the real auth and Collocation routers in-process with a temporary pool-limited SQLite database and a delayed fake provider:

```powershell
uv run python scripts/connection_lifecycle_load.py --users 5 --duration-seconds 10 --provider-delay-seconds 5 --pool-size 5 --assert-budgets
```

Run at 1, 5, 10, then 20 users and stop at the first failed budget. The JSON report includes core p50/p95/p99, transport/5xx rate, queue-full latency, status counts, and the process-local runtime snapshot. A passing synthetic result verifies isolation behavior; it is not a production user-capacity claim.

Record reviewed runs in `docs/evals/connection-lifecycle-capacity-report-template.md` or a dated copy of that template.

External mode can create real paid Collocation misses and therefore requires both an explicit acknowledgement and a token supplied through an environment variable:

```powershell
$env:NOQUITLINGO_LOAD_ACCESS_TOKEN = "<test-account-access-token>"
uv run python scripts/connection_lifecycle_load.py --base-url https://test.example --users 1 --duration-seconds 5 --provider-delay-seconds 5 --allow-external-provider-work
```

Never place the token on the command line, never run uncontrolled provider load against production, and remove the environment variable after the run. `--provider-delay-seconds` injects delay only in safe in-process mode; in external mode it declares the expected provider duration for request timeout/report context.

## Triage Procedure

1. Correlate the slow request by timestamp and endpoint across `HTTP request duration:`, `Podcast player bundle built:`, `Event loop lag:`, `Database pool checkout timeout:`, `Collocation admission overload:`, and the nearest `Runtime census:` lines.
2. Compare `query_ms`, `build_ms`, and total request processing time before blaming PostgreSQL or the network.
3. Check `major_fault_delta` and `swap_mb`. A jump during the request means the process waited for paged-out memory.
4. Check cache bytes, namespaces, largest entries, and `capacity_evictions`. A cache near its budget with repeated evictions is under pressure but remains bounded.
5. If RSS or swap continues rising while both cache footprints remain stable, investigate non-cache Python objects, native allocators, model runtimes, and concurrent request working sets.
6. When lag aligns with local Reading source refresh, inspect whether legacy `source_items.size_bytes` values are null. Confirm hashing runs in a worker and repeat the unchanged refresh once; persistent rehashing indicates metadata did not heal.
7. When lag aligns with EPUB unit building, confirm parser work still crosses the fresh-process boundary and that the worker exits after each call. A thread-pool call is a regression even though it appears off-loop in code.
8. If `pool_checked_out` approaches `pool_capacity`, compare `db_hold_max_ms`, Collocation active/queued state, and `pg_stat_activity`. A provider wait with an App connection `idle in transaction` is a lifecycle defect; do not treat a larger pool as the fix.
9. If cache pressure is confirmed, first reduce payload size or TTL. Increase a byte budget only when the host has measured headroom.

## Container Commands

Run these read-only commands from the deployment host, adapting the Compose project path and time window:

```bash
docker compose logs --since 30m app | rg "Runtime census:|Event loop lag:|Database pool checkout timeout:|Collocation admission overload:|Podcast player bundle built:|HTTP request duration:"
docker stats --no-stream
docker exec <app-container> sh -c 'cat /proc/1/status; cat /proc/1/stat'
```

If `rg` is unavailable on the host, use the deployment's supported log search tooling. Do not expose authorization headers or tokens when sharing request logs.

## Platform Notes

Linux provides the full memory and fault snapshot. Other platforms still log cache statistics and event-loop lag, while unsupported process-memory fields appear as `unknown`.
