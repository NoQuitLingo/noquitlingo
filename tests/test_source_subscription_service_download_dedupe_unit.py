from pathlib import Path
from types import SimpleNamespace

import pytest
from sqlalchemy import select

from app.models.orm import (
    ContentSource,
    DownloadRecord,
    SourceItem,
    UserSourceSubscription,
)
from app.models.content.source_subscription_schemas import LearningMode
from app.services.content.subscription import source_subscription_service


@pytest.mark.asyncio
async def test_start_native_download_reuses_shared_artifact_across_users(
    db_session, monkeypatch
):
    source = ContentSource(
        source_id="awesome-english-ebooks-01_economist",
        source_type="reading",
        title="Economist",
        detail_json={},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()

    item = SourceItem(
        source_db_id=source.id,
        item_id="econ-2026-03-01.epub",
        title="The Economist 2026-03-01",
        item_type="book",
        status="active",
        capabilities_json={
            LearningMode.READING.value: "native",
            LearningMode.SENTENCE_STUDY.value: "derivable",
        },
        resources_json={
            "native": [
                {
                    "resource_id": "res_epub_main",
                    "kind": "document",
                    "mime": "application/epub+zip",
                    "download_url": "https://example.com/econ.epub",
                    "size_bytes": 9,
                }
            ]
        },
    )
    db_session.add(item)
    await db_session.commit()

    download_calls = {"count": 0}

    async def fake_download_native_resource(url: str, target_path: Path):
        assert url == "https://example.com/econ.epub"
        download_calls["count"] += 1
        target_path.parent.mkdir(parents=True, exist_ok=True)
        target_path.write_bytes(b"epub-bytes")
        return len(b"epub-bytes"), len(b"epub-bytes"), "etag-shared"

    monkeypatch.setattr(
        source_subscription_service,
        "_download_native_resource",
        fake_download_native_resource,
    )

    first = await source_subscription_service.start_native_download(
        db_session,
        user_id="user-a",
        item_db_id=item.id,
        mode=LearningMode.READING,
    )
    second = await source_subscription_service.start_native_download(
        db_session,
        user_id="user-b",
        item_db_id=item.id,
        mode=LearningMode.READING,
    )

    assert first.status == "completed"
    assert second.status == "completed"
    assert first.local_path == second.local_path
    assert download_calls["count"] == 1

    shared_stmt = select(DownloadRecord).where(
        DownloadRecord.user_id == source_subscription_service.SHARED_DOWNLOAD_USER_ID,
        DownloadRecord.item_db_id == item.id,
        DownloadRecord.mode == LearningMode.READING.value,
    )
    shared = (await db_session.execute(shared_stmt)).scalar_one_or_none()
    assert shared is not None
    assert shared.status == "completed"


@pytest.mark.asyncio
async def test_resolve_user_accessible_epub_filename_is_user_scoped(
    db_session, monkeypatch
):
    source = ContentSource(
        source_id="awesome-english-ebooks-01_economist",
        source_type="reading",
        title="Economist",
        detail_json={},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()

    item = SourceItem(
        source_db_id=source.id,
        item_id="econ-2026-03-08.epub",
        title="The Economist 2026-03-08",
        item_type="book",
        status="active",
        capabilities_json={LearningMode.READING.value: "native"},
        resources_json={
            "native": [
                {
                    "resource_id": "res_epub_main",
                    "kind": "document",
                    "mime": "application/epub+zip",
                    "download_url": "https://example.com/econ-2.epub",
                }
            ]
        },
    )
    db_session.add(item)
    await db_session.flush()

    db_session.add(
        DownloadRecord(
            user_id="user-a",
            source_db_id=source.id,
            item_db_id=item.id,
            mode=LearningMode.READING.value,
            storage_backend="server_fs",
            local_path="/tmp/econ-2026-03-08.epub",
            status="completed",
            progress_bytes=9,
            total_bytes=9,
        )
    )
    await db_session.commit()

    class _Provider:
        def resolve_filename(self, item_reference: str):
            assert item_reference == "book-ref"
            return "econ-2026-03-08.epub"

    monkeypatch.setattr(source_subscription_service, "EpubProvider", _Provider)

    user_a = await source_subscription_service.resolve_user_accessible_epub_filename(
        db_session,
        user_id="user-a",
        item_reference="book-ref",
    )
    user_b = await source_subscription_service.resolve_user_accessible_epub_filename(
        db_session,
        user_id="user-b",
        item_reference="book-ref",
    )

    assert user_a == "econ-2026-03-08.epub"
    assert user_b is None


@pytest.mark.asyncio
async def test_list_accessible_epub_filenames_repairs_stale_missing_book_path(
    db_session, monkeypatch, tmp_path
):
    filename = "04_atlantic/2026.03.02/Atlantic_2026.03.02.epub"
    canonical_path = tmp_path / "downloads" / "reading" / filename
    canonical_path.parent.mkdir(parents=True)
    canonical_path.write_bytes(b"epub-bytes")

    monkeypatch.setattr(
        source_subscription_service,
        "content_paths",
        SimpleNamespace(downloaded_reading=tmp_path / "downloads" / "reading"),
    )

    source = ContentSource(
        source_id="awesome-english-ebooks-04_atlantic",
        source_type="reading",
        title="Atlantic",
        detail_json={},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()

    item = SourceItem(
        source_db_id=source.id,
        item_id=filename,
        title="The Atlantic 2026-03-02",
        item_type="book",
        status="active",
        capabilities_json={LearningMode.READING.value: "native"},
        resources_json={},
    )
    db_session.add(item)
    await db_session.flush()

    record = DownloadRecord(
        user_id="user-a",
        source_db_id=source.id,
        item_db_id=item.id,
        mode=LearningMode.READING.value,
        storage_backend="server_fs",
        local_path=str(tmp_path / "epub" / filename),
        status="missing",
        progress_bytes=0,
        total_bytes=len(b"epub-bytes"),
        last_error="Local file not found",
    )
    db_session.add(record)
    await db_session.commit()

    accessible = await source_subscription_service.list_accessible_epub_filenames(
        db_session,
        user_id="user-a",
    )

    assert accessible == {filename}
    assert record.status == "completed"
    assert record.local_path == str(canonical_path)
    assert record.progress_bytes == len(b"epub-bytes")
    assert record.last_error is None


@pytest.mark.asyncio
async def test_resolve_user_accessible_epub_filename_repairs_stale_missing_book_path(
    db_session, monkeypatch, tmp_path
):
    filename = "01_economist/te_2026.02.28/TheEconomist.2026.02.28.epub"
    canonical_path = tmp_path / "downloads" / "reading" / filename
    canonical_path.parent.mkdir(parents=True)
    canonical_path.write_bytes(b"epub-bytes")

    monkeypatch.setattr(
        source_subscription_service,
        "content_paths",
        SimpleNamespace(downloaded_reading=tmp_path / "downloads" / "reading"),
    )

    class _Provider:
        def resolve_filename(self, item_reference: str):
            assert item_reference == "book-ref"
            return filename

    monkeypatch.setattr(source_subscription_service, "EpubProvider", _Provider)

    source = ContentSource(
        source_id="awesome-english-ebooks-01_economist",
        source_type="reading",
        title="Economist",
        detail_json={},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()

    item = SourceItem(
        source_db_id=source.id,
        item_id=filename,
        title="The Economist 2026-02-28",
        item_type="book",
        status="active",
        capabilities_json={LearningMode.READING.value: "native"},
        resources_json={},
    )
    db_session.add(item)
    await db_session.flush()

    record = DownloadRecord(
        user_id="user-a",
        source_db_id=source.id,
        item_db_id=item.id,
        mode=LearningMode.READING.value,
        storage_backend="server_fs",
        local_path=str(tmp_path / "epub" / filename),
        status="missing",
        progress_bytes=0,
        total_bytes=len(b"epub-bytes"),
        last_error="Local file not found",
    )
    db_session.add(record)
    await db_session.commit()

    resolved = await source_subscription_service.resolve_user_accessible_epub_filename(
        db_session,
        user_id="user-a",
        item_reference="book-ref",
    )

    assert resolved == filename
    assert record.status == "completed"
    assert record.local_path == str(canonical_path)
    assert record.last_error is None


@pytest.mark.asyncio
async def test_resolve_user_accessible_epub_filename_materializes_local_book_reference(
    db_session, monkeypatch, tmp_path
):
    local_book_path = tmp_path / "library" / "books" / "Book" / "Book.epub"
    local_book_path.parent.mkdir(parents=True)
    local_book_path.write_bytes(b"epub-bytes")
    converted_dir = tmp_path / "cache" / "converted-epub"

    monkeypatch.setattr(
        source_subscription_service,
        "content_paths",
        SimpleNamespace(
            downloaded_reading=tmp_path / "downloads" / "reading",
            converted_epub_cache=converted_dir,
        ),
    )

    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()

    subscription = UserSourceSubscription(
        user_id="user-a",
        source_db_id=source.id,
        status="active",
        pinned=False,
    )
    db_session.add(subscription)
    await db_session.flush()

    item = SourceItem(
        source_db_id=source.id,
        item_id="local-book-abc",
        title="Local Book",
        item_type="book",
        status="active",
        capabilities_json={LearningMode.READING.value: "native"},
        detail_json={
            "local_book_id": "local-book-abc",
            "source_path": str(local_book_path),
            "source_root": str(tmp_path / "library" / "books"),
            "source_folder": str(local_book_path.parent),
            "source_format": "epub",
        },
        resources_json={},
    )
    db_session.add(item)
    await db_session.commit()

    resolved = await source_subscription_service.resolve_user_accessible_epub_filename(
        db_session,
        user_id="user-a",
        item_reference="local-book-abc",
    )

    assert resolved == "local-cache/local-book-abc.epub"
    assert (converted_dir / "local-book-abc.epub").read_bytes() == b"epub-bytes"
    assert item.detail_json["epub_filename"] == "local-cache/local-book-abc.epub"


@pytest.mark.asyncio
async def test_resolve_user_accessible_epub_filename_reuses_local_book_epub_filename(
    db_session, monkeypatch
):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()

    subscription = UserSourceSubscription(
        user_id="user-a",
        source_db_id=source.id,
        status="active",
        pinned=False,
    )
    db_session.add(subscription)
    await db_session.flush()

    item = SourceItem(
        source_db_id=source.id,
        item_id="local-book-cached",
        title="Cached Local Book",
        item_type="book",
        status="active",
        capabilities_json={LearningMode.READING.value: "native"},
        detail_json={
            "local_book_id": "local-book-cached",
            "source_path": "unused.epub",
            "source_format": "epub",
            "epub_filename": "local-cache/local-book-cached.epub",
        },
        resources_json={},
    )
    db_session.add(item)
    await db_session.commit()

    async def fail_materialize(*_args, **_kwargs):
        raise AssertionError("existing epub_filename should not rematerialize")

    monkeypatch.setattr(
        source_subscription_service,
        "materialize_local_book_epub",
        fail_materialize,
    )

    resolved = await source_subscription_service.resolve_user_accessible_epub_filename(
        db_session,
        user_id="user-a",
        item_reference="local-book-cached",
    )

    assert resolved == "local-cache/local-book-cached.epub"
