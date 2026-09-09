"""A slow cached cover must not occupy the Local-Only business writer."""

import asyncio
import threading

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.routers.content_interfaces import content_bundle
from app.core.db import Base
from app.db.pragmas import build_engine_pool_options, install_sqlite_pragmas
from app.models.orm import ContentSource, SourceItem


@pytest.mark.asyncio
async def test_cached_comic_cover_releases_real_sqlite_before_file_read(
    tmp_path, monkeypatch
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
        return cover.read_bytes(), "image/webp"

    monkeypatch.setattr(
        content_bundle, "get_comic_cover_thumbnail_asset", slow_file_read
    )
    task = None
    try:
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        async with sessions() as seed:
            source = ContentSource(
                source_id="builtin:visual-reading:local",
                source_type="visual-reading",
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
                    item_type="comic_book",
                    title="Fixture",
                    status="active",
                    detail_json={
                        "cover": {"thumbnail_asset_key": "comic/fixture/v1-thumb.webp"}
                    },
                )
            )
            await seed.commit()
        async with sessions() as request_db:
            task = asyncio.create_task(
                content_bundle.get_content_asset(
                    "comic:fixture:0",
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
                response = await task
            assert response.body == b"retained-comic-cover"
            assert response.media_type == "image/webp"
    finally:
        release.set()
        if task and not task.done():
            await task
        await engine.dispose()
