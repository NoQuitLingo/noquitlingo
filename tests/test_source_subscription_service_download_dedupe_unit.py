from io import BytesIO
from pathlib import Path
from types import SimpleNamespace

from PIL import Image
import pytest
from sqlalchemy import select

from app.models.orm import (
    ContentSource,
    DownloadRecord,
    SourceItem,
)
from app.models.content.source_subscription_schemas import LearningMode
from app.services.content.core.cover_resource_service import build_shelf_cover_resource
from app.services.content.reading import (
    local_book_cover_service,
    reading_content_indexer,
)
from app.services.content.reading.book_conversion_service import BookConversionError
from app.services.content.reading.local_book_cache_names import (
    build_local_book_cache_filename,
    build_local_book_cache_path,
)
from app.services.content.subscription import source_subscription_service
from tests.helpers.epub_fixtures import (
    EpubFixtureSpec,
    EpubResource,
    write_epub_fixture,
)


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
async def test_resolve_user_accessible_epub_filename_blocks_failed_local_books(
    db_session,
):
    source = ContentSource(
        source_id=source_subscription_service.BUILTIN_READING_SOURCE_ID,
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    db_session.add(
        SourceItem(
            source_db_id=source.id,
            item_id="drm-book",
            title="DRM Book",
            item_type="book",
            status="active",
            detail_json={
                "local_book_id": "drm-book",
                "source_format": "azw3",
                "epub_filename": "local-cache/drm-book.epub",
                "index_status": "failed",
                "index_error": "ebook-convert failed: DRMError",
            },
        )
    )
    await db_session.flush()

    resolved = await source_subscription_service.resolve_user_accessible_epub_filename(
        db_session,
        user_id="user-a",
        item_reference="drm-book",
    )

    assert resolved is None


@pytest.mark.asyncio
async def test_resolve_user_accessible_epub_filename_validates_existing_local_cache(
    db_session,
    tmp_path,
):
    source_path = tmp_path / "library" / "book.epub"
    source_path.parent.mkdir(parents=True)
    source_path.write_bytes(b"fresh-epub")
    cache_dir = tmp_path / "cache"
    cache_dir.mkdir()
    cached_epub = cache_dir / "cached-book-12345678.epub"
    cached_epub.write_bytes(b"stale-epub")
    source = ContentSource(
        source_id=source_subscription_service.BUILTIN_READING_SOURCE_ID,
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    db_session.add(
        SourceItem(
            source_db_id=source.id,
            item_id="local-book-1234567890abcdef",
            title="Cached Book",
            item_type="book",
            status="active",
            detail_json={
                "local_book_id": "local-book-1234567890abcdef",
                "source_format": "epub",
                "source_path": str(source_path),
                "epub_filename": "local-cache/cached-book-12345678.epub",
                "index_status": "indexed",
            },
        )
    )
    await db_session.flush()
    monkeypatch_paths = SimpleNamespace(
        downloaded_reading=tmp_path / "downloads" / "reading",
        converted_epub_cache=cache_dir,
        library=tmp_path / "library",
    )

    original_paths = source_subscription_service.content_paths
    source_subscription_service.content_paths = monkeypatch_paths
    try:
        resolved = await source_subscription_service.resolve_user_accessible_epub_filename(
            db_session,
            user_id="user-a",
            item_reference="local-book-1234567890abcdef",
        )
    finally:
        source_subscription_service.content_paths = original_paths

    assert resolved == "local-cache/cached-book-12345678.epub"
    assert cached_epub.read_bytes() == b"fresh-epub"
    assert (cache_dir / "cached-book-12345678.source.json").is_file()


@pytest.mark.asyncio
async def test_resolve_user_accessible_epub_filename_validates_direct_local_cache_reference(
    db_session,
    tmp_path,
):
    source_path = tmp_path / "library" / "book.epub"
    source_path.parent.mkdir(parents=True)
    source_path.write_bytes(b"fresh-epub")
    cache_dir = tmp_path / "cache"
    cache_dir.mkdir()
    cached_epub = cache_dir / "cached-book-12345678.epub"
    cached_epub.write_bytes(b"stale-epub")
    source = ContentSource(
        source_id=source_subscription_service.BUILTIN_READING_SOURCE_ID,
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    db_session.add(
        SourceItem(
            source_db_id=source.id,
            item_id="local-book-1234567890abcdef",
            title="Cached Book",
            item_type="book",
            status="active",
            detail_json={
                "local_book_id": "local-book-1234567890abcdef",
                "source_format": "epub",
                "source_path": str(source_path),
                "epub_filename": "local-cache/cached-book-12345678.epub",
                "index_status": "indexed",
            },
        )
    )
    await db_session.flush()
    original_paths = source_subscription_service.content_paths
    source_subscription_service.content_paths = SimpleNamespace(
        downloaded_reading=tmp_path / "downloads" / "reading",
        converted_epub_cache=cache_dir,
        library=tmp_path / "library",
    )
    try:
        resolved = await source_subscription_service.resolve_user_accessible_epub_filename(
            db_session,
            user_id="user-a",
            item_reference="local-cache/cached-book-12345678.epub",
        )
    finally:
        source_subscription_service.content_paths = original_paths

    assert resolved == "local-cache/cached-book-12345678.epub"
    assert cached_epub.read_bytes() == b"fresh-epub"
    assert (cache_dir / "cached-book-12345678.source.json").is_file()


@pytest.mark.asyncio
async def test_resolve_user_accessible_epub_filename_rejects_unverifiable_local_cache(
    db_session,
):
    source = ContentSource(
        source_id=source_subscription_service.BUILTIN_READING_SOURCE_ID,
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    db_session.add(
        SourceItem(
            source_db_id=source.id,
            item_id="legacy-book",
            title="Legacy Book",
            item_type="book",
            status="active",
            detail_json={"epub_filename": "local-cache/legacy-book.epub"},
        )
    )
    await db_session.flush()

    by_item_id = await source_subscription_service.resolve_user_accessible_epub_filename(
        db_session,
        user_id="user-a",
        item_reference="legacy-book",
    )
    by_cache = await source_subscription_service.resolve_user_accessible_epub_filename(
        db_session,
        user_id="user-a",
        item_reference="local-cache/legacy-book.epub",
    )

    assert by_item_id is None
    assert by_cache is None


@pytest.mark.asyncio
async def test_materialize_local_book_epub_replaces_stale_stored_cache_filename(
    db_session,
    monkeypatch,
    tmp_path,
):
    source_path = tmp_path / "library" / "cached.epub"
    source_path.parent.mkdir(parents=True)
    source_path.write_bytes(b"fresh-epub")
    cache_dir = tmp_path / "cache"
    monkeypatch.setattr(
        source_subscription_service,
        "content_paths",
        SimpleNamespace(
            downloaded_reading=tmp_path / "downloads" / "reading",
            converted_epub_cache=cache_dir,
            library=tmp_path / "library",
        ),
    )
    source = ContentSource(
        source_id=source_subscription_service.BUILTIN_READING_SOURCE_ID,
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="local-book-cached",
        title="Cached Local Book",
        item_type="book",
        status="active",
        detail_json={
            "local_book_id": "local-book-cached",
            "source_path": str(source_path),
            "source_format": "epub",
            "epub_filename": "local-cache/wrong.epub",
        },
    )
    db_session.add(item)
    await db_session.flush()

    filename = await source_subscription_service.materialize_local_book_epub(
        db_session,
        item,
        commit=False,
    )

    assert filename == "local-cache/cached-local-book-cached.epub"
    assert item.detail_json["epub_filename"] == filename


@pytest.mark.asyncio
async def test_materialize_local_book_epub_populates_cover_without_second_refresh(
    db_session,
    monkeypatch,
    tmp_path,
):
    library = tmp_path / "content" / "library"
    local_books = library / "books"
    source_path = local_books / "Fact Tracker.mobi"
    source_path.parent.mkdir(parents=True)
    source_path.write_bytes(b"mobi")
    converted_epub_cache = tmp_path / "content" / "cache" / "converted-epub"
    cover_cache = tmp_path / "content" / "cache" / "covers"
    paths = SimpleNamespace(
        downloaded_reading=tmp_path / "content" / "downloads" / "reading",
        converted_epub_cache=converted_epub_cache,
        cover_cache=cover_cache,
        library=library,
        local_books=local_books,
    )
    monkeypatch.setattr(source_subscription_service, "content_paths", paths)
    monkeypatch.setattr(local_book_cover_service, "content_paths", paths)

    cover_bytes = BytesIO()
    Image.new("RGB", (600, 900), "navy").save(cover_bytes, format="PNG")

    def convert_with_cover(record, **_kwargs):
        output_path = build_local_book_cache_path(record, converted_epub_cache)
        write_epub_fixture(
            output_path,
            EpubFixtureSpec(
                resources=[
                    EpubResource(
                        "cover",
                        "images/cover.png",
                        cover_bytes.getvalue(),
                        "image/png",
                    )
                ],
                cover_id="cover",
            ),
        )
        return build_local_book_cache_filename(record)

    monkeypatch.setattr(
        source_subscription_service,
        "ensure_local_book_epub",
        convert_with_cover,
    )
    source = ContentSource(
        source_id=source_subscription_service.BUILTIN_READING_SOURCE_ID,
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="local-book-one-pass",
        title="Fact Tracker",
        item_type="book",
        status="active",
        capabilities_json={
            LearningMode.READING.value: "derivable",
            LearningMode.SENTENCE_STUDY.value: "derivable",
        },
        detail_json={
            "local_book_id": "local-book-one-pass",
            "source_format": "mobi",
            "library_rel_path": "books/Fact Tracker.mobi",
            "metadata_status": "needs_conversion",
            "metadata_message": None,
        },
    )
    db_session.add(item)
    await db_session.flush()

    filename = await source_subscription_service.materialize_local_book_epub(
        db_session,
        item,
        commit=False,
    )

    assert filename == "local-cache/fact-tracker-one-pass.epub"
    assert item.cover_url == (
        "/api/content/asset?source_id=local-book:local-book-one-pass:0&path=cover"
    )
    assert item.detail_json["metadata_status"] == "ready"
    assert item.detail_json["metadata_message"] is None
    assert item.detail_json["epub_filename"] == filename
    thumbnail_asset_key = item.detail_json["cover"]["thumbnail_asset_key"]
    large_asset_key = item.detail_json["cover"]["large_asset_key"]
    assert (cover_cache / thumbnail_asset_key).is_file()
    assert (cover_cache / large_asset_key).is_file()
    cover = build_shelf_cover_resource(item, include_cover=True)
    assert cover is not None
    assert cover.thumbnail_url and "path=cover-thumb" in cover.thumbnail_url
    assert cover.image_url and "path=cover-large" in cover.image_url


@pytest.mark.asyncio
async def test_materialize_local_book_epub_keeps_epub_ready_when_cover_fails(
    monkeypatch,
    tmp_path,
):
    library = tmp_path / "content" / "library"
    source_path = library / "books" / "No Cover.mobi"
    source_path.parent.mkdir(parents=True)
    source_path.write_bytes(b"mobi")
    monkeypatch.setattr(
        source_subscription_service,
        "content_paths",
        SimpleNamespace(
            downloaded_reading=tmp_path / "content" / "downloads" / "reading",
            converted_epub_cache=tmp_path / "content" / "cache" / "converted-epub",
            library=library,
        ),
    )
    monkeypatch.setattr(
        source_subscription_service,
        "ensure_local_book_epub",
        lambda *_args, **_kwargs: "local-cache/no-cover.epub",
    )

    def fail_cover(*_args, **_kwargs):
        raise OSError("cover cache unavailable")

    monkeypatch.setattr(
        source_subscription_service,
        "prepare_local_book_cover",
        fail_cover,
    )
    item = SimpleNamespace(
        item_id="local-book-no-cover",
        title="No Cover",
        item_type="book",
        size_bytes=source_path.stat().st_size,
        checksum="sha256:source",
        cover_url=None,
        capabilities_json={
            LearningMode.READING.value: "derivable",
            LearningMode.SENTENCE_STUDY.value: "derivable",
        },
        detail_json={
            "local_book_id": "local-book-no-cover",
            "source_format": "mobi",
            "library_rel_path": "books/No Cover.mobi",
            "metadata_status": "needs_conversion",
        },
    )

    class DB:
        flushed = False

        async def flush(self):
            self.flushed = True

    db = DB()
    filename = await source_subscription_service.materialize_local_book_epub(
        db,
        item,
        commit=False,
    )

    assert filename == "local-cache/no-cover.epub"
    assert db.flushed is True
    assert item.detail_json["metadata_status"] == "ready"
    assert item.detail_json["epub_filename"] == filename
    assert item.capabilities_json[LearningMode.READING.value] == "native"
    assert item.capabilities_json[LearningMode.SENTENCE_STUDY.value] == "native"


@pytest.mark.asyncio
async def test_materialize_local_book_epub_persists_failed_source_fingerprint(
    db_session,
    monkeypatch,
    tmp_path,
):
    source_path = tmp_path / "library" / "book.azw3"
    source_path.parent.mkdir(parents=True)
    source_path.write_bytes(b"azw3")
    monkeypatch.setattr(
        source_subscription_service,
        "content_paths",
        SimpleNamespace(
            downloaded_reading=tmp_path / "downloads" / "reading",
            converted_epub_cache=tmp_path / "cache",
            library=tmp_path / "library",
        ),
    )
    source = ContentSource(
        source_id=source_subscription_service.BUILTIN_READING_SOURCE_ID,
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="drm-book",
        title="DRM Book",
        item_type="book",
        size_bytes=source_path.stat().st_size,
        checksum="sha256:current",
        status="active",
        detail_json={
            "local_book_id": "drm-book",
            "source_format": "azw3",
            "source_path": str(source_path),
        },
    )
    db_session.add(item)
    await db_session.flush()

    def fail_convert(*_args, **_kwargs):
        raise BookConversionError("ebook-convert failed: DRMError")

    monkeypatch.setattr(source_subscription_service, "ensure_local_book_epub", fail_convert)

    with pytest.raises(ValueError, match="DRMError"):
        await source_subscription_service.materialize_local_book_epub(
            db_session,
            item,
            commit=False,
        )

    assert isinstance(item.detail_json.get("index_fingerprint"), str)
    assert reading_content_indexer._has_failed_local_materialization(item) is True


@pytest.mark.asyncio
async def test_prepare_podcast_intensive_registers_job_for_authenticated_user(
    monkeypatch,
):
    item = SimpleNamespace(id=9, detail_json={"episode_id": 42})
    episode = SimpleNamespace(id=42, transcript_status="none")

    class _DB:
        async def get(self, _model, episode_id):
            assert episode_id == 42
            return episode

    prepared = []

    async def upsert(_db, *, user_id, item, mode, status, last_error=None):
        prepared.append((user_id, item.id, mode.value, status, last_error))

    queued = {}

    async def queue(**kwargs):
        queued.update(kwargs)
        return "pending"

    monkeypatch.setattr(
        source_subscription_service,
        "_upsert_derived_download_record",
        upsert,
    )
    monkeypatch.setattr(source_subscription_service, "queue_episode_transcription", queue)

    response = await source_subscription_service.prepare_mode_for_item(
        _DB(),
        user_id="account-a",
        item=item,
        mode=LearningMode.PODCAST_INTENSIVE,
    )

    assert response.status == "pending"
    assert queued["user_id"] == "account-a"
    assert queued["episode_id"] == 42
    assert queued["trigger"] == "source_prepare"
    assert prepared[0][3] == "queued"


@pytest.mark.asyncio
async def test_prepare_podcast_intensive_reconciles_stale_status_before_reuse(
    monkeypatch,
):
    item = SimpleNamespace(id=10, detail_json={"episode_id": 43})
    episode = SimpleNamespace(id=43, transcript_status="pending")

    class _DB:
        async def get(self, _model, episode_id):
            assert episode_id == 43
            return episode

    reconciled = []

    async def reconcile(*, db, episode_ids):
        _ = db
        reconciled.append(tuple(episode_ids))
        episode.transcript_status = "failed"
        return 1

    async def upsert(*_args, **_kwargs):
        return None

    queued = []

    async def queue(**kwargs):
        queued.append(kwargs)
        return "pending"

    monkeypatch.setattr(
        source_subscription_service,
        "mark_stale_transcription_jobs_interrupted",
        reconcile,
        raising=False,
    )
    monkeypatch.setattr(
        source_subscription_service,
        "_upsert_derived_download_record",
        upsert,
    )
    monkeypatch.setattr(source_subscription_service, "queue_episode_transcription", queue)

    response = await source_subscription_service.prepare_mode_for_item(
        _DB(),
        user_id="account-a",
        item=item,
        mode=LearningMode.PODCAST_INTENSIVE,
    )

    assert reconciled == [(43,)]
    assert len(queued) == 1
    assert response.status == "pending"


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
            library=tmp_path / "library",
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
    db_session, monkeypatch, tmp_path
):
    source_path = tmp_path / "library" / "cached.epub"
    source_path.parent.mkdir(parents=True)
    source_path.write_bytes(b"cached-source")
    converted_dir = tmp_path / "converted"
    monkeypatch.setattr(
        source_subscription_service,
        "content_paths",
        SimpleNamespace(
            downloaded_reading=tmp_path / "downloads" / "reading",
            converted_epub_cache=converted_dir,
            library=tmp_path / "library",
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

    item = SourceItem(
        source_db_id=source.id,
        item_id="local-book-cached",
        title="Cached Local Book",
        item_type="book",
        status="active",
        capabilities_json={LearningMode.READING.value: "native"},
        detail_json={
            "local_book_id": "local-book-cached",
            "source_path": str(source_path),
            "source_format": "epub",
        },
        resources_json={},
    )
    db_session.add(item)
    await db_session.flush()
    existing_filename = await source_subscription_service.materialize_local_book_epub(
        db_session,
        item,
        commit=False,
    )
    await db_session.commit()

    resolved = await source_subscription_service.resolve_user_accessible_epub_filename(
        db_session,
        user_id="user-a",
        item_reference="local-book-cached",
    )

    assert resolved == existing_filename
    assert (converted_dir / "cached-local-book-cached.epub").read_bytes() == b"cached-source"
    assert (converted_dir / "cached-local-book-cached.source.json").is_file()


@pytest.mark.asyncio
async def test_resolve_user_accessible_epub_filename_allows_too_large_local_books(
    db_session, monkeypatch, tmp_path
):
    source_path = tmp_path / "library" / "huge.epub"
    source_path.parent.mkdir(parents=True)
    source_path.write_bytes(b"huge-source")
    converted_dir = tmp_path / "converted"
    monkeypatch.setattr(
        source_subscription_service,
        "content_paths",
        SimpleNamespace(
            downloaded_reading=tmp_path / "downloads" / "reading",
            converted_epub_cache=converted_dir,
            library=tmp_path / "library",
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

    item = SourceItem(
        source_db_id=source.id,
        item_id="huge-book",
        title="Huge Local Book",
        item_type="book",
        status="active",
        capabilities_json={LearningMode.READING.value: "native"},
        detail_json={
            "local_book_id": "huge-book",
            "source_path": str(source_path),
            "source_format": "epub",
            "epub_filename": "local-cache/huge-book.epub",
            "index_status": "too_many_units",
        },
        resources_json={},
    )
    db_session.add(item)
    await db_session.commit()

    resolved = await source_subscription_service.resolve_user_accessible_epub_filename(
        db_session,
        user_id="user-a",
        item_reference="huge-book",
    )

    assert resolved == "local-cache/huge-local-book-huge-book.epub"
    assert (converted_dir / "huge-local-book-huge-book.epub").read_bytes() == b"huge-source"

    by_cache = await source_subscription_service.resolve_user_accessible_epub_filename(
        db_session,
        user_id="user-a",
        item_reference=resolved,
    )

    assert by_cache == resolved
