import hashlib
import re
from typing import Any, Dict, List
from urllib.parse import unquote, urlparse

import httpx

from app.config import settings
from app.services.content_providers.epub_provider import EpubProvider


def _resource_fingerprint(resource: Dict[str, Any], url: str) -> str:
    checksum = str(resource.get("checksum") or "").strip()
    if checksum:
        return checksum.replace("/", "_").replace("\\", "_")[:48]
    return hashlib.sha1(url.encode("utf-8")).hexdigest()[:16]


def _safe_epub_stem(value: str) -> str:
    raw = unquote(str(value or "")).strip()
    if not raw:
        return "plugin_book"
    basename = raw.replace("\\", "/").split("/")[-1]
    if basename.lower().endswith(".epub"):
        basename = basename[:-5]
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", basename).strip("._-")
    if not cleaned:
        return "plugin_book"
    return cleaned[:80]


def _derive_local_filename(
    resource: Dict[str, Any], item_id: str, fingerprint: str
) -> str:
    candidate = _safe_epub_stem(item_id)
    if candidate == "plugin_book":
        url = str(resource.get("url") or "").strip()
        if url:
            parsed = urlparse(url)
            candidate = _safe_epub_stem(parsed.path)
    return f"{candidate}__{fingerprint}.epub"


async def resolve_epub_resource(
    resource: Dict[str, Any], item_id: str
) -> Dict[str, Any]:
    url = str(resource.get("url") or "").strip()
    if not url:
        raise ValueError("RESOURCE_UNSUPPORTED")

    cache_dir = settings.plugin_epub_cache_dir
    cache_dir.mkdir(parents=True, exist_ok=True)
    fingerprint = _resource_fingerprint(resource, url)
    local_filename = _derive_local_filename(resource, item_id, fingerprint)
    local_path = cache_dir / local_filename
    if not local_path.exists():
        async with httpx.AsyncClient(
            verify=settings.OUTBOUND_SSL_VERIFY, timeout=60.0
        ) as client:
            response = await client.get(url)
            response.raise_for_status()
            raw = response.content
        local_path.write_bytes(raw)

    provider = EpubProvider(epub_dir=cache_dir)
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
        "id": f"plugin:epub:{local_book_id or fingerprint}",
        "source_type": "epub",
        "title": chapter_title,
        "blocks": blocks,
        "sentences": [],
        "metadata": {
            "resolved_from": "resource",
            "resource_url": url,
            "local_filename": local_filename,
            "local_path": str(local_path),
            "local_book_id": local_book_id,
            "resource_fingerprint": fingerprint,
            "open_in_primary_catalog": False,
        },
        "assets": [],
        "full_text": full_text,
    }
