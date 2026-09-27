import hashlib
import os

import pytest
from sqlalchemy import select, update

from app.models.content.content_schemas import ContentOcrTarget
from app.models.orm import (
    ContentOcrResultRecord,
    ContentOcrJob,
    ContentSource,
    LibraryEntry,
    SourceItem,
)
from app.services.content.ocr.content_ocr_job_service import ContentOcrJobService
from app.services.content.core.library_entries import remove_library_entry
from app.services.content.ocr.content_ocr_service import (
    ContentOcrNotFound,
    ContentOcrRevisionChanged,
    ContentOcrService,
)
from app.services.content.ocr.providers import FakeContentOcrProvider
from app.services.content_providers.comic.manifest_cache import comic_manifest_cache
from app.services.content_providers.comic.provider import ComicProvider
from tests.helpers.comic_fixtures import write_comic_zip_fixture


def _revision(path):
    return "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()


def _replace_preserving_stat(path, value=b"two"):
    stat = path.stat()
    write_comic_zip_fixture(path, {"1.jpg": value})
    assert path.stat().st_size == stat.st_size
    os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns))


@pytest.fixture
def comic(tmp_path):
    comic_manifest_cache.clear()
    path = write_comic_zip_fixture(tmp_path / "comic.cbz", {"1.jpg": b"one"})
    yield path, ComicProvider(main_dir=tmp_path, local_dir=tmp_path)
    comic_manifest_cache.clear()


async def _seed(db, revision):
    source = ContentSource(
        source_id="builtin:visual-reading:local",
        source_type="visual-reading",
        title="Comics",
        status="active",
        detail_json={},
    )
    db.add(source)
    await db.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="stable-id",
        title="Comic",
        item_type="comic_book",
        status="active",
        detail_json={"filename": "comic.cbz", "document_revision": revision},
    )
    db.add(item)
    await db.flush()
    item_id = item.id
    db.add(LibraryEntry(user_id="u1", source_item_id=item_id))
    await db.commit()
    return item_id


@pytest.mark.asyncio
@pytest.mark.parametrize("change", [None, "replace", "delete", "entry_removed"])
async def test_whole_job_pins_one_document_and_stops_on_replacement(
    comic, db_session, change
):
    path, provider = comic
    write_comic_zip_fixture(path, {"1.jpg": b"one", "2.jpg": b"two", "3.jpg": b"end"})
    revision = _revision(path)
    item_id = await _seed(db_session, revision)
    reads = []

    class ChangingService(ContentOcrService):
        async def scan_page_for_job(self, **kwargs):
            reads.append(kwargs["expected_document_revision"])
            response = await super().scan_page_for_job(**kwargs)
            if kwargs["page_index"] == 0:
                if change == "replace":
                    stat = path.stat()
                    write_comic_zip_fixture(
                        path, {"1.jpg": b"new", "2.jpg": b"two", "3.jpg": b"end"}
                    )
                    assert path.stat().st_size == stat.st_size
                    os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns))
                elif change == "entry_removed":
                    await remove_library_entry(
                        db_session, user_id="u1", item_id=item_id
                    )
                    await db_session.commit()
                elif change == "delete":
                    await db_session.execute(
                        update(SourceItem)
                        .where(SourceItem.id == item_id)
                        .values(status="inactive")
                    )
                    await db_session.commit()
            return response

    ocr = ChangingService(
        comic_provider_factory=lambda: provider, ocr_provider=FakeContentOcrProvider()
    )
    jobs = ContentOcrJobService(
        schedule_background=False,
        comic_provider_factory=lambda: provider,
        ocr_service=ocr,
    )
    created = await jobs.start_item_job(
        db_session, user_id="u1", source_id="comic:stable-id:0"
    )
    assert created.document_revision is None
    result = await jobs.process_job_with_session(db_session, created.job_id)
    assert result.document_revision == revision
    assert result.total_targets == 3
    assert result.status == ("failed" if change else "completed")
    assert result.ready_targets == (1 if change else 3)
    assert result.processed_targets == (2 if change else 3)
    assert reads == [revision] * (2 if change else 3)
    stored = (await db_session.scalars(select(ContentOcrResultRecord))).all()
    assert len(stored) == (1 if change else 3)
    assert all(row.document_revision == revision for row in stored)
    await db_session.close()
    saved = await db_session.get(ContentOcrJob, created.job_id)
    assert saved.status == result.status
    assert saved.document_revision == revision


@pytest.mark.asyncio
async def test_missing_index_terminates_job_without_falling_back_to_raw_files(
    comic, db_session
):
    _, provider = comic
    jobs = ContentOcrJobService(
        schedule_background=False, comic_provider_factory=lambda: provider
    )
    with pytest.raises(ContentOcrNotFound):
        await jobs.start_item_job(
            db_session, user_id="u1", source_id="comic:stable-id:0"
        )
    assert await db_session.scalar(select(ContentOcrJob)) is None


@pytest.mark.asyncio
@pytest.mark.parametrize("operation", ["status", "scan", "queued-job"])
async def test_comic_withdrawal_denies_hot_ocr_and_already_queued_work(
    comic, db_session, monkeypatch, operation
):
    path, provider = comic
    item_id = await _seed(db_session, _revision(path))
    service = ContentOcrService(
        comic_provider_factory=lambda: provider, ocr_provider=FakeContentOcrProvider()
    )
    args = dict(
        source_id="comic:stable-id:0",
        target=ContentOcrTarget(kind="page", id="0"),
        user_id="u1",
        db=db_session,
    )
    await service.scan(**args, trigger="manual_current_target")
    jobs = ContentOcrJobService(
        schedule_background=False,
        comic_provider_factory=lambda: provider,
        ocr_service=service,
    )
    queued = await jobs.start_item_job(
        db_session, user_id="u1", source_id=args["source_id"]
    )
    await remove_library_entry(db_session, user_id="u1", item_id=item_id)
    await db_session.commit()
    monkeypatch.setattr(
        provider,
        "get_manifest",
        lambda *_args, **_kwargs: pytest.fail("withdrawn access inspected a file"),
    )
    if operation == "queued-job":
        response = await jobs.process_job_with_session(db_session, queued.job_id)
        assert response.status == "failed"
        assert response.processed_targets == 0
    else:
        with pytest.raises(ContentOcrNotFound):
            if operation == "status":
                await service.get_status(**args)
            else:
                await service.scan(**args, trigger="manual_current_target")
    assert len((await db_session.scalars(select(ContentOcrResultRecord))).all()) == 1


@pytest.mark.asyncio
async def test_ocr_restart_never_reuses_previous_archive_result(comic, db_session):
    path, provider = comic
    revision = _revision(path)
    await _seed(db_session, revision)
    service = ContentOcrService(
        comic_provider_factory=lambda: provider, ocr_provider=FakeContentOcrProvider()
    )
    args = dict(
        source_id="comic:stable-id:0",
        target=ContentOcrTarget(kind="page", id="0", index=0),
        user_id="u1",
        db=db_session,
    )
    scanned = await service.scan(
        **args, trigger="manual_current_target", expected_document_revision=revision
    )
    assert scanned.result.document_revision == revision
    _replace_preserving_stat(path)
    restarted = ContentOcrService(comic_provider_factory=lambda: provider)
    missing = await restarted.get_status(
        **args, expected_document_revision=_revision(path)
    )
    assert missing.status == "missing"
    assert missing.result is None
    with pytest.raises(ContentOcrRevisionChanged) as error:
        await restarted.get_status(**args, expected_document_revision=revision)
    assert error.value.detail["code"] == "comic_revision_changed"
    assert (
        await db_session.scalar(select(ContentOcrResultRecord))
    ).document_revision == revision


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["replace", "delete", "entry_removed"])
async def test_ocr_does_not_publish_after_source_changes_during_provider_wait(
    comic, db_session, change
):
    path, provider = comic
    revision = _revision(path)
    item_id = await _seed(db_session, revision)

    class ChangingOcr(FakeContentOcrProvider):
        async def scan_image(self, *args, **kwargs):
            assert not db_session.in_transaction()
            if change == "replace":
                _replace_preserving_stat(path)
            elif change == "entry_removed":
                await remove_library_entry(db_session, user_id="u1", item_id=item_id)
                await db_session.commit()
            else:
                await db_session.execute(
                    update(SourceItem)
                    .where(SourceItem.id == item_id)
                    .values(status="inactive")
                )
                await db_session.commit()
            return await super().scan_image(*args, **kwargs)

    service = ContentOcrService(
        comic_provider_factory=lambda: provider, ocr_provider=ChangingOcr()
    )
    expected = ContentOcrRevisionChanged if change == "replace" else ContentOcrNotFound
    with pytest.raises(expected):
        await service.scan(
            source_id="comic:stable-id:0",
            target=ContentOcrTarget(kind="page", id="0"),
            user_id="u1",
            db=db_session,
            trigger="manual_current_target",
            expected_document_revision=revision,
        )
    assert (await db_session.scalars(select(ContentOcrResultRecord))).all() == []
