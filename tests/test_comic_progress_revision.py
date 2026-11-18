import hashlib
import os
import asyncio

import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.routers.content_interfaces import content_progress as router
from app.models.content.content_schemas import ContentAnchor, ContentProgressRequest
from app.models.orm import ContentProgress, ContentSource, SourceItem, SourceItemUnit
from app.models.content.library_entry_orm import LibraryEntry
from app.core.db import Base
from app.db.pragmas import install_sqlite_pragmas
from app.services.content.comic import comic_revision_service
from app.services.content.comic.comic_asset_service import (
    lock_indexed_comic_publication,
)
from app.services.content_providers.comic.provider import ComicProvider
from app.services.core.observability import ApplicationError
from tests.helpers.comic_fixtures import write_comic_zip_fixture

SOURCE_ID = "comic:stable:0"


@pytest.fixture
async def db_session(tmp_path):
    # These contracts exercise real commit/rollback/reopen. The global fixture's
    # externally owned rollback transaction would erase seeded rows on rollback.
    url = f"sqlite+aiosqlite:///{(tmp_path / 'comic-progress.sqlite').as_posix()}"
    engine = create_async_engine(url)
    install_sqlite_pragmas(engine, database_url=url)
    try:
        async with engine.begin() as connection:
            await connection.run_sync(
                lambda conn: Base.metadata.create_all(
                    conn,
                    tables=[
                        model.__table__
                        for model in (
                            ContentSource,
                            SourceItem,
                            SourceItemUnit,
                            ContentProgress,
                            LibraryEntry,
                        )
                    ],
                )
            )
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            yield db
    finally:
        await engine.dispose()


@pytest.fixture
async def comic_progress(db_session, tmp_path, monkeypatch):
    path = write_comic_zip_fixture(
        tmp_path / "comic.cbz", {"1.jpg": b"one", "2.jpg": b"two", "3.jpg": b"end"}
    )
    revision = "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()
    provider = ComicProvider(main_dir=tmp_path, local_dir=tmp_path)
    monkeypatch.setattr(comic_revision_service, "ComicProvider", lambda: provider)
    source = ContentSource(
        source_id="builtin:visual-reading:local",
        source_type="visual-reading",
        title="Comics",
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="stable",
        title="Comic",
        item_type="comic_book",
        status="active",
        detail_json={"filename": "comic.cbz", "document_revision": revision},
    )
    db_session.add(item)
    await db_session.flush()
    item_id = item.id
    db_session.add(LibraryEntry(user_id="u1", source_item_id=item_id))
    db_session.add(
        SourceItemUnit(
            source_item_id=item_id,
            source_id=SOURCE_ID,
            source_type="comic",
            unit_index=0,
            title="Comic",
            progress_unit="page",
            progress_total=3,
            status="active",
            detail_json={},
        )
    )
    await db_session.commit()
    return path, revision, item_id


async def read(db, revision):
    return await router.get_content_progress(
        source_type="comic",
        source_id=SOURCE_ID,
        document_revision=revision,
        user_id="u1",
        db=db,
    )


async def write(db, revision, index):
    return await router.put_content_progress(
        ContentProgressRequest(
            source_type="comic",
            source_id=SOURCE_ID,
            document_revision=revision,
            anchor=ContentAnchor(kind="page", index=index),
        ),
        user_id="u1",
        db=db,
    )


def replace_comic(path):
    stat = path.stat()
    write_comic_zip_fixture(path, {"1.jpg": b"new", "2.jpg": b"two", "3.jpg": b"end"})
    assert path.stat().st_size == stat.st_size
    os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns))
    return "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()


@pytest.mark.asyncio
async def test_sqlite_publication_reserves_writer_and_preserves_semantic_timestamp(
    comic_progress, db_session
):
    _, revision, item_id = comic_progress
    before = await db_session.scalar(
        select(SourceItem.updated_at).where(SourceItem.id == item_id)
    )
    await db_session.close()
    await lock_indexed_comic_publication(
        db_session,
        item_id="stable",
        user_id="u1",
        filename="comic.cbz",
        document_revision=revision,
    )
    assert (
        await db_session.scalar(
            select(SourceItem.updated_at).where(SourceItem.id == item_id)
        )
        == before
    )
    factory = async_sessionmaker(db_session.bind, expire_on_commit=False)
    started = asyncio.Event()

    async def remove():
        async with factory() as remover:
            started.set()
            await remover.execute(
                update(SourceItem)
                .where(SourceItem.id == item_id)
                .values(status="inactive")
            )
            await remover.commit()

    task = asyncio.create_task(remove())
    try:
        await asyncio.wait_for(started.wait(), timeout=1)
        await asyncio.sleep(0.05)
        assert not task.done()
        await db_session.commit()
        await asyncio.wait_for(task, timeout=3)
        with pytest.raises(FileNotFoundError):
            await lock_indexed_comic_publication(
                db_session,
                item_id="stable",
                user_id="u1",
                filename="comic.cbz",
                document_revision=revision,
            )
    finally:
        await db_session.rollback()
        if not task.done():
            task.cancel()
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
async def test_hot_comic_progress_does_not_rehash_the_whole_archive(
    comic_progress, db_session, monkeypatch
):
    _, revision, _ = comic_progress
    await read(db_session, revision)
    import app.services.content_providers.comic.library_repository as repository

    monkeypatch.setattr(
        repository,
        "build_comic_fingerprint",
        lambda *_: pytest.fail("hot progress rehashed the archive"),
    )
    assert (await write(db_session, revision, 1)).anchor.index == 1
    assert (await read(db_session, revision)).anchor.index == 1


@pytest.mark.asyncio
async def test_comic_live_resume_requires_exact_bytes_and_resets_old_completion(
    comic_progress, db_session
):
    path, revision, item_id = comic_progress
    empty = await read(db_session, revision)
    assert empty.document_revision == revision
    assert empty.anchor is None
    completed = await write(db_session, revision, 2)
    assert completed.is_completed is True
    assert (await read(db_session, revision)).anchor.index == 2

    next_revision = replace_comic(path)
    with pytest.raises(ApplicationError) as changed:
        await read(db_session, revision)
    assert changed.value.status_code == 409
    # An unindexed replacement cannot publish progress against the old index.
    with pytest.raises(ApplicationError) as stale_index:
        await write(db_session, next_revision, 0)
    assert stale_index.value.status_code == 409
    await db_session.rollback()
    await db_session.execute(
        update(SourceItem)
        .where(SourceItem.id == item_id)
        .values(
            detail_json={"filename": "comic.cbz", "document_revision": next_revision}
        )
    )
    await db_session.commit()
    next_resume = await read(db_session, next_revision)
    assert next_resume.anchor is None
    assert next_resume.is_completed is False
    current = await write(db_session, next_revision, 0)
    assert current.document_revision == next_revision
    assert current.is_completed is False
    assert current.completed_at is None
    await db_session.close()
    stored = await db_session.scalar(select(ContentProgress))
    assert stored.document_revision == next_revision
    assert stored.anchor_index == 0
    assert stored.is_completed is False


@pytest.mark.asyncio
async def test_unversioned_historical_comic_progress_is_not_new_document_resume(
    comic_progress, db_session
):
    _, revision, _ = comic_progress
    db_session.add(
        ContentProgress(
            user_id="u1",
            source_type="comic",
            source_id=SOURCE_ID,
            anchor_kind="page",
            anchor_index=2,
            is_completed=True,
        )
    )
    await db_session.commit()
    result = await read(db_session, revision)
    assert result.anchor is None
    assert result.is_completed is False
    current = await write(db_session, revision, 0)
    assert current.anchor.index == 0
    assert current.is_completed is False


@pytest.mark.asyncio
async def test_comic_progress_write_requires_revision_and_deleted_source_cannot_save(
    comic_progress, db_session
):
    _, revision, item_id = comic_progress
    with pytest.raises(ApplicationError) as missing:
        await write(db_session, None, 1)
    assert missing.value.status_code == 422
    await db_session.execute(
        update(SourceItem).where(SourceItem.id == item_id).values(status="inactive")
    )
    await db_session.commit()
    from fastapi import HTTPException

    with pytest.raises(HTTPException) as deleted:
        await write(db_session, revision, 1)
    assert deleted.value.status_code == 404
    assert await db_session.scalar(select(ContentProgress)) is None


@pytest.mark.asyncio
async def test_two_http_clients_conditionally_sync_real_indexed_comic(
    comic_progress, db_session
):
    """Real HTTP/schema/file/index/transaction boundary, with isolated sessions."""
    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient
    from app.app_factory import register_exception_handlers

    _, revision, _ = comic_progress
    sessions = async_sessionmaker(db_session.bind, expire_on_commit=False)
    app = FastAPI()
    app.include_router(router.router)
    register_exception_handlers(app)

    async def request_db():
        async with sessions() as session:
            yield session

    app.dependency_overrides[router.get_db] = request_db
    app.dependency_overrides[router.get_current_user_id] = lambda: "u1"
    app.dependency_overrides[router.get_async_session_factory] = lambda: sessions
    identity = {
        "source_type": "comic",
        "source_id": SOURCE_ID,
        "document_revision": revision,
    }
    async with (
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as web,
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as mobile,
    ):
        initial = await web.get("/api/content/progress", params=identity)
        assert initial.status_code == 200
        base = initial.json()["progress_version"]
        changes = [
            {
                **identity,
                "progress_version": base,
                "anchor": {"kind": "page", "index": index},
            }
            for index in (1, 2)
        ]
        responses = await asyncio.gather(
            web.post("/api/content/progress/sync", json=changes[0]),
            mobile.post("/api/content/progress/sync", json=changes[1]),
        )
        assert sorted(response.status_code for response in responses) == [200, 409]
        winner = next(response for response in responses if response.status_code == 200)
        assert winner.headers["cache-control"] == "no-store"
        confirmed = await mobile.get("/api/content/progress", params=identity)
        assert confirmed.json() == winner.json()
        # A lost acknowledgement is safe to replay through the actual endpoint.
        accepted_change = changes[responses.index(winner)]
        replay = await mobile.post("/api/content/progress/sync", json=accepted_change)
        assert replay.status_code == 200
        assert replay.json() == winner.json()
        # Existing clients still read/write the same persisted cursor.
        backward = await web.put(
            "/api/content/progress",
            json={**identity, "anchor": {"kind": "page", "index": 0}},
        )
        assert backward.status_code == 200
        assert (await mobile.get("/api/content/progress", params=identity)).json()[
            "anchor"
        ]["index"] == 0
        from app.services.content.core.library_entries import remove_library_entry

        async with sessions() as remover:
            await remove_library_entry(remover, user_id="u1", item_id=comic_progress[2])
            await remover.commit()
        assert (
            await web.get("/api/content/progress", params=identity)
        ).status_code == 404
        assert (
            await mobile.post("/api/content/progress/sync", json=accepted_change)
        ).status_code == 404
        async with sessions() as observer:
            # Withdrawal hides live content, not the user's saved learning.
            assert (await observer.scalar(select(ContentProgress))).anchor_index == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("account", ["u2", "removed-u1"])
async def test_comic_private_entry_is_checked_before_file_or_provider_work(
    comic_progress, db_session, monkeypatch, account
):
    from fastapi import HTTPException
    from app.api.routers.content_interfaces import content_bundle
    from app.models.content.content_schemas import ContentOcrTarget
    from app.services.content.core.library_entries import remove_library_entry
    from app.services.content.ocr.content_ocr_service import (
        ContentOcrNotFound,
        ContentOcrService,
    )
    from app.services.content.ocr.content_ocr_job_service import ContentOcrJobService

    _, revision, item_id = comic_progress
    user_id = "u1" if account == "removed-u1" else account
    if account == "removed-u1":
        await remove_library_entry(db_session, user_id=user_id, item_id=item_id)
        await db_session.commit()

    def no_provider():
        pytest.fail("unadmitted content must not instantiate a file provider")

    monkeypatch.setattr(content_bundle, "ComicProvider", no_provider)
    monkeypatch.setattr(comic_revision_service, "ComicProvider", no_provider)
    with pytest.raises(HTTPException) as bundle_error:
        await content_bundle.get_content_bundle(
            SOURCE_ID, user_id=user_id, db=db_session
        )
    assert bundle_error.value.status_code == 404
    for asset in ("pages/0", "cover-thumb"):
        with pytest.raises(HTTPException) as asset_error:
            await content_bundle.get_content_asset(
                SOURCE_ID, asset, user_id=user_id, db=db_session
            )
        assert asset_error.value.status_code == 404
    with pytest.raises(HTTPException) as progress_error:
        await router.get_content_progress(
            source_type="comic",
            source_id=SOURCE_ID,
            document_revision=revision,
            user_id=user_id,
            db=db_session,
        )
    assert progress_error.value.status_code == 404
    service = ContentOcrService(comic_provider_factory=no_provider)
    target = ContentOcrTarget(kind="page", id="0")
    with pytest.raises(ContentOcrNotFound):
        await service.get_status(
            source_id=SOURCE_ID, target=target, user_id=user_id, db=db_session
        )
    with pytest.raises(ContentOcrNotFound):
        await service.scan(
            source_id=SOURCE_ID,
            target=target,
            user_id=user_id,
            db=db_session,
            trigger="manual_current_target",
        )
    jobs = ContentOcrJobService(
        schedule_background=False, comic_provider_factory=no_provider
    )
    with pytest.raises(ContentOcrNotFound):
        await jobs.start_item_job(db_session, user_id=user_id, source_id=SOURCE_ID)
    with pytest.raises(ContentOcrNotFound):
        await jobs.get_latest_item_job(db_session, user_id=user_id, source_id=SOURCE_ID)
