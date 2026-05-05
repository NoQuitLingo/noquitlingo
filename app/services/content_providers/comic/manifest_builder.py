from pathlib import Path

from app.models.content.content_schemas import (
    BlockType,
    ContentBlock,
    ContentBundle,
    SourceType,
)
from app.services.content_providers.comic.archive_reader import list_zip_pages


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


def build_comic_bundle(
    *,
    source_item_id: str,
    filename: str,
    title: str,
    archive_path: Path,
) -> ContentBundle:
    source_id = f"comic:{source_item_id}:0"
    pages = list_zip_pages(archive_path)
    page_refs = [
        {
            "page_id": f"{source_id}#p{page.index}",
            "index": page.index,
            "source_id": source_id,
            "kind": "archive_entry",
            "locator": page.entry_name,
            "media_type": page.media_type,
            "asset_path": page.asset_path,
            "roles": [],
        }
        for page in pages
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
        for page in pages
    ]
    return ContentBundle(
        id=source_id,
        source_type=SourceType.COMIC,
        title=title,
        blocks=blocks,
        sentences=[],
        full_text="",
        metadata={
            "filename": filename,
            "content_profile": "image_pages",
            "progress_unit": "page",
            "page_count": len(pages),
            "capabilities": build_comic_capabilities(),
            "page_refs": page_refs,
        },
    )
