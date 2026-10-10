"""Only prepared managed Book/Comic variants project stable delivery routes."""

import pytest

from app.models.content.content_orm import SourceItem
from app.services.content.core.cover_resource_service import (
    build_list_cover_url,
    build_payload_cover_url,
    build_shelf_cover_resource,
    build_shelf_cover_url,
)

ORIGINAL = "/api/content/asset?source_id=local-book:original-alias:0&path=cover"
VERSION = "a" * 64


def book(**changes):
    fields = {
        "id": 42,
        "item_id": "999",  # Deliberately numeric-looking, but NOT the primary key.
        "item_type": "book",
        "active_epub_artifact_key": VERSION,
        "cover_url": ORIGINAL,
        "detail_json": {
            "storage_mode": "managed",
            "local_book_id": "111",
            "cover": {
                "thumbnail_asset_key": "cover-thumb",
                "large_asset_key": "cover-large",
                "version": VERSION,
            },
        },
    }
    return SourceItem(**{**fields, **changes})


def test_managed_cover_uses_only_numeric_primary_key_and_publication_revision():
    item = book()
    cover = build_shelf_cover_resource(item, include_cover=True)
    assert (
        cover.thumbnail_url == f"/api/content/delivery/cover/42/cover-thumb?v={VERSION}"
    )
    assert cover.image_url == f"/api/content/delivery/cover/42/cover-large?v={VERSION}"
    assert cover.version == VERSION
    assert "revision" not in cover.thumbnail_url
    assert build_list_cover_url(item) == cover.thumbnail_url
    assert build_payload_cover_url(item) == build_shelf_cover_url(item) == ORIGINAL
    assert build_shelf_cover_resource(item, include_cover=False) is None


@pytest.mark.parametrize("identity", [None, "42", True, 0, -1, 2**31])
def test_managed_cover_never_coerces_or_uses_numeric_looking_aliases(identity):
    cover = build_shelf_cover_resource(book(id=identity), include_cover=True)
    assert cover.thumbnail_url is None
    assert cover.image_url == ORIGINAL


@pytest.mark.parametrize(
    "thumb,large", [(False, False), (True, False), (False, True), (True, True)]
)
def test_only_available_managed_variants_are_projected(thumb, large):
    item = book()
    item.detail_json["cover"] = {
        "version": VERSION,
        "thumbnail_asset_key": "cover-thumb" if thumb else " ",
        "large_asset_key": "cover-large" if large else None,
    }
    cover = build_shelf_cover_resource(item, include_cover=True)
    assert cover.thumbnail_url == (
        f"/api/content/delivery/cover/42/cover-thumb?v={VERSION}" if thumb else None
    )
    assert cover.image_url == (
        f"/api/content/delivery/cover/42/cover-large?v={VERSION}" if large else ORIGINAL
    )
    assert build_list_cover_url(item) == (cover.thumbnail_url if thumb else ORIGINAL)


def test_managed_missing_preparation_preserves_original_without_inventing_routes():
    item = book(detail_json={"storage_mode": "managed", "local_book_id": "111"})
    cover = build_shelf_cover_resource(item, include_cover=True)
    assert cover.thumbnail_url is None and cover.image_url == ORIGINAL
    assert cover.version is None
    item.cover_url = "data:image/png;base64,private-inline-payload"
    assert build_shelf_cover_resource(item, include_cover=True) is None


def test_managed_comic_projects_indexed_revision_not_alias_or_derivative_version():
    item = book(item_type="comic_book", checksum="sha256:" + "b" * 64)
    item.detail_json["document_revision"] = "sha256:" + VERSION
    item.detail_json["cover"]["version"] = "old-short-derivative-version"
    cover = build_shelf_cover_resource(item, include_cover=True)
    assert cover.thumbnail_url == (
        f"/api/content/delivery/cover/42/cover-thumb?v=sha256%3A{VERSION}"
    )
    assert cover.image_url == (
        f"/api/content/delivery/cover/42/cover-large?v=sha256%3A{VERSION}"
    )
    assert cover.version == "sha256:" + VERSION
    assert build_list_cover_url(item) == cover.thumbnail_url


@pytest.mark.parametrize("revision", [None, "", "short-version", "sha256:invalid"])
def test_managed_comic_requires_indexed_revision_before_promoting_variants(revision):
    item = book(item_type="comic_book")
    item.detail_json["document_revision"] = revision
    cover = build_shelf_cover_resource(item, include_cover=True)
    assert cover.thumbnail_url is None and cover.image_url == ORIGINAL
    assert cover.version is None


def test_comic_without_preparation_or_managed_storage_keeps_alias_behavior():
    item = book(item_type="comic_book")
    item.detail_json.pop("storage_mode")
    cover = build_shelf_cover_resource(item, include_cover=True)
    assert cover.thumbnail_url == (
        f"/api/content/asset?source_id=comic:999:0&path=cover-thumb&v={VERSION}"
    )
    assert cover.image_url == ORIGINAL
    item.detail_json = {
        "storage_mode": "managed",
        "document_revision": "sha256:" + VERSION,
    }
    cover = build_shelf_cover_resource(item, include_cover=True)
    assert cover.thumbnail_url is None and cover.image_url == ORIGINAL
    assert cover.version is None


def test_unmanaged_book_keeps_alias_urls_and_historical_large_fallback():
    item = book()
    item.detail_json.pop("storage_mode")
    item.detail_json["cover"].pop("large_asset_key")
    cover = build_shelf_cover_resource(item, include_cover=True)
    assert cover.thumbnail_url == (
        f"/api/content/asset?source_id=local-book:111:0&path=cover-thumb&v={VERSION}"
    )
    assert cover.image_url == (
        f"/api/content/asset?source_id=local-book:111:0&path=cover-large&v={VERSION}"
    )


@pytest.mark.parametrize("kind", ["podcast_episode", "rss_article"])
def test_other_domains_keep_existing_cover_behavior_even_with_managed_metadata(kind):
    item = book(item_type=kind)
    item.detail_json["episode_id"] = 73
    cover = build_shelf_cover_resource(item, include_cover=True)
    if kind == "podcast_episode":
        assert cover.thumbnail_url == "/api/podcast/episode/73/artwork?variant=thumb"
    else:
        assert cover.thumbnail_url is None
    assert cover.image_url == ORIGINAL
