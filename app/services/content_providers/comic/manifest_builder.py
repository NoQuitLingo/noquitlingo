from pathlib import Path
from app.language_core.material import material_language

from app.models.content.content_schemas import (
    BlockType,
    ContentBlock,
    ContentBundle,
    SourceType,
)
from app.services.content.core.original_image_hints import bounded_original_image_url
from app.services.content_providers.comic.delivery_manifest import ComicDeliveryManifest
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
    manifest: ComicManifest | ComicDeliveryManifest,
    *,
    title_override: str | None = None,
    managed_item_id: int | None = None,
) -> ContentBundle:
    """Project either directory without archive IO; managed pages have no locator."""
    managed = isinstance(manifest, ComicDeliveryManifest)
    header = manifest.metadata if managed else manifest
    metadata = header.comic_metadata if managed else manifest.metadata
    revision = header.revision if managed else manifest.fingerprint.document_revision
    source_id = f"comic:{header.item_id}:0"
    page_refs = [
        {
            "page_id": f"{source_id}#p{page.index}",
            "index": page.index,
            "source_id": source_id,
            "kind": "archive_entry",
            **({} if managed else {"locator": page.entry_name}),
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
    image_urls = {}
    if managed and managed_item_id is not None:
        for page in manifest.pages:
            url = bounded_original_image_url(
                item_id=managed_item_id,
                key=page.asset_path,
                revision=revision,
                media_type=page.media_type,
                member=page.member,
                prepared_size=page.prepared.size_bytes if page.prepared else None,
            )
            if url is not None:
                image_urls[page.asset_path] = url
    return ContentBundle(
        id=source_id,
        source_type=SourceType.COMIC,
        title=title_override or header.title,
        blocks=blocks,
        sentences=[],
        full_text="",
        metadata={
            "filename": header.filename,
            "content_profile": "image_pages",
            "progress_unit": "page",
            "page_count": header.page_count,
            **material_language(revision, tags=[metadata.language]),
            "document_revision": revision,
            "cover_asset_path": header.cover_asset_path,
            "reading_direction": metadata.reading_direction,
            "comic_metadata": metadata.to_dict(),
            "capabilities": build_comic_capabilities(),
            "page_refs": page_refs,
            **({"image_delivery_urls": image_urls} if image_urls else {}),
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
