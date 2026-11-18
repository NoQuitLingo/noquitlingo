import os
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

from app.api.routers.content_interfaces import content_bundle as router
from app.services.content.core import source_snapshot
from app.services.content_providers import epub_provider as provider_module
from app.services.content_providers.epub.artifact_store import (
    FilesystemEpubArtifactStore,
)
from app.services.content_providers.epub_provider import (
    EpubArtifactConsistencyError,
    EpubProvider,
)
from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    EpubResource,
    write_epub_fixture,
)


@pytest.fixture
def image_book(tmp_path):
    source_snapshot._clear_snapshot_cache_for_tests()
    provider = EpubProvider(
        artifact_store=FilesystemEpubArtifactStore(tmp_path / "artifacts")
    )
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "other"
    path = tmp_path / "images.epub"
    write_epub_fixture(
        path,
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    "chapter",
                    "Text/chapter.xhtml",
                    "Chapter",
                    "<h1>Chapter</h1><p>Original source words.</p><img src='../Images/panel.jpg'/>",
                )
            ],
            resources=[
                EpubResource(
                    "panel", "Images/panel.jpg", b"original-image", "image/jpeg"
                )
            ],
        ),
    )
    loaded = provider._load_epub(path.name, publish_access=False)
    assert loaded.artifact is not None
    yield provider, path, loaded
    source_snapshot._clear_snapshot_cache_for_tests()


def test_image_uses_the_artifact_snapshot_and_reuses_it(image_book, monkeypatch):
    provider, path, loaded = image_book
    copy = source_snapshot._copy_verified_snapshot
    copies = []

    def record_copy(*args, **kwargs):
        copies.append(True)
        return copy(*args, **kwargs)

    monkeypatch.setattr(source_snapshot, "_copy_verified_snapshot", record_copy)
    for _ in range(2):
        assert provider.get_image(
            path.name,
            "Images/panel.jpg",
            expected_artifact_key=loaded.artifact.artifact_key,
        ) == (b"original-image", "image/jpeg")
    assert len(copies) == 1


def test_image_rejects_source_replaced_after_artifact_lookup_even_with_same_stat(
    image_book, monkeypatch
):
    provider, path, loaded = image_book
    original = path.read_bytes()
    stamp = path.stat()
    monkeypatch.setattr(provider, "_load_epub", lambda *_args, **_kwargs: loaded)
    replacement = bytes([original[0] ^ 1]) + original[1:]
    assert replacement != original and len(replacement) == len(original)
    path.write_bytes(replacement)
    os.utime(path, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
    with pytest.raises(EpubArtifactConsistencyError):
        provider.get_image(
            path.name,
            "Images/panel.jpg",
            expected_artifact_key=loaded.artifact.artifact_key,
        )


def test_image_reads_verified_copy_if_source_changes_before_zip_read(
    image_book, monkeypatch
):
    provider, path, loaded = image_book
    read = provider_module.read_resource_bytes
    observed = []

    def replace_source(snapshot_path, member):
        observed.append(snapshot_path)
        path.write_bytes(b"different mutable archive")
        return read(snapshot_path, member)

    monkeypatch.setattr(provider_module, "read_resource_bytes", replace_source)
    assert provider.get_image(
        path.name,
        "Images/panel.jpg",
        expected_artifact_key=loaded.artifact.artifact_key,
    ) == (b"original-image", "image/jpeg")
    assert observed[0] != path


@pytest.mark.asyncio
async def test_asset_checks_access_and_revision_before_file_work_and_releases_connection(
    monkeypatch,
):
    db = SimpleNamespace(close=AsyncMock())
    access = AsyncMock(return_value="book.epub")
    version = AsyncMock(return_value="a" * 64)
    monkeypatch.setattr(
        router.source_subscription_service,
        "resolve_user_accessible_epub_filename",
        access,
    )
    monkeypatch.setattr(
        router.content_index_query_service, "resolve_indexed_epub_artifact_key", version
    )
    calls = []

    def image(**kwargs):
        # Earlier alias reads and the later active-artifact read are separate
        # owned phases, each released before its respective file work.
        assert db.close.await_count == 2
        calls.append(kwargs)
        return router.Response(content=b"verified-image")

    monkeypatch.setattr(router, "get_epub_image", image)
    response = await router.get_content_asset(
        "epub:book@u8:0",
        "Images/panel.jpg",
        document_revision="a" * 64,
        user_id="alice",
        db=db,
    )
    assert response.body == b"verified-image"
    assert calls == [
        {
            "filename": "book.epub",
            "image_path": "Images/panel.jpg",
            "expected_artifact_key": "a" * 64,
        }
    ]
    assert access.await_args.kwargs["user_id"] == "alice"

    for requested, active in [
        ("b" * 64, "a" * 64),
        ("invalid", "a" * 64),
        ("a" * 64, None),
    ]:
        version.return_value = active
        with pytest.raises(HTTPException) as failure:
            await router.get_content_asset(
                "epub:book@u8:0",
                "Images/panel.jpg",
                document_revision=requested,
                user_id="alice",
                db=db,
            )
        assert failure.value.status_code == 409
    assert len(calls) == 1

    access.return_value = None
    version.reset_mock()
    with pytest.raises(HTTPException) as failure:
        await router.get_content_asset(
            "epub:book@u8:0",
            "Images/panel.jpg",
            document_revision="a" * 64,
            user_id="bob",
            db=db,
        )
    assert failure.value.status_code == 404
    version.assert_not_awaited()


def test_asset_maps_changed_source_to_retryable_conflict(monkeypatch):
    class Provider:
        def get_image(self, *_args, **_kwargs):
            raise EpubArtifactConsistencyError(
                "private path must not reach product copy"
            )

    monkeypatch.setattr(provider_module, "EpubProvider", Provider)
    with pytest.raises(HTTPException) as failure:
        router.get_epub_image(
            "book.epub", "Images/panel.jpg", expected_artifact_key="a" * 64
        )
    assert failure.value.status_code == 409
    assert "private path" not in str(failure.value.detail)


def test_asset_reports_snapshot_limit_without_claiming_a_revision_change(monkeypatch):
    class Provider:
        def get_image(self, *_args, **_kwargs):
            raise source_snapshot.SourceSnapshotSizeLimitError(
                size_bytes=3, max_bytes=2
            )

    monkeypatch.setattr(provider_module, "EpubProvider", Provider)
    with pytest.raises(HTTPException) as failure:
        router.get_epub_image(
            "book.epub", "Images/panel.jpg", expected_artifact_key="a" * 64
        )
    assert failure.value.status_code == 413
    assert "reopen" not in str(failure.value.detail)
