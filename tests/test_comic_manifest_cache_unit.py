from app.services.content_providers.comic.manifest_cache import ComicManifestCache
from tests.helpers.comic_fixtures import write_comic_zip_fixture


def test_manifest_cache_reuses_manifest_for_same_fingerprint(tmp_path):
    archive = write_comic_zip_fixture(tmp_path / "comic.cbz", {"1.jpg": b"one"})
    calls = {"count": 0}

    def builder():
        calls["count"] += 1
        from app.services.content_providers.comic.manifest import build_comic_manifest

        return build_comic_manifest(archive_path=archive, filename="comic.cbz", item_id="id")

    cache = ComicManifestCache(max_entries=10, ttl_seconds=60)

    first = cache.get_or_build(archive, builder)
    second = cache.get_or_build(archive, builder)

    assert first is second
    assert calls["count"] == 1


def test_manifest_cache_invalidates_when_file_changes(tmp_path):
    archive = write_comic_zip_fixture(tmp_path / "comic.cbz", {"1.jpg": b"one"})
    cache = ComicManifestCache(max_entries=10, ttl_seconds=60)

    def builder():
        from app.services.content_providers.comic.manifest import build_comic_manifest

        return build_comic_manifest(archive_path=archive, filename="comic.cbz", item_id="id")

    first = cache.get_or_build(archive, builder)
    write_comic_zip_fixture(archive, {"1.jpg": b"one", "2.jpg": b"two"})
    second = cache.get_or_build(archive, builder)

    assert second is not first
    assert second.page_count == 2
