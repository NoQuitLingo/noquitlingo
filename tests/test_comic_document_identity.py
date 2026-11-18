import hashlib
import os
from dataclasses import replace
from types import SimpleNamespace

import pytest

from app.services.content_providers.comic.manifest_cache import comic_manifest_cache
from app.services.content_providers.comic.provider import ComicProvider
from app.services.content_providers.comic.revision import (
    ComicArchiveError,
    ComicDocumentRevisionChanged,
    build_comic_fingerprint,
)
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


def test_manifest_replacement_with_same_size_and_mtime_uses_exact_bytes(comic):
    path, provider = comic
    first = provider.get_manifest("comic.cbz", item_id="stable-id")
    assert first.fingerprint.document_revision == _revision(path)
    _replace_preserving_stat(path)
    second = provider.get_manifest("comic.cbz", item_id="stable-id")
    assert second.fingerprint.document_revision == _revision(path)
    assert second.fingerprint.document_revision != first.fingerprint.document_revision
    assert second.archive_path == path
    assert second.title == "comic"
    assert second.format == "cbz"


def test_versioned_hot_page_reuses_verified_snapshot_without_rehashing_archive(
    comic, monkeypatch
):
    path, provider = comic
    manifest = provider.get_manifest("comic.cbz", item_id="stable-id")
    import app.services.content_providers.comic.library_repository as repository

    monkeypatch.setattr(
        repository,
        "build_comic_fingerprint",
        lambda *_: pytest.fail("hot page rehashed the archive"),
    )
    assert provider.get_image(
        "comic.cbz",
        "pages/0",
        item_id="stable-id",
        expected_document_revision=manifest.fingerprint.document_revision,
    ) == (b"one", "image/jpeg")


def test_page_decode_uses_verified_archive_when_original_is_replaced_during_read(
    comic, monkeypatch
):
    path, provider = comic
    revision = _revision(path)
    read = provider._read_page_asset

    def replace_then_read(manifest, image_path):
        assert manifest.archive_path != path
        assert _revision(manifest.archive_path) == revision
        _replace_preserving_stat(path)
        return read(manifest, image_path)

    monkeypatch.setattr(provider, "_read_page_asset", replace_then_read)
    assert provider.get_image(
        "comic.cbz", "pages/0", item_id="stable-id", expected_document_revision=revision
    ) == (b"one", "image/jpeg")
    assert _revision(path) != revision


def test_old_revision_is_rejected_after_cache_restart(comic):
    path, provider = comic
    revision = _revision(path)
    _replace_preserving_stat(path)
    comic_manifest_cache.clear()
    with pytest.raises(ComicDocumentRevisionChanged) as error:
        provider.get_image(
            "comic.cbz",
            "pages/0",
            item_id="stable-id",
            expected_document_revision=revision,
        )
    assert error.value.current_document_revision == _revision(path)


def test_archive_size_limit_is_enforced_before_hashing(comic, monkeypatch):
    from app.config import settings

    path, _ = comic
    monkeypatch.setattr(settings, "COMIC_ARCHIVE_MAX_BYTES", path.stat().st_size - 1)
    with pytest.raises(ComicArchiveError) as error:
        build_comic_fingerprint(path)
    assert error.value.diagnostic_code == "archive_too_large"


def test_oversized_catalog_entry_does_not_hash_again_for_its_display_id(
    comic, monkeypatch
):
    from app.config import settings

    path, provider = comic
    monkeypatch.setattr(settings, "COMIC_ARCHIVE_MAX_BYTES", path.stat().st_size - 1)
    monkeypatch.setattr(
        provider.repository,
        "compute_book_id",
        lambda *_: pytest.fail("oversized archive hashed"),
    )
    item = provider.list_books()[0]
    assert item["id"].startswith("unreadable-")
    assert item["page_count"] == 0
    assert item["metadata"]["diagnostic_code"] == "archive_too_large"


def test_page_variant_cache_does_not_reuse_other_document_bytes(
    comic, monkeypatch, tmp_path
):
    from app.services.content.comic import comic_page_variant_service as variants

    _, provider = comic
    first = provider.get_manifest("comic.cbz", item_id="stable-id")
    second = replace(
        first,
        fingerprint=replace(first.fingerprint, document_revision="sha256:" + "b" * 64),
    )
    monkeypatch.setattr(
        variants, "content_paths", SimpleNamespace(comic_page_cache=tmp_path / "pages")
    )
    monkeypatch.setattr(variants.settings, "COMIC_PAGE_OPTIMIZATION_ENABLED", True)
    monkeypatch.setattr(
        variants.settings, "COMIC_PAGE_OPTIMIZATION_CACHE_ENABLED", True
    )
    monkeypatch.setattr(
        variants, "_build_optimized_page_bytes", lambda data, _config: data[:1]
    )
    assert (
        variants.get_optimized_comic_page_asset(
            first, first.pages[0], b"aaa", "image/jpeg"
        )[0]
        == b"a"
    )
    assert (
        variants.get_optimized_comic_page_asset(
            second, second.pages[0], b"bbb", "image/jpeg"
        )[0]
        == b"b"
    )
    monkeypatch.setattr(
        variants,
        "_build_optimized_page_bytes",
        lambda *_: pytest.fail("same version was regenerated"),
    )
    assert (
        variants.get_optimized_comic_page_asset(
            second, second.pages[0], b"bbb", "image/jpeg"
        )[0]
        == b"b"
    )


def test_cover_identity_changes_even_when_replacement_keeps_same_cover(
    comic, monkeypatch, tmp_path
):
    from app.services.content.comic import comic_cover_service as covers

    _, provider = comic
    first = provider.get_manifest("comic.cbz", item_id="stable-id")
    second = replace(
        first,
        fingerprint=replace(first.fingerprint, document_revision="sha256:" + "b" * 64),
    )
    monkeypatch.setattr(
        covers, "content_paths", SimpleNamespace(cover_cache=tmp_path / "covers")
    )
    monkeypatch.setattr(covers, "_read_cover_page_bytes", lambda *_: b"same cover")
    monkeypatch.setattr(covers, "_build_thumbnail_bytes", lambda _: (b"thumb", 1, 1))
    first_cover = covers.generate_comic_cover_metadata(first)
    second_cover = covers.generate_comic_cover_metadata(second)
    assert first_cover["version"] != second_cover["version"]
    assert first_cover["thumbnail_asset_key"] != second_cover["thumbnail_asset_key"]
