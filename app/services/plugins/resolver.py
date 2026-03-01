import hashlib
from pathlib import Path
from typing import Any, Dict, List

import httpx

from app.config import settings
from app.services.content_providers.epub_provider import EpubProvider


async def resolve_epub_resource(
    resource: Dict[str, Any], item_id: str
) -> Dict[str, Any]:
    url = str(resource.get("url") or "").strip()
    if not url:
        raise ValueError("RESOURCE_UNSUPPORTED")

    async with httpx.AsyncClient(
        verify=settings.OUTBOUND_SSL_VERIFY, timeout=60.0
    ) as client:
        response = await client.get(url)
        response.raise_for_status()
        raw = response.content

    digest = hashlib.sha1(raw).hexdigest()[:16]
    cache_dir = Path("resources/epub")
    cache_dir.mkdir(parents=True, exist_ok=True)
    local_filename = f"plugin_{digest}.epub"
    local_path = cache_dir / local_filename
    if not local_path.exists():
        local_path.write_bytes(raw)

    provider = EpubProvider()
    articles = provider.get_articles(local_filename)
    if not articles:
        raise ValueError("RESOURCE_UNSUPPORTED")

    blocks: List[Dict[str, Any]] = []
    full_text_parts: List[str] = []
    chapter_title = str(resource.get("title") or item_id)
    for index, article in enumerate(articles):
        if bool(article.get("is_toc")):
            continue
        chapter_bundle = await provider.fetch(
            filename=local_filename,
            chapter_index=index,
        )
        chapter_title = str(chapter_bundle.title or chapter_title)
        for block in chapter_bundle.blocks:
            blocks.append(
                {
                    "type": block.type.value,
                    "text": block.text,
                    "sentences": block.sentences,
                    "image_path": block.image_path,
                    "alt": block.alt,
                    "caption": block.caption,
                    "level": block.level,
                }
            )
        if chapter_bundle.full_text:
            full_text_parts.append(chapter_bundle.full_text)

    full_text = "\n\n".join(full_text_parts)
    local_book_id = provider.get_book_id(local_filename)
    return {
        "id": f"plugin:epub:{local_book_id or digest}",
        "source_type": "epub",
        "title": chapter_title,
        "blocks": blocks,
        "sentences": [],
        "metadata": {
            "resolved_from": "resource",
            "resource_url": url,
            "local_filename": local_filename,
            "local_book_id": local_book_id,
        },
        "assets": [],
        "full_text": full_text,
    }
