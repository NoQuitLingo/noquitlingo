import threading
from types import SimpleNamespace

import pytest

from app.models.orm import ContentSource, SourceItem


async def _seed_indexed_comic(
    db_session,
    *,
    item_id: str = "comic-id",
    source_id: str = "builtin:visual-reading:local",
    source_status: str = "active",
    item_status: str = "active",
    cover_metadata: dict | None = None,
):
    source = ContentSource(
        source_id=source_id,
        source_type="visual-reading",
        title="Local Comic Library",
        detail_json={"provider": "builtin_local"},
        status=source_status,
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id=item_id,
        title="Comic",
        item_type="comic_book",
        status=item_status,
        detail_json={"cover": cover_metadata or {}},
    )
    db_session.add(item)
    await db_session.flush()
    return item


@pytest.mark.asyncio
async def test_get_indexed_comic_cover_thumbnail_asset_reads_cached_cover(
    db_session,
    monkeypatch,
    tmp_path,
):
    from app.services.content.comic import comic_cover_service
    from app.services.content.comic.comic_asset_service import (
        get_indexed_comic_cover_thumbnail_asset,
    )

    cache_root = tmp_path / "covers"
    asset_path = cache_root / "comic" / "comic-id" / "v1-thumb.webp"
    asset_path.parent.mkdir(parents=True)
    asset_path.write_bytes(b"cached-thumb")
    monkeypatch.setattr(
        comic_cover_service,
        "content_paths",
        SimpleNamespace(cover_cache=cache_root),
    )
    await _seed_indexed_comic(
        db_session,
        cover_metadata={
            "thumbnail_asset_key": "comic/comic-id/v1-thumb.webp",
            "thumbnail_mime": "image/webp",
            "version": "v1",
        },
    )

    result = await get_indexed_comic_cover_thumbnail_asset(
        db_session,
        item_id="comic-id",
    )

    assert result == (b"cached-thumb", "image/webp")


@pytest.mark.asyncio
async def test_get_indexed_comic_cover_thumbnail_asset_returns_none_for_missing_cache(
    db_session,
    monkeypatch,
    tmp_path,
):
    from app.services.content.comic import comic_cover_service
    from app.services.content.comic.comic_asset_service import (
        get_indexed_comic_cover_thumbnail_asset,
    )

    cache_root = tmp_path / "covers"
    cache_root.mkdir()
    monkeypatch.setattr(
        comic_cover_service,
        "content_paths",
        SimpleNamespace(cover_cache=cache_root),
    )
    await _seed_indexed_comic(
        db_session,
        cover_metadata={
            "thumbnail_asset_key": "comic/comic-id/missing-thumb.webp",
            "thumbnail_mime": "image/webp",
        },
    )

    result = await get_indexed_comic_cover_thumbnail_asset(
        db_session,
        item_id="comic-id",
    )

    assert result is None


@pytest.mark.asyncio
async def test_get_indexed_comic_cover_thumbnail_asset_ignores_inactive_items(
    db_session,
    monkeypatch,
    tmp_path,
):
    from app.services.content.comic import comic_cover_service
    from app.services.content.comic.comic_asset_service import (
        get_indexed_comic_cover_thumbnail_asset,
    )

    cache_root = tmp_path / "covers"
    asset_path = cache_root / "comic" / "comic-id" / "v1-thumb.webp"
    asset_path.parent.mkdir(parents=True)
    asset_path.write_bytes(b"cached-thumb")
    monkeypatch.setattr(
        comic_cover_service,
        "content_paths",
        SimpleNamespace(cover_cache=cache_root),
    )
    await _seed_indexed_comic(
        db_session,
        item_status="inactive",
        cover_metadata={
            "thumbnail_asset_key": "comic/comic-id/v1-thumb.webp",
            "thumbnail_mime": "image/webp",
        },
    )

    result = await get_indexed_comic_cover_thumbnail_asset(
        db_session,
        item_id="comic-id",
    )

    assert result is None


@pytest.mark.asyncio
async def test_get_indexed_comic_cover_thumbnail_asset_ignores_inactive_sources(
    db_session,
    monkeypatch,
    tmp_path,
):
    from app.services.content.comic import comic_cover_service
    from app.services.content.comic.comic_asset_service import (
        get_indexed_comic_cover_thumbnail_asset,
    )

    cache_root = tmp_path / "covers"
    asset_path = cache_root / "comic" / "comic-id" / "v1-thumb.webp"
    asset_path.parent.mkdir(parents=True)
    asset_path.write_bytes(b"cached-thumb")
    monkeypatch.setattr(
        comic_cover_service,
        "content_paths",
        SimpleNamespace(cover_cache=cache_root),
    )
    await _seed_indexed_comic(
        db_session,
        source_status="inactive",
        cover_metadata={
            "thumbnail_asset_key": "comic/comic-id/v1-thumb.webp",
            "thumbnail_mime": "image/webp",
        },
    )

    result = await get_indexed_comic_cover_thumbnail_asset(
        db_session,
        item_id="comic-id",
    )

    assert result is None


@pytest.mark.asyncio
async def test_get_indexed_comic_cover_thumbnail_asset_reads_cache_off_event_loop(
    db_session,
    monkeypatch,
):
    from app.services.content.comic import comic_asset_service

    event_loop_thread_id = threading.get_ident()
    reader_thread_ids: list[int] = []

    def _fake_cached_reader(cover_metadata):
        reader_thread_ids.append(threading.get_ident())
        assert cover_metadata == {"thumbnail_asset_key": "comic/comic-id/v1-thumb.webp"}
        return b"cached-thumb", "image/webp"

    monkeypatch.setattr(
        comic_asset_service,
        "get_comic_cover_thumbnail_asset",
        _fake_cached_reader,
    )
    await _seed_indexed_comic(
        db_session,
        cover_metadata={"thumbnail_asset_key": "comic/comic-id/v1-thumb.webp"},
    )

    result = await comic_asset_service.get_indexed_comic_cover_thumbnail_asset(
        db_session,
        item_id="comic-id",
    )

    assert result == (b"cached-thumb", "image/webp")
    assert reader_thread_ids
    assert all(thread_id != event_loop_thread_id for thread_id in reader_thread_ids)
