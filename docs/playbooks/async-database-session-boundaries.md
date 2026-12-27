---
name: Async Database Session Boundaries
description: Use when an async backend path combines database access with providers, streaming, queues, file work, or CPU-heavy work.
---

# Async Database Session Boundaries

## Core Invariant

A pooled connection or open transaction must not cross an external AI/network wait, a queue wait, a streaming-response lifetime, or long file/CPU work unless a reviewed atomicity invariant requires it.

Transfer only scalars, immutable dataclasses, serialized models, or bytes across that boundary. Never share one `AsyncSession` across concurrent tasks; create an isolated session per task, including tasks passed to `asyncio.gather`.

## Standard Shape

API routes may be `async def`, but blocking or CPU-bound work must run in a worker
thread/process or a synchronous endpoint. Never block the event loop.

Use the injected factory from `app/core/db.py` and let the owning service orchestrate distinct phases:

```python
async with open_async_session(session_factory) as db:
    cached = await load_plain_cache_value(db, key)

if cached is None:
    generated = await call_external_provider()
    async with open_async_session(session_factory) as db:
        cached = await persist_or_read_concurrent_winner(db, key, generated)
```

Authentication follows the same rule: verify the token locally, load only the active-user projection in a short session, and return `AuthenticatedPrincipal(user_id=...)`. Routes that mutate or serialize a full `User` reload it inside their own short business session.

For streaming responses, finish the cache read before constructing the generator. The generator may capture plain values and an injected factory callback, but never a live session or ORM entity. Close/cancel upstream streams when the client disconnects.

Run password hashing, image processing, large file reads, parsing, and similar CPU/file work before opening the mutation session. Use a worker thread or process where required by the event-loop contract.

Normal content-index maintenance is DB-targeted through the App-owned `ContentIndexService` and `ManagedRebuilds`, not a filesystem inventory. Claim an exact active publication in a short item-locked transaction, close SQL for managed receipt staging/native preparation, then recheck the claim, source identity, policy and live inclusion before atomic index/publication activation. The legacy Comic/Audiobook indexer helpers still require explicit prepared input and must not scan while holding their caller's session; they are not normal startup/Refresh entrypoints. Never commit a caller-owned transaction to make room for file work. Single-connection/cancellation regressions are in `tests/test_content_index_scan_session_boundary.py`; real SQL/publication fences are in `tests/integration/test_managed_rebuild.py`.

Oversized EPUB progress/activity and note list/create requests prepare provider metadata through an injected session factory before their lazy request session performs any query. Preparation closes its identity-read session before parsing in a worker thread; the operation rechecks the active indexed identity before consuming that plain result. Never parse inside the caller-owned progress/note transaction or commit it to release the pool. Indexed-only position resolution/replay must not invoke this fallback. The single-connection and replacement-race regression is `tests/test_content_progress_metadata_session_boundary.py`.

An oversized EPUB can have provider byte-derived source IDs without a persisted unit or `indexed_epub_book_id` alias. After an indexed-identity miss, resolve that provider filename outside any DB session, then load the authorized local-book index row in another short session. Ordinary indexed identities must not scan the provider library. Revalidation uses the prepared authorized filename and original requested identity; a changed provider identity is a retryable conflict, not a silent rebind.

The content asset endpoint must also close its owned read session after copying accessible Comic/local-book cover metadata and before reading cached thumbnail files. Missing files still follow the existing not-found/fallback contract. `tests/test_comic_cover_session_boundary.py` covers both source types with the actual SQLite writer bound.

EPUB filename resolution for read routes owns short sessions through an injected factory: copy accessible local-book identity, release the session for materialization/cover preparation, then revalidate before publishing changed metadata. Read-route owners release any earlier alias/units read before entering this workflow. Preserve the conversion-failure contract and avoid publishing a stale success/failure over an index replacement. The indexer's lower-level materialization adapter retains its explicit caller-owned publication phase; it must enter file work only after its owning index run releases its prior read transaction.

## Concurrency And Cache Races

- Admission happens after the cache-read session closes.
- Expensive work has finite active and queued limits plus a queue deadline.
- Overload is an HTTP error with a stable retry contract; do not cache it as an empty success.
- Process-local single-flight reduces duplicate work but does not provide cross-instance correctness.
- Durable cache correctness comes from a unique key. On the exact unique-key race only, roll back and read the committed winner; propagate unrelated persistence failures.
- Cache identity includes prompt/schema version and provider/model signature when either can change the result.

## Tests

Every new slow path needs a deterministic `pool_size=1`, `max_overflow=0` regression test:

1. perform a real cache/auth `SELECT`;
2. block the fake provider or CPU function;
3. prove `engine.pool.checkedout() == 0` and a second query completes;
4. release the fake work and verify the result persists.

Run the portable lifecycle layers with:

```powershell
uv run pytest tests/test_database_connection_lifecycle.py -v
uv run pytest tests/integration/test_connection_lifecycle_api.py -m integration -v
```

For PostgreSQL-specific uniqueness and transaction-state coverage, set a loopback/CI rehearsal database whose name contains `test` or `rehearsal`:

```powershell
$env:NOQUITLINGO_TEST_POSTGRES_URL = "postgresql+asyncpg://.../noquitlingo_test_rehearsal"
uv run pytest tests/integration/test_connection_lifecycle_postgres.py -m integration -v
```

Never point the PostgreSQL lifecycle test at production.

## Review Checklist

- Does any `SELECT` precede an external or CPU wait in the same session scope?
- Does a FastAPI yield dependency remain alive through a `StreamingResponse` body?
- Does an ORM object cross a closed-session seam?
- Can queue waiters grow without a fixed limit?
- Can duplicate writers create multiple rows or swallow unrelated errors?
- Does cancellation close transport and clear queued interest?
- Do logs and metric dimensions omit prompts, sentence text, URLs, user IDs, secrets, exception text, and cache keys?
