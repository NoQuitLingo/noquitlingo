"""A slow cached cover must not occupy the Local-Only business writer."""

import asyncio
import threading

import pytest
from fastapi import HTTPException
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.routers.content_interfaces import content_bundle
from app.core.db import Base
from app.db.pragmas import build_engine_pool_options, install_sqlite_pragmas
from app.models.content.library_entry_orm import LibraryEntry
from app.models.orm import ContentSource, SourceItem


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "source_type,missing",
    [
        ("comic", False),
        (content_bundle.LOCAL_BOOK_SOURCE_TYPE, False),
        (content_bundle.LOCAL_BOOK_SOURCE_TYPE, True),
    ],
)
async def test_cached_cover_releases_real_sqlite_before_file_read(
    tmp_path, monkeypatch, source_type, missing
):
    url = f"sqlite+aiosqlite:///{(tmp_path / 'business.sqlite').as_posix()}"
    engine = create_async_engine(url, **build_engine_pool_options(url))
    install_sqlite_pragmas(engine, database_url=url)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    entered = asyncio.Event()
    release = threading.Event()
    loop = asyncio.get_running_loop()
    event_loop_thread = threading.get_ident()
    cover = tmp_path / "cover.webp"
    cover.write_bytes(b"retained-comic-cover")

    def slow_file_read(metadata):
        assert threading.get_ident() != event_loop_thread
        assert metadata == {"thumbnail_asset_key": "comic/fixture/v1-thumb.webp"}
        loop.call_soon_threadsafe(entered.set)
        assert release.wait(5), "test must release its owned file reader"
        if missing:
            return None
        return cover.read_bytes(), "image/webp"

    monkeypatch.setattr(
        content_bundle, "get_comic_cover_thumbnail_asset", slow_file_read
    )

    def read_local_book_cover(item_id, path, *, cover_metadata):
        assert item_id == "fixture"
        assert path == "cover-thumb"
        return slow_file_read(cover_metadata)

    monkeypatch.setattr(
        content_bundle, "get_local_book_cover_asset", read_local_book_cover
    )
    task = None
    try:
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        async with sessions() as seed:
            source = ContentSource(
                source_id="builtin:visual-reading:local"
                if source_type == "comic"
                else "builtin:reading:local",
                source_type="visual-reading" if source_type == "comic" else "reading",
                title="Fixture",
                status="active",
                detail_json={},
            )
            seed.add(source)
            await seed.flush()
            seed.add(
                SourceItem(
                    source_db_id=source.id,
                    item_id="fixture",
                    item_type="comic_book" if source_type == "comic" else "book",
                    title="Fixture",
                    status="active",
                    detail_json={
                        "cover": {"thumbnail_asset_key": "comic/fixture/v1-thumb.webp"},
                        "local_book_id": "fixture",
                        "source_format": "epub",
                    },
                )
            )
            await seed.flush()
            item = await seed.scalar(select(SourceItem))
            seed.add(LibraryEntry(user_id="fixture-user", source_item_id=item.id))
            await seed.commit()
        async with sessions() as request_db:
            task = asyncio.create_task(
                content_bundle.get_content_asset(
                    f"{source_type}:fixture:0",
                    "cover-thumb",
                    user_id="fixture-user",
                    db=request_db,
                )
            )
            await asyncio.wait_for(entered.wait(), timeout=3)
            try:
                async with sessions() as unrelated:
                    assert (
                        await asyncio.wait_for(
                            unrelated.scalar(text("SELECT 1")), timeout=1
                        )
                        == 1
                    )
                assert not request_db.in_transaction()
            finally:
                release.set()
                if missing:
                    with pytest.raises(HTTPException) as error:
                        await task
                    assert error.value.status_code == 404
                else:
                    response = await task
                    assert response.body == b"retained-comic-cover"
                    assert response.media_type == "image/webp"
    finally:
        release.set()
        if task and not task.done():
            await task
        await engine.dispose()
