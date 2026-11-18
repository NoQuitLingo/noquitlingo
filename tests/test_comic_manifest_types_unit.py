from pathlib import Path

from app.services.content_providers.comic.types import (
    ComicArchiveFingerprint,
    ComicManifest,
    ComicMetadata,
    ComicPageEntry,
)


def test_comic_manifest_types_hold_page_and_metadata_contract():
    fingerprint = ComicArchiveFingerprint(
        resolved_path="C:/books/comic.cbz",
        size_bytes=123,
        modified_ns=456,
        document_revision="sha256:" + "a" * 64,
    )
    metadata = ComicMetadata(title="Title", series="Series", reading_direction="rtl")
    page = ComicPageEntry(
        index=0,
        entry_name="001.jpg",
        asset_path="pages/0",
        media_type="image/jpeg",
        byte_size=10,
        width=800,
        height=1200,
        roles=("cover",),
    )
    manifest = ComicManifest(
        item_id="id",
        filename="comic.cbz",
        title="Title",
        archive_path=Path("C:/books/comic.cbz"),
        fingerprint=fingerprint,
        format="cbz",
        page_count=1,
        pages=(page,),
        cover_asset_path="pages/0",
        metadata=metadata,
    )

    assert manifest.pages[0].width == 800
    assert manifest.metadata.reading_direction == "rtl"
    assert manifest.cover_asset_path == "pages/0"
