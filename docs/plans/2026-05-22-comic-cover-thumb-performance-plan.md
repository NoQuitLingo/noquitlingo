# Comic Cover Thumbnail Performance Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make authenticated comic `cover-thumb` asset requests serve from the indexed thumbnail cache without scanning or decoding the full local comic library on each image request.

**Architecture:** Add a fast path for `path=cover-thumb` in the comic branch of `/api/content/asset`. The fast path reads the active indexed `SourceItem.detail_json.cover.thumbnail_asset_key` and serves the cached WebP thumbnail directly; only if the index or cached thumbnail is missing should the route fall back to the existing `ComicProvider` path.

**Tech Stack:** FastAPI, SQLAlchemy async sessions, existing `SourceItem`/`ContentSource` content index tables, existing `comic_cover_service.get_comic_cover_thumbnail_asset`, pytest/pytest-asyncio.

---

## Context

The slow request is:

```text
GET /api/content/asset?source_id=comic:<item_id>:0&path=cover-thumb&v=<version>&token=<access-token>
```

Current slow path:

- `app/api/routers/content_interfaces/content_bundle.py:210` creates `ComicProvider` and calls `resolve_item_reference` before checking whether this is a thumbnail.
- `app/services/content_providers/comic/library_repository.py:135` resolves hash ids by calling `list_books()`.
- `list_books()` scans every ZIP/CBZ under the comic library and builds catalog metadata.
- `get_manifest()` computes the comic id by reading the archive bytes, and `build_comic_manifest()` reads ZIP entries/page dimensions.
- `provider.get_cover_thumbnail()` calls `get_or_create_comic_cover_thumbnail_asset()`, which regenerates cover metadata before reading the cached thumbnail.

Measured evidence from local repro:

- Backend `/readyz`: about `5ms`.
- Direct authenticated thumbnail for the small comic in the user request: about `0.5-0.9s` after warmup.
- Direct authenticated thumbnail for a large local comic: `17.85s` on cold path.
- Local comic library includes a `190MB` archive with about `6043` pages, so resolving one small comic by hash can be delayed by scanning the large archive too.

## Design

Use the persistent content index as the source of truth for comic thumbnail assets:

- Query active `SourceItem` rows joined to the built-in visual reading source (`builtin:visual-reading:local`).
- Match `SourceItem.item_id == parsed.item_id`.
- Read `detail_json["cover"]` and pass it to `get_comic_cover_thumbnail_asset()`.
- Return cached bytes if present.
- If the indexed item, cover metadata, or cache file is missing, fall back to the existing provider path for compatibility.
- Run the synchronous cached thumbnail read off the event loop.

This is intentionally narrower than a provider-wide refactor. It fixes the observed request without changing page image lookup, manifest building, source ids, or comic catalog indexing.

The fast path remains authenticated-but-library-global, matching current comic asset behavior. It does not add a per-user subscription check. Because the content index is treated as the shelf/catalog authority, a cached thumbnail for an active indexed row can be served briefly after the backing archive is removed but before the index refresh marks it stale. This is acceptable for thumbnails and avoids reintroducing a full provider scan before the fast path.

## Non-Goals

- Do not change comic source id format.
- Do not remove the existing `ComicProvider` fallback.
- Do not add support for new archive formats.
- Do not persist per-page archive entry maps in this change.
- Do not modify frontend asset URL generation unless tests reveal it is required.

## Approach Options Considered

### Option A: Indexed Thumbnail Fast Path (Recommended)

Add a route-level/service-level fast path for `cover-thumb` that reads the cached thumbnail from `SourceItem.detail_json.cover`.

Pros:

- Smallest correct change.
- Directly addresses the slow request.
- Reuses existing indexer and thumbnail cache contracts.
- Preserves fallback behavior when index/cache is absent.

Cons:

- Page image requests can still use the old provider path.
- First startup before index prewarm finishes may still fall back to slow behavior.

### Option B: Repository-Level Hash Lookup Cache

Persist or memoize `item_id -> filename` inside `ComicLibraryRepository`.

Pros:

- Helps all comic asset requests, not just thumbnails.

Cons:

- More moving parts around invalidation, file renames, mtime changes, and startup state.
- Does not by itself avoid thumbnail regeneration when cache exists.

### Option C: Persist Full Page Manifest in Content Index

Store page asset path to archive entry mapping in index JSON and serve pages without manifest reads.

Pros:

- Strongest long-term performance story for large comic readers.

Cons:

- Larger schema/JSON payload implications, especially for thousands of pages.
- Broader behavior change than needed for this reported request.

## Task 1: Add Indexed Comic Thumbnail Asset Service

**Files:**

- Create: `app/services/content/comic_asset_service.py`
- Test: `tests/test_comic_asset_service_unit.py`

**Step 1: Write failing service tests**

Create tests covering:

```python
@pytest.mark.asyncio
async def test_get_indexed_comic_cover_thumbnail_asset_reads_cached_cover(
    db_session,
    monkeypatch,
    tmp_path,
):
    # Seed ContentSource(source_id="builtin:visual-reading:local")
    # Seed SourceItem(item_id="comic-id", status="active", detail_json={"cover": {...}})
    # Write tmp cache file at cover_cache / thumbnail_asset_key
    # Assert returned bytes and mime match cached asset.
```

```python
@pytest.mark.asyncio
async def test_get_indexed_comic_cover_thumbnail_asset_returns_none_for_missing_cache(
    db_session,
    monkeypatch,
    tmp_path,
):
    # Seed active item with cover metadata pointing at a missing thumbnail.
    # Assert result is None.
```

```python
@pytest.mark.asyncio
async def test_get_indexed_comic_cover_thumbnail_asset_ignores_inactive_items(
    db_session,
    monkeypatch,
    tmp_path,
):
    # Seed SourceItem(status="inactive").
    # Assert result is None.
```

Use the existing test seed style from `tests/test_content_catalog_router_unit.py::_seed_indexed_comic`.

**Step 2: Run tests to verify failure**

Run:

```powershell
uv run pytest tests/test_comic_asset_service_unit.py -v
```

Expected: tests fail because `app.services.content.comic_asset_service` does not exist.

**Step 3: Implement minimal service**

Implement:

```python
from __future__ import annotations

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.orm import ContentSource, SourceItem
from app.services.content.comic_cover_service import get_comic_cover_thumbnail_asset
from app.services.content.comic_content_indexer import BUILTIN_VISUAL_READING_SOURCE_ID


async def get_indexed_comic_cover_thumbnail_asset(
    db: AsyncSession,
    *,
    item_id: str,
) -> tuple[bytes, str] | None:
    result = await db.execute(
        select(SourceItem)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(ContentSource.source_id == BUILTIN_VISUAL_READING_SOURCE_ID)
        .where(ContentSource.status == "active")
        .where(SourceItem.item_id == item_id)
        .where(SourceItem.status == "active")
        .limit(1)
    )
    item = result.scalar_one_or_none()
    if item is None:
        return None

    detail = item.detail_json if isinstance(item.detail_json, dict) else {}
    cover_metadata = detail.get("cover") if isinstance(detail.get("cover"), dict) else None
    return await run_in_threadpool(get_comic_cover_thumbnail_asset, cover_metadata)
```

Keep this service DB/index-only. Do not import `ComicProvider` here.

**Step 4: Run service tests**

Run:

```powershell
uv run pytest tests/test_comic_asset_service_unit.py -v
```

Expected: all new service tests pass.

## Task 2: Use Fast Path in `/api/content/asset`

**Files:**

- Modify: `app/api/routers/content_interfaces/content_bundle.py:198-243`
- Test: `tests/test_content_bundle_router_unit.py`

**Step 1: Write failing router test**

Add a test near existing comic asset tests:

```python
@pytest.mark.asyncio
async def test_get_content_asset_serves_indexed_comic_cover_thumb_without_provider_scan(monkeypatch):
    async def _indexed_thumb(_db, *, item_id):
        assert item_id == "comic-id"
        return b"indexed-thumb", "image/webp"

    class _Provider:
        def __init__(self):
            raise AssertionError("ComicProvider must not be used for indexed cover-thumb")

    monkeypatch.setattr(router, "get_indexed_comic_cover_thumbnail_asset", _indexed_thumb)
    monkeypatch.setattr(router, "ComicProvider", _Provider)

    response = await router.get_content_asset(
        "comic:comic-id:0", "cover-thumb", user_id="u1", db=object()
    )

    assert response.body == b"indexed-thumb"
    assert response.media_type == "image/webp"
    assert response.headers["cache-control"] == "private, max-age=31536000, immutable"
```

Also add a fallback preservation test if existing coverage is not enough:

```python
@pytest.mark.asyncio
async def test_get_content_asset_falls_back_for_missing_indexed_comic_cover_thumb(monkeypatch):
    async def _indexed_thumb(_db, *, item_id):
        return None

    class _Provider:
        def resolve_item_reference(self, item_reference):
            return "comic.cbz" if item_reference == "comic-id" else None

        def get_cover_thumbnail(self, filename):
            assert filename == "comic.cbz"
            return b"fallback-thumb", "image/webp"

    monkeypatch.setattr(router, "get_indexed_comic_cover_thumbnail_asset", _indexed_thumb)
    monkeypatch.setattr(router, "ComicProvider", _Provider)

    response = await router.get_content_asset(
        "comic:comic-id:0", "cover-thumb", user_id="u1", db=object()
    )

    assert response.body == b"fallback-thumb"
```

Update existing comic route tests that pass `db=object()` and rely on the provider fallback, including `test_get_content_asset_supports_comic`, `test_get_content_asset_runs_comic_provider_work_off_event_loop`, and `test_get_content_asset_serves_comic_cover_thumb`, to monkeypatch `get_indexed_comic_cover_thumbnail_asset` to return `None`. Otherwise those tests will accidentally exercise the new DB helper with a non-DB object.

**Step 2: Run tests to verify failure**

Run:

```powershell
uv run pytest tests/test_content_bundle_router_unit.py::test_get_content_asset_serves_indexed_comic_cover_thumb_without_provider_scan -v
```

Expected: fails because the route still instantiates `ComicProvider` before trying any indexed fast path.

**Step 3: Implement route fast path**

Update the comic branch before `provider = ComicProvider()`:

```python
from app.services.content.comic_asset_service import (
    get_indexed_comic_cover_thumbnail_asset,
)
```

Then inside `if parsed.source_type == SourceType.COMIC.value:`:

```python
if path == "cover-thumb":
    indexed_result = await get_indexed_comic_cover_thumbnail_asset(
        db,
        item_id=parsed.item_id,
    )
    if indexed_result is not None:
        image_data, content_type = indexed_result
        return Response(
            content=image_data,
            media_type=content_type,
            headers={"Cache-Control": _comic_asset_cache_control(path)},
        )

provider = ComicProvider()
```

Do not remove the existing provider fallback block.

**Step 4: Run router tests**

Run:

```powershell
uv run pytest tests/test_content_bundle_router_unit.py::test_get_content_asset_serves_indexed_comic_cover_thumb_without_provider_scan -v
uv run pytest tests/test_content_bundle_router_unit.py::test_get_content_asset_serves_comic_cover_thumb -v
```

Expected: both pass.

**Step 5: Confirm fallback still runs provider work off the event loop**

Keep or extend `test_get_content_asset_runs_comic_provider_work_off_event_loop` so the indexed helper returns `None`, then assert `resolve_item_reference` and `get_cover_thumbnail` still run on worker threads. This preserves the current blocking-work boundary for fallback behavior.

## Task 3: Verify Existing Comic Catalog/Index Contracts

**Files:**

- No production code changes unless tests reveal a contract mismatch.
- Test: `tests/test_comic_content_indexer_unit.py`
- Test: `tests/test_content_catalog_router_unit.py`

**Step 1: Run focused index/catalog tests**

Run:

```powershell
uv run pytest tests/test_comic_content_indexer_unit.py tests/test_content_catalog_router_unit.py::test_get_content_catalog_and_units_supports_comic -v
```

Expected: pass. These verify the indexer still stores comic cover metadata and catalog/unit endpoints still read indexed comic rows.

**Step 2: If tests fail because cover metadata is absent**

Only then update `app/services/content/comic_content_indexer.py` to keep the existing `detail_json["cover"] = dict(cover_metadata)` contract intact. Do not invent a new metadata shape.

## Task 4: Manual Performance Verification

**Files:**

- No source changes.

**Step 1: Restart backend if necessary**

If the dev backend has stale imports, restart it with the normal project command:

```powershell
pnpm turbo dev --filter=@lumoralingo/backend
```

**Step 2: Ensure content index has run**

The normal startup prewarm should index `visual-reading`. If needed, trigger the existing content index refresh endpoint or script used by this repo; do not add a new maintenance command for this fix.

**Step 3: Time the reported request**

Use a fresh access token and time backend direct and Vite proxy URLs:

```powershell
$body = '{"email":"admin@test.com","password":"111admin@test.com"}'
$r = Invoke-RestMethod -Uri "http://127.0.0.1:8000/api/auth/login" -Method Post -ContentType "application/json" -Body $body
$u = "http://127.0.0.1:8000/api/content/asset?source_id=comic%3A0000c627c37ebcee%3A0&path=cover-thumb&v=f320743f3559a70d&token=$($r.access_token)"
curl.exe -sS -o NUL -w "%{http_code} %{size_download} %{time_total}`n" $u
```

Expected after fix: no whole-library scan for indexed cached thumbnails. The request should be dominated by DB lookup + reading the cached WebP, not by ZIP manifest construction. On the local repro this should be far below the previous multi-second cold path for large libraries.

## Task 5: Final Verification Gate

Run focused tests first:

```powershell
uv run pytest tests/test_comic_asset_service_unit.py tests/test_content_bundle_router_unit.py::test_get_content_asset_serves_indexed_comic_cover_thumb_without_provider_scan tests/test_content_bundle_router_unit.py::test_get_content_asset_serves_comic_cover_thumb tests/test_comic_content_indexer_unit.py -v
```

If the focused gate passes and time allows, run the backend fast subset relevant to content routes:

```powershell
uv run pytest tests/test_content_bundle_router_unit.py tests/test_content_catalog_router_unit.py tests/test_comic_content_indexer_unit.py -v
```

Expected: all selected tests pass.

## Rollback Plan

If the fast path causes incorrect thumbnail serving or auth/access regressions:

- Remove the import and fast-path call from `content_bundle.py`.
- Remove `app/services/content/comic_asset_service.py` and its tests.
- Existing provider fallback behavior remains the previous behavior.

## Review Checklist

- The route checks indexed cached `cover-thumb` before constructing `ComicProvider`.
- The fast path only serves active indexed visual-reading comic items.
- Missing index/cache falls back to existing behavior.
- Cached thumbnail bytes come from `get_comic_cover_thumbnail_asset()` rather than duplicating path safety logic.
- Cached thumbnail file reads happen off the event loop.
- Existing provider-fallback tests explicitly mock the indexed fast path to `None` when passing fake DB objects.
- The stale-index tradeoff is intentional for thumbnails and does not add a provider scan before the fast path.
- No frontend URL format changes are required.
- No provider-wide or manifest-schema refactor is included in this change.
