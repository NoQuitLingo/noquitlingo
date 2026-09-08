from pathlib import Path

from app.models.content.content_schemas import (
    BlockType,
    ContentBlock,
    ContentBundle,
    SourceType,
)
from app.services.content_providers.comic.manifest import build_comic_manifest
from app.services.content_providers.comic.types import ComicManifest


def build_comic_capabilities() -> dict[str, bool]:
    return {
        "has_catalog": True,
        "has_units": True,
        "has_text": False,
        "has_segments": False,
        "has_audio": False,
        "has_images": True,
        "has_timeline": False,
        "has_region_alignment": False,
        "supports_tts_fallback": False,
        "supports_highlight": False,
        "supports_sentence_study": False,
    }


def build_comic_bundle_from_manifest(
    manifest: ComicManifest,
    *,
    title_override: str | None = None,
) -> ContentBundle:
    source_id = f"comic:{manifest.item_id}:0"
    page_refs = [
        {
            "page_id": f"{source_id}#p{page.index}",
            "index": page.index,
            "source_id": source_id,
            "kind": "archive_entry",
            "locator": page.entry_name,
            "media_type": page.media_type,
            "asset_path": page.asset_path,
            "byte_size": page.byte_size,
            "width": page.width,
            "height": page.height,
            "roles": list(page.roles),
        }
        for page in manifest.pages
    ]
    blocks = [
        ContentBlock(
            type=BlockType.IMAGE,
            block_id=f"p{page.index}",
            anchor_id=f"{source_id}#p{page.index}",
            page_index=page.index,
            image_path=page.asset_path,
            alt=f"Page {page.index + 1}",
        )
        for page in manifest.pages
    ]
    return ContentBundle(
        id=source_id,
        source_type=SourceType.COMIC,
        title=title_override or manifest.title,
        blocks=blocks,
        sentences=[],
        full_text="",
        metadata={
            "filename": manifest.filename,
            "content_profile": "image_pages",
            "progress_unit": "page",
            "page_count": manifest.page_count,
            "document_revision": manifest.fingerprint.document_revision,
            "cover_asset_path": manifest.cover_asset_path,
            "reading_direction": manifest.metadata.reading_direction,
            "comic_metadata": manifest.metadata.to_dict(),
            "capabilities": build_comic_capabilities(),
            "page_refs": page_refs,
        },
    )


def build_comic_bundle(
    *,
    source_item_id: str,
    filename: str,
    title: str,
    archive_path: Path,
) -> ContentBundle:
    manifest = build_comic_manifest(
        archive_path=archive_path,
        filename=filename,
        item_id=source_item_id,
    )
    return build_comic_bundle_from_manifest(manifest, title_override=title)
