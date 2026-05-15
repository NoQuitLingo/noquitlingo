# Content Index And Nav SWR Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Remove EPUB, Comic, and Audiobook filesystem parsing from `/nav`-facing request paths by introducing a persistent content index and stale-while-revalidate response cache.

**Architecture:** Reuse the existing `content_sources` and `source_items` tables for item-level content index data, add a `source_item_units` table for chapter/page/track-level metadata, and add a small index coordination layer that scans files in background tasks. User-facing aggregation endpoints read the DB index and use SWR cache, so expired response caches return stale data immediately while background refresh updates the cache.

**Tech Stack:** FastAPI, SQLAlchemy 2.0 async ORM, Alembic, existing `EpubProvider`/`ComicProvider`/`AudiobookProvider`, in-memory SWR cache with background `asyncio` tasks, pytest.

---

## Current Problem

The HAR investigation showed `/api/content/source-summary` and `/api/content/continue` can spend 4s to 6s after the app sits idle. The response bodies are small, so the cost is server-side work rather than network transfer.

The current slow paths are:

- `app/services/content/continue_items_service.py` calls `EpubProvider.list_books()`, `EpubProvider.get_articles()`, `ComicProvider().list_books()`, and `AudiobookProvider.list_audiobooks()` while building `/api/content/continue`.
- `app/services/content/source_summary_service.py` calls `visual_reading_library_service.build_visual_reading_catalog()`, which calls Comic provider scanning while building `/api/content/source-summary`.
- `app/api/routers/content_interfaces/content_catalog.py` calls provider catalog methods directly for `/api/content/catalog/epub` and `/api/content/catalog/comic`.
- `app/services/content/content_progress_service.py` parses EPUB/Comic metadata to resolve progress totals during progress writes.

The emergency fixes moved some parsing to a threadpool and added a short TTL cache. That prevents event-loop blocking and helps cache hits, but a cache miss still makes the user wait.

## Target State

File parsing should happen in the indexer, not in `/nav` request handlers.

Request paths should behave like this:

- `/api/content/continue`: read progress rows plus `source_item_units` metadata, no provider parsing.
- `/api/content/source-summary`: read `content_sources`, `source_items`, podcast DB rows, and user download/subscription state, no provider parsing.
- `/api/content/catalog/{source_type}`: read `source_items` and `source_item_units`, no provider parsing.
- `/api/content/units/{source_type}/{item_id}`: read `source_item_units`, no provider parsing for listing.
- Content opening routes may still use providers to build the actual content bundle or serve assets.
- Progress writes should use indexed unit metadata for totals and canonical source IDs.

## Key Decisions

### Decision 1: Reuse `source_items` For Item-Level Index

Reuse the existing source subscription tables:

- `content_sources`: global source records.
- `user_source_subscriptions`: user source membership.
- `source_items`: item-level index for books, comics, audiobooks, and podcast episodes.
- `download_records`: per-user and shared download state.

Do not create a parallel `content_items` table in v1. `source_items` already has the key fields needed for item cards and source shelves.

### Decision 2: Add `source_item_units` For Unit-Level Index

Do not store chapter/unit arrays only inside `source_items.detail_json`. `/continue`, `/units`, status queries, and progress writes need unit-level lookups by `source_id`, `source_item_id`, and `unit_index`.

Add a dedicated table:

```python
class SourceItemUnit(Base):
    __tablename__ = "source_item_units"
    __table_args__ = (
        UniqueConstraint("source_item_id", "unit_index", name="uq_source_item_units_item_index"),
        Index("idx_source_item_units_source_id", "source_id"),
        Index("idx_source_item_units_item_status", "source_item_id", "status"),
    )

    id = mapped_column(Integer, primary_key=True, autoincrement=True)
    source_item_id = mapped_column(ForeignKey("source_items.id", ondelete="CASCADE"), nullable=False)
    source_id = mapped_column(Text, nullable=False)
    source_type = mapped_column(Text, nullable=False)
    unit_index = mapped_column(Integer, nullable=False)
    title = mapped_column(Text, nullable=False)
    preview = mapped_column(Text, nullable=True)
    progress_unit = mapped_column(Text, nullable=False)
    progress_total = mapped_column(Integer, nullable=False, default=0)
    content_profile = mapped_column(Text, nullable=True)
    capabilities_json = mapped_column(JSON, default=dict)
    detail_json = mapped_column(JSON, default=dict)
    status = mapped_column(Text, nullable=False, default="active")
    indexed_generation = mapped_column(Integer, nullable=False, default=0)
    indexed_at = mapped_column(TIMESTAMP(timezone=True), nullable=True)
    created_at = mapped_column(TIMESTAMP(timezone=True), server_default=func.now())
    updated_at = mapped_column(TIMESTAMP(timezone=True), server_default=func.now(), onupdate=func.now())
```

Fields by source type:

- EPUB: one row per valid chapter/unit. `source_id = epub:{stable_book_id}:{chapter_index}`.
- Comic: one row for the MVP unit. `source_id = comic:{stable_comic_id}:0`.
- Audiobook: one row per track/chapter. `source_id = audiobook:{book_id}:{track_index}` or use a detail field if the existing player route requires `book_id` only.

### Decision 3: Add Index State For Idempotency And Safe Cleanup

Add `content_index_states` to persist generation and status per scope:

```python
class ContentIndexState(Base):
    __tablename__ = "content_index_states"
    __table_args__ = (UniqueConstraint("scope", name="uq_content_index_states_scope"),)

    id = mapped_column(Integer, primary_key=True, autoincrement=True)
    scope = mapped_column(Text, nullable=False)
    generation = mapped_column(Integer, nullable=False, default=0)
    status = mapped_column(Text, nullable=False, default="idle")
    rerun_requested = mapped_column(Boolean, nullable=False, default=False)
    last_reason = mapped_column(Text, nullable=True)
    last_error = mapped_column(Text, nullable=True)
    stats_json = mapped_column(JSON, default=dict)
    started_at = mapped_column(TIMESTAMP(timezone=True), nullable=True)
    completed_at = mapped_column(TIMESTAMP(timezone=True), nullable=True)
    created_at = mapped_column(TIMESTAMP(timezone=True), server_default=func.now())
    updated_at = mapped_column(TIMESTAMP(timezone=True), server_default=func.now(), onupdate=func.now())
```

Scopes:

- `reading`
- `visual-reading`
- `audiobook`
- Optional future scope: `all`

Concurrency rule:

- Same process: per-scope `asyncio.Lock` prevents concurrent scans.
- Same process while running: set `rerun_requested=True`; do not start a second scan.
- Multi-process safety: upserts are idempotent. Only the latest generation can perform stale cleanup.

Stale cleanup rule:

- Each scan allocates `run_generation = previous_generation + 1`.
- Each upsert writes `indexed_generation = run_generation`.
- Stale cleanup runs only after the scan succeeds.
- Cleanup checks the current `content_index_states.generation` still equals `run_generation`; if a newer generation exists, skip cleanup.
- Failed scans never mark old rows inactive.

### Decision 4: Add Built-In Visual Reading Source

Comic catalog currently bypasses `source_items`. To reuse `source_items`, create a built-in local source for visual reading:

- `source_id = builtin:visual-reading:local`
- `source_type = visual-reading`
- `item_type = comic_book`

Update `DiscoverSourceType` to include `VISUAL_READING = "visual-reading"` only where needed. If exposing it through discover UI is undesirable, keep it active by default and non-unsubscribable like built-in reading/audiobook, but do not show it in remote discover results.

### Decision 5: SWR Cache Is For User-Level Aggregates Only

Use SWR for short-lived response payloads:

- `continue`
- `source-summary`
- Maybe later: full nav bootstrap payload if frontend consolidates requests.

Do not persist these user aggregate JSON blobs to DB. The DB index is the source of truth.

SWR behavior:

- Fresh hit: return cached value.
- Stale hit: return cached value immediately and schedule background refresh.
- Miss: build synchronously once and store value.
- In-flight refresh: do not start another refresh for the same key.
- Background refresh opens a new DB session; never reuse the request `AsyncSession` in a background task.

## Non-Goals

- Do not replace content bundle parsing for actual Reading/Comic/Audiobook playback in this phase.
- Do not change `content_progress.source_id` or `content_progress_cursors.content_id` semantics.
- Do not generate new content IDs from path or mtime only.
- Do not add Redis or distributed cache in v1.
- Do not make startup wait for index completion.
- Do not commit unless the user explicitly asks.

## Required Invariants

- `/nav` must not open EPUB/CBZ/M4B files on cache miss.
- Repeated scans must be idempotent.
- A scan failure must leave the last successful index readable.
- Triggering a scan while one is running must request one follow-up run, not launch concurrent parsing.
- `source_id` formats must remain stable for existing progress rows.
- DB sessions must not be shared across concurrent tasks.

## Implementation Tasks

### Task 1: Add DB Models And Migration For Unit Index State

**Files:**
- Modify: `app/models/content/content_orm.py`
- Modify: `app/models/orm/__init__.py`
- Create: `alembic/versions/<new_revision>_add_source_item_units_and_content_index_states.py`
- Test: `tests/test_content_source_subscription_models_unit.py`

**Step 1: Write failing model tests**

Add tests for:

```python
from app.models.orm import ContentIndexState, SourceItemUnit


def test_source_item_unit_model_table_and_constraints():
    assert SourceItemUnit.__tablename__ == "source_item_units"
    constraints = {c.name for c in SourceItemUnit.__table__.constraints if c.name}
    indexes = {i.name for i in SourceItemUnit.__table__.indexes}

    assert "uq_source_item_units_item_index" in constraints
    assert "idx_source_item_units_source_id" in indexes
    assert "idx_source_item_units_item_status" in indexes


def test_content_index_state_model_table_and_constraints():
    assert ContentIndexState.__tablename__ == "content_index_states"
    constraints = {c.name for c in ContentIndexState.__table__.constraints if c.name}

    assert "uq_content_index_states_scope" in constraints
```

**Step 2: Run red test**

Run: `uv run pytest tests/test_content_source_subscription_models_unit.py -v`

Expected: FAIL because models do not exist.

**Step 3: Implement models**

Add `SourceItemUnit` and `ContentIndexState` in `content_orm.py`. Re-export them in `app/models/orm/__init__.py`.

**Step 4: Create Alembic migration**

Migration must create:

- `source_item_units`
- `content_index_states`
- indexes and unique constraints listed above
- `TIMESTAMP(timezone=True)` for server instants
- `JSON` fields with server default `{}` where appropriate

**Step 5: Run tests**

Run: `uv run pytest tests/test_content_source_subscription_models_unit.py -v`

Expected: PASS.

**Step 6: Checkpoint**

Run: `git diff -- app/models/content/content_orm.py app/models/orm/__init__.py alembic/versions tests/test_content_source_subscription_models_unit.py`

Expected: only model, migration, and model tests changed. Do not commit unless explicitly requested.

### Task 2: Add Reusable SWR Cache Service

**Files:**
- Create: `app/services/core/swr_cache.py`
- Test: `tests/test_swr_cache_unit.py`

**Step 1: Write failing SWR tests**

Cover these behaviors:

```python
@pytest.mark.asyncio
async def test_swr_cache_returns_fresh_without_refresh():
    cache = SwrCache()
    refresh_calls = []

    await cache.set("k", {"value": 1}, fresh_seconds=30, stale_seconds=300)
    value, state = await cache.get("k")

    assert value == {"value": 1}
    assert state == "fresh"


@pytest.mark.asyncio
async def test_swr_cache_returns_stale_and_dedupes_refresh(monkeypatch):
    cache = SwrCache(time_fn=lambda: 100.0)
    calls = []
    await cache.set("k", {"value": 1}, fresh_seconds=10, stale_seconds=300)

    monkeypatch.setattr(cache, "_time", lambda: 120.0)

    async def refresh():
        calls.append("refresh")
        return {"value": 2}

    first = await cache.get_or_refresh("k", refresh, fresh_seconds=10, stale_seconds=300)
    second = await cache.get_or_refresh("k", refresh, fresh_seconds=10, stale_seconds=300)

    assert first == {"value": 1}
    assert second == {"value": 1}
    assert calls == ["refresh"]
```

Also cover miss behavior and refresh exception behavior.

**Step 2: Run red test**

Run: `uv run pytest tests/test_swr_cache_unit.py -v`

Expected: FAIL because `SwrCache` does not exist.

**Step 3: Implement SWR cache**

Implement a small in-memory service:

```python
class SwrCache:
    async def get(self, key: str) -> tuple[Any | None, Literal["fresh", "stale", "miss"]]: ...
    async def set(self, key: str, value: Any, *, fresh_seconds: int, stale_seconds: int) -> None: ...
    async def get_or_refresh(self, key: str, refresh_fn: Callable[[], Awaitable[Any]], *, fresh_seconds: int, stale_seconds: int) -> Any: ...
```

Implementation details:

- Store `fresh_until`, `stale_until`, and `value`.
- Return deep copies like `cache_service`.
- Use an `asyncio.Lock` for store mutation.
- Keep `_refresh_tasks: dict[str, asyncio.Task]` for singleflight.
- Background refresh must catch exceptions and keep stale value.

**Step 4: Run tests**

Run: `uv run pytest tests/test_swr_cache_unit.py -v`

Expected: PASS.

### Task 3: Add Content Index Coordinator With Idempotent Scan Semantics

**Files:**
- Create: `app/services/content/content_index_coordinator.py`
- Test: `tests/test_content_index_coordinator_unit.py`

**Step 1: Write failing coordinator tests**

Test cases:

- Triggering the same scope while it is running does not start a concurrent scan.
- A trigger during a scan sets rerun and runs one more time after the current run finishes.
- Failed scan leaves prior state readable and does not run stale cleanup.
- Newer generation prevents older generation stale cleanup.

Use injected fake scanner functions and a fake state repository first. Keep DB integration for later tasks.

**Step 2: Run red test**

Run: `uv run pytest tests/test_content_index_coordinator_unit.py -v`

Expected: FAIL because the coordinator does not exist.

**Step 3: Implement coordinator skeleton**

Create:

```python
class ContentIndexCoordinator:
    async def trigger(self, scope: str, *, reason: str) -> None: ...
    async def run_now(self, scope: str, *, reason: str) -> dict[str, Any]: ...
```

Semantics:

- Per-scope `asyncio.Lock`.
- If `trigger()` sees scope running, mark rerun requested and return.
- `run_now()` loops while rerun requested.
- Each run calls a scanner registered for that scope.
- Scanner returns stats.
- Do not use request-scoped `AsyncSession` in background `trigger()`.

**Step 4: Run tests**

Run: `uv run pytest tests/test_content_index_coordinator_unit.py -v`

Expected: PASS.

### Task 4: Add DB Repository For Index State And Unit Upserts

**Files:**
- Create: `app/services/content/content_index_repository.py`
- Test: `tests/test_content_index_repository_unit.py`

**Step 1: Write failing repository tests**

Using `db_session`, test:

- `allocate_generation(scope)` creates state row and increments generation.
- `upsert_unit(...)` is idempotent for same `source_item_id + unit_index`.
- `mark_missing_units_inactive(...)` only marks rows inactive when current generation matches.
- `mark_missing_units_inactive(...)` skips cleanup for older generation.

**Step 2: Run red test**

Run: `uv run pytest tests/test_content_index_repository_unit.py -v`

Expected: FAIL because repository does not exist.

**Step 3: Implement repository**

Implement helpers:

```python
async def allocate_generation(db: AsyncSession, scope: str, reason: str) -> int: ...
async def finish_generation(db: AsyncSession, scope: str, generation: int, stats: dict) -> None: ...
async def fail_generation(db: AsyncSession, scope: str, generation: int, error: str) -> None: ...
async def upsert_source_item_unit(db: AsyncSession, *, source_item_id: int, unit_index: int, payload: dict, generation: int) -> SourceItemUnit: ...
async def cleanup_stale_units(db: AsyncSession, *, source_item_ids: list[int], generation: int) -> int: ...
```

Use PostgreSQL upsert for production. Keep tests compatible with the repository test DB setup already used in this project.

**Step 4: Run tests**

Run: `uv run pytest tests/test_content_index_repository_unit.py -v`

Expected: PASS.

### Task 5: Add EPUB Unit Index Builder

**Files:**
- Create: `app/services/content/epub_index_builder.py`
- Modify: `app/services/content/content_catalog_service.py`
- Test: `tests/test_epub_index_builder_unit.py`

**Step 1: Write failing builder tests**

Use fake provider articles to assert:

- TOC articles are skipped.
- Prose chapters get `progress_unit="sentence"` and correct `progress_total`.
- Image-heavy/fixed-layout chapters get `progress_unit="page"`.
- `source_id` uses `epub:{stable_book_id}:{article_index}`.
- Capabilities match `content_catalog_service.build_article_capabilities`.

**Step 2: Run red test**

Run: `uv run pytest tests/test_epub_index_builder_unit.py -v`

Expected: FAIL because builder does not exist.

**Step 3: Extract reusable unit-building logic**

Create a pure builder function:

```python
def build_epub_unit_index_entries(provider: EpubProvider, filename: str) -> list[dict[str, Any]]:
    ...
```

Reuse existing logic from `content_catalog_service._build_valid_epub_articles` instead of duplicating it. If needed, rename `_build_valid_epub_articles` to a public helper and update callers.

**Step 4: Run tests**

Run: `uv run pytest tests/test_epub_index_builder_unit.py tests/test_content_catalog_router_unit.py -v`

Expected: PASS.

### Task 6: Add Reading Indexer

**Files:**
- Create: `app/services/content/reading_content_indexer.py`
- Modify: `app/services/content/source_subscription_refresh.py`
- Test: `tests/test_reading_content_indexer_unit.py`

**Step 1: Write failing reading indexer tests**

Cover:

- Active reading `SourceItem` with a resolved EPUB filename creates unit rows.
- Remote reading item without completed download does not create units.
- Local book without materialized EPUB does not parse units and records index status `pending_materialization` or `not_ready`.
- Re-running the same scan updates existing units without duplicates.
- A changed fingerprint causes units to be rebuilt.

**Step 2: Run red test**

Run: `uv run pytest tests/test_reading_content_indexer_unit.py -v`

Expected: FAIL because indexer does not exist.

**Step 3: Implement reading indexer**

Implement:

```python
async def index_reading_content(db: AsyncSession, *, generation: int) -> dict[str, Any]: ...
```

Behavior:

- Query active `SourceItem` rows joined to reading `ContentSource` rows.
- Resolve `epub_filename` from `detail_json["epub_filename"]`, `detail_json["filename"]`, or `item.item_id` where valid.
- For remote reading items, require completed server_fs download before indexing units.
- For local convertible items, do not force conversion unless an `epub_filename` already exists.
- Use `EpubProvider.get_book_id(filename)` and `build_epub_unit_index_entries(...)` in `run_in_threadpool`.
- Persist `detail_json["indexed_epub_book_id"]`, `detail_json["epub_filename"]`, `detail_json["index_fingerprint"]`, `detail_json["index_status"]`, and `detail_json["indexed_at"]`.
- Upsert units through repository helpers.
- Cleanup stale units only after successful scope scan.

**Step 4: Run tests**

Run: `uv run pytest tests/test_reading_content_indexer_unit.py tests/test_source_subscription_service_shelf_sorting_unit.py -v`

Expected: PASS.

### Task 7: Add Built-In Visual Reading Source And Comic Indexer

**Files:**
- Modify: `app/models/content/source_subscription_schemas.py`
- Modify: `app/services/content/source_subscription_service.py`
- Create: `app/services/content/comic_content_indexer.py`
- Test: `tests/test_comic_content_indexer_unit.py`
- Test: `tests/test_source_subscriptions_router_unit.py`

**Step 1: Write failing tests**

Tests should assert:

- `list_user_subscriptions()` ensures built-in visual-reading source exists.
- Built-in visual-reading source cannot be unsubscribed.
- Comic indexer creates `SourceItem` rows and one unit per comic.
- Invalid comic archives create active/unreadable item metadata or inactive status according to existing catalog behavior.
- Re-running comic scan is idempotent.
- Trigger during scan does not duplicate rows.

**Step 2: Run red tests**

Run: `uv run pytest tests/test_comic_content_indexer_unit.py tests/test_source_subscriptions_router_unit.py -v`

Expected: FAIL because visual-reading source and comic indexer do not exist.

**Step 3: Extend built-in source definitions**

Add:

```python
BUILTIN_VISUAL_READING_SOURCE_ID = "builtin:visual-reading:local"
```

Add source definition:

```python
{
    "source_id": BUILTIN_VISUAL_READING_SOURCE_ID,
    "source_type": "visual-reading",
    "title": "Local Comic Library",
    "summary": "Auto-managed local ZIP/CBZ visual reading resources.",
}
```

If `DiscoverSourceType` must validate it, add `VISUAL_READING = "visual-reading"`.

**Step 4: Implement comic indexer**

Implement:

```python
async def index_comic_content(db: AsyncSession, *, generation: int) -> dict[str, Any]: ...
```

Behavior:

- Use `ComicProvider().list_books()` in threadpool.
- Upsert `SourceItem` rows under built-in visual-reading source.
- Preserve existing `item_id = manifest.item_id` content hash semantics.
- Store filename, format, page_count, cover_asset_path, metadata, fingerprint, and index status in `detail_json`.
- Upsert one `SourceItemUnit` row with `progress_unit="page"` and `progress_total=page_count` for readable comics.
- Keep unreadable/missing behavior aligned with current `visual_reading_library_service` output.
- Cleanup stale items/units only after successful scan.

**Step 5: Run tests**

Run: `uv run pytest tests/test_comic_content_indexer_unit.py tests/test_comic_library_repository_unit.py tests/test_source_subscriptions_router_unit.py -v`

Expected: PASS.

### Task 8: Add Audiobook Unit Indexer

**Files:**
- Create: `app/services/content/audiobook_content_indexer.py`
- Modify: `app/services/content/source_subscription_refresh.py`
- Test: `tests/test_audiobook_content_indexer_unit.py`
- Test: `tests/test_audiobook_provider.py`

**Step 1: Write failing tests**

Cover:

- Existing audiobook built-in source rows get unit rows per track.
- `progress_unit` is `time` or `track` according to chosen contract.
- Track title, track index, subtitle availability, and start/end times are stored in `detail_json`.
- Re-running scan is idempotent.

**Step 2: Run red tests**

Run: `uv run pytest tests/test_audiobook_content_indexer_unit.py -v`

Expected: FAIL because indexer does not exist.

**Step 3: Implement audiobook indexer**

Implement:

```python
async def index_audiobook_content(db: AsyncSession, *, generation: int) -> dict[str, Any]: ...
```

Behavior:

- Use existing `AudiobookProvider.list_audiobooks()` and `get_tracks()` in threadpool.
- Upsert units for active audiobook `SourceItem` rows.
- Preserve current player URL behavior.
- Store track metadata in `SourceItemUnit.detail_json`.

**Step 4: Run tests**

Run: `uv run pytest tests/test_audiobook_content_indexer_unit.py tests/test_audiobook_provider.py -v`

Expected: PASS.

### Task 9: Wire Indexer Into Startup, Periodic Scan, And Manual Refresh

**Files:**
- Modify: `app/config.py`
- Modify: `app/app_factory.py`
- Create: `app/api/routers/content_interfaces/content_index.py`
- Modify: `app/api/router.py`
- Test: `tests/test_content_index_router_unit.py`
- Test: `tests/test_app_factory_lifespan_unit.py` if existing patterns allow it

**Step 1: Add settings tests**

Add settings for:

```python
CONTENT_INDEX_STARTUP_PREWARM_ENABLED: bool = True
CONTENT_INDEX_SCAN_INTERVAL_SECONDS: int = 300
CONTENT_INDEX_STARTUP_DELAY_SECONDS: int = 3
```

Run: `uv run pytest tests/test_core_db_main_config_unit.py -v`

Expected: FAIL until settings exist.

**Step 2: Implement settings**

Add fields in `app/config.py`.

**Step 3: Register coordinator scopes**

Register scanner functions:

- `reading -> index_reading_content`
- `visual-reading -> index_comic_content`
- `audiobook -> index_audiobook_content`

**Step 4: Startup prewarm**

In `app/app_factory.py` lifespan:

- after discover prewarm setup, schedule content index prewarm task
- task sleeps `CONTENT_INDEX_STARTUP_DELAY_SECONDS`
- triggers `reading`, `visual-reading`, and `audiobook`
- do not block app startup

**Step 5: Periodic scan**

Add a background loop:

- sleep `CONTENT_INDEX_SCAN_INTERVAL_SECONDS`
- trigger all scopes
- catch exceptions and continue

**Step 6: Manual refresh endpoint**

Add:

```http
POST /api/content/index/refresh?scope=reading|visual-reading|audiobook|all
```

Return current state or trigger acknowledgement. Do not wait for full scan by default. Optionally support `wait=true` for tests/admin.

**Step 7: Run tests**

Run: `uv run pytest tests/test_content_index_router_unit.py tests/test_core_db_main_config_unit.py -v`

Expected: PASS.

### Task 10: Rewrite Catalog Endpoints To Read Index

**Files:**
- Modify: `app/api/routers/content_interfaces/content_catalog.py`
- Possibly create: `app/services/content/content_index_query_service.py`
- Test: `tests/test_content_catalog_router_unit.py`
- Test: `tests/test_epub_listing.py`

**Step 1: Write failing catalog tests**

Add tests asserting:

- EPUB catalog does not call `EpubProvider.list_books()`.
- Comic catalog does not call `ComicProvider.list_books()`.
- EPUB catalog returns only user-accessible indexed source items.
- Comic catalog includes progress and missing-file history from DB-compatible index output.
- Units endpoint returns `source_item_units` rows.

**Step 2: Run red tests**

Run: `uv run pytest tests/test_content_catalog_router_unit.py tests/test_epub_listing.py -v`

Expected: FAIL because endpoints still call providers.

**Step 3: Implement query service**

Create query helpers:

```python
async def list_indexed_epub_catalog(db, user_id) -> list[dict]: ...
async def list_indexed_comic_catalog(db, user_id) -> list[dict]: ...
async def list_indexed_units(db, user_id, source_type, item_id) -> dict: ...
```

Rules:

- EPUB access still respects `list_accessible_epub_filenames()` and local built-in subscriptions.
- Comic catalog reads built-in visual-reading source items.
- Units read active `SourceItemUnit` rows ordered by `unit_index`.
- If index is missing, trigger background index and return empty catalog or `404 index not ready` for units. Prefer empty catalog for catalog endpoints and clear 404 for direct units.

**Step 4: Replace provider calls**

Update `get_content_catalog`, `get_content_units`, and `get_content_units_with_status` to use index query service.

Keep provider parsing only for actual bundle/content fetch paths.

**Step 5: Run tests**

Run: `uv run pytest tests/test_content_catalog_router_unit.py tests/test_epub_listing.py -v`

Expected: PASS.

### Task 11: Rewrite Source Summary To Read Index

**Files:**
- Modify: `app/services/content/source_summary_service.py`
- Test: `tests/test_source_summary_service_unit.py`

**Step 1: Write failing source summary tests**

Add tests asserting:

- Visual-reading summary reads `SourceItem` rows, not `ComicProvider`.
- Reading summary uses indexed item data and download state.
- Audiobook summary uses indexed item data.
- Podcast summary remains podcast DB backed.

**Step 2: Run red tests**

Run: `uv run pytest tests/test_source_summary_service_unit.py -v`

Expected: FAIL because visual-reading still calls provider-backed service.

**Step 3: Implement DB-backed summary**

Update `_build_content_source_summary`:

- Query active subscriptions and source items.
- Include built-in visual-reading source.
- Remove call to `visual_reading_library_service.build_visual_reading_catalog()`.
- Preserve response shape `ContentSourceSummaryResponse`.

**Step 4: Run tests**

Run: `uv run pytest tests/test_source_summary_service_unit.py tests/test_source_subscriptions_router_unit.py -v`

Expected: PASS.

### Task 12: Rewrite Continue Items To Read Unit Index

**Files:**
- Modify: `app/services/content/continue_items_service.py`
- Test: `tests/test_continue_items_service_unit.py`
- Test: `tests/test_podcast_progress_scope_unit.py`

**Step 1: Write failing continue tests**

Add tests asserting:

- EPUB continue joins progress rows to `SourceItemUnit` by `source_id` and does not call `EpubProvider`.
- EPUB cursor continue uses unit index metadata.
- Comic continue joins progress rows to indexed comic unit and does not call `ComicProvider`.
- Audiobook continue joins cursor to indexed audiobook item/unit and does not call `AudiobookProvider.list_audiobooks()`.
- Podcast behavior remains unchanged.

**Step 2: Run red tests**

Run: `uv run pytest tests/test_continue_items_service_unit.py tests/test_podcast_progress_scope_unit.py -v`

Expected: FAIL because continue still uses providers.

**Step 3: Implement index-backed continue queries**

Refactor:

- `_build_epub_continue_items` reads `ContentProgress`, `ContentProgressCursor`, `SourceItemUnit`, and `SourceItem`.
- `_build_comic_continue_items` reads `ContentProgress`, `SourceItemUnit`, and `SourceItem`.
- `_build_audiobook_continue_item` reads `ContentProgressCursor` plus `SourceItem` and optionally `SourceItemUnit` track metadata.
- Remove `_book_maps`, `_get_epub_articles_for_continue`, `_comic_catalog_by_id`, and provider calls from continue path.

**Step 4: Run tests**

Run: `uv run pytest tests/test_continue_items_service_unit.py tests/test_podcast_progress_scope_unit.py -v`

Expected: PASS.

### Task 13: Rewrite Progress Metadata Resolution To Use Unit Index

**Files:**
- Modify: `app/services/content/content_progress_service.py`
- Test: `tests/test_content_progress_service_unit.py` or existing content progress tests

**Step 1: Write failing progress tests**

Add tests asserting:

- EPUB progress metadata is resolved from `SourceItemUnit` without calling `EpubProvider.get_articles()`.
- Comic progress metadata is resolved from `SourceItemUnit` without calling `ComicProvider.get_units()`.
- Missing unit returns a clear 404 or index-not-ready error.

**Step 2: Run red tests**

Run: `uv run pytest tests/test_content_progress_service_unit.py -v`

Expected: FAIL because provider parsing is still used.

**Step 3: Implement index-backed resolver**

Update `resolve_content_unit_progress_metadata`:

- Parse incoming source ID.
- Resolve item access with existing `source_subscription_service` rules.
- Query `SourceItemUnit` by canonical `source_id` or by item + unit index.
- Return `progress_unit`, `progress_total`, and title from unit row.
- If unit missing, trigger background index for scope and return a clear error.

**Step 4: Run tests**

Run: `uv run pytest tests/test_content_progress_service_unit.py -v`

Expected: PASS.

### Task 14: Apply SWR To Continue And Source Summary

**Files:**
- Modify: `app/api/routers/content_interfaces/content_continue.py`
- Modify: `app/services/content/source_summary_service.py`
- Test: `tests/test_content_continue_router_unit.py`
- Test: `tests/test_source_summary_service_unit.py`

**Step 1: Write failing SWR integration tests**

Tests should assert:

- Fresh response returns cached value.
- Stale response returns immediately and schedules refresh.
- Refresh uses a new DB session, not request session.
- In-flight refresh is deduped.
- Miss waits for build once.

**Step 2: Run red tests**

Run: `uv run pytest tests/test_content_continue_router_unit.py tests/test_source_summary_service_unit.py -v`

Expected: FAIL because endpoints use simple TTL cache.

**Step 3: Implement SWR integration**

Use `swr_cache.get_or_refresh` with keys that include:

- user ID
- content version
- limit or preview limit

Fresh/stale settings:

- `continue`: fresh 30s, stale 15m
- `source-summary`: fresh 30s, stale 15m

Background refresh functions must open `AsyncSessionLocal()` inside the task.

**Step 4: Run tests**

Run: `uv run pytest tests/test_content_continue_router_unit.py tests/test_source_summary_service_unit.py -v`

Expected: PASS.

### Task 15: Remove Provider Calls From Nav-Facing Paths With Guard Tests

**Files:**
- Create: `tests/test_nav_request_paths_no_provider_scan_unit.py`
- Possibly modify services from Tasks 10-14

**Step 1: Write guard tests**

Patch provider methods to raise:

```python
def boom(*args, **kwargs):
    raise AssertionError("provider scan must not run in nav request path")
```

Guard endpoints/services:

- `/api/content/continue`
- `/api/content/source-summary`
- `/api/content/catalog/epub`
- `/api/content/catalog/comic`
- `/api/content/units/epub/{item_id}`
- `/api/content/units/comic/{item_id}`

**Step 2: Run guard tests**

Run: `uv run pytest tests/test_nav_request_paths_no_provider_scan_unit.py -v`

Expected: PASS after previous tasks.

### Task 16: Backfill And Operational Reindex Behavior

**Files:**
- Create: `scripts/rebuild_content_index.py`
- Test: `tests/test_rebuild_content_index_script_unit.py` if script testing pattern exists
- Docs: update `docs/playbooks/content-source-subscriptions-v1.md` or `docs/playbooks/content-protocol-epub.md` if stable contract changes need recording

**Step 1: Add rebuild script**

Create a script that runs all scopes:

```powershell
uv run python scripts/rebuild_content_index.py --scope all
```

Options:

- `--scope reading|visual-reading|audiobook|all`
- `--wait`
- `--yes` if destructive cleanup is ever added

**Step 2: Script behavior**

- Opens its own DB session.
- Calls coordinator `run_now` for selected scopes.
- Prints stats.
- Exits non-zero if any scope fails.

**Step 3: Documentation**

Record stable behavior:

- File parsing belongs to indexer, not nav request paths.
- `source_items` is item-level index.
- `source_item_units` is unit-level index.
- Scan idempotency and rerun semantics.
- Manual rebuild command.

### Task 17: Full Verification

**Files:**
- No new files expected.

**Step 1: Backend targeted verification**

Run:

```powershell
uv run pytest tests/test_content_source_subscription_models_unit.py tests/test_swr_cache_unit.py tests/test_content_index_coordinator_unit.py tests/test_content_index_repository_unit.py tests/test_epub_index_builder_unit.py tests/test_reading_content_indexer_unit.py tests/test_comic_content_indexer_unit.py tests/test_audiobook_content_indexer_unit.py tests/test_content_catalog_router_unit.py tests/test_source_summary_service_unit.py tests/test_continue_items_service_unit.py tests/test_nav_request_paths_no_provider_scan_unit.py -v
```

Expected: PASS.

**Step 2: Broader backend verification**

Run:

```powershell
uv run pytest tests --ignore=tests/e2e
```

Expected: PASS or only known unrelated failures documented with exact output.

**Step 3: Frontend type/API compatibility**

If response schemas changed or OpenAPI models changed, run:

```powershell
pnpm turbo gen:types
pnpm --filter @lumoralingo/web typecheck
```

Expected: PASS.

**Step 4: Manual performance verification**

With dev backend and web running:

- Open `/nav` after idle period.
- Confirm `/api/content/continue` and `/api/content/source-summary` no longer wait on filesystem parsing.
- Trigger `POST /api/content/index/refresh?scope=all` while a scan is running.
- Confirm no duplicate rows and no request waits for scan completion.
- Capture HAR showing nav-facing endpoints return from DB/SWR path.

## Risk Register

### Risk: Existing Progress Rows Reference Old Source IDs

Mitigation:

- Preserve `epub:{stable_book_id}:{chapter_index}` and `comic:{stable_comic_id}:0` source IDs.
- Do not generate IDs from filename or mtime.
- Add tests with existing progress rows before switching continue/progress queries.

### Risk: Scan Failure Clears Good Data

Mitigation:

- Stale cleanup only after successful scan.
- Cleanup only when current generation equals scan generation.
- Failed scan updates index state error but leaves active rows untouched.

### Risk: Scan Triggered While Already Running

Mitigation:

- Per-scope lock.
- `rerun_requested` flag.
- Current run completes; exactly one follow-up run starts.
- Upserts are idempotent even if a second process scans concurrently.

### Risk: Startup Prewarm Competes With User Requests

Mitigation:

- Startup does not wait for prewarm.
- Nav reads old index and SWR stale data.
- Threadpool work remains outside event loop.

### Risk: Local Convertible Books Are Expensive To Materialize

Mitigation:

- Indexer should not force MOBI/AZW/AZW3 conversion unless product explicitly wants proactive conversion.
- Units are indexed only after `epub_filename` exists.
- Source item remains visible with `derivable`/`needs_tool` state.

### Risk: Source Summary Counts Differ During Transition

Mitigation:

- Build visual-reading source index before switching summary path.
- Keep tests for counts/previews per collection.
- During migration, startup prewarm populates built-in source rows.

## Suggested Execution Order

1. DB models and migration.
2. SWR cache service.
3. Index coordinator and repository.
4. EPUB unit builder and reading indexer.
5. Visual-reading source and comic indexer.
6. Audiobook indexer.
7. Startup/periodic/manual refresh wiring.
8. Catalog path rewrite.
9. Source summary rewrite.
10. Continue rewrite.
11. Progress metadata rewrite.
12. SWR integration.
13. Guard tests and verification.

This order keeps each step independently testable and avoids switching request paths before the index exists.

## Acceptance Criteria

- `/api/content/continue` does not call `EpubProvider`, `ComicProvider`, or `AudiobookProvider` catalog/list methods.
- `/api/content/source-summary` does not call provider scanning methods.
- `/api/content/catalog/epub` and `/api/content/catalog/comic` do not scan filesystem on request.
- Scan rerun during an active scan is coalesced into one follow-up run.
- Failed scans keep previous index rows active.
- Repeated scans create no duplicate `source_items` or `source_item_units` rows.
- Existing source ID formats remain compatible with progress rows.
- Stale SWR responses return immediately and refresh in background.
- Full targeted backend test suite passes.
