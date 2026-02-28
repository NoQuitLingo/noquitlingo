import re
from io import BytesIO
from typing import Any, Dict, List

import httpx
from bs4 import BeautifulSoup
from ebooklib import ITEM_DOCUMENT, epub

from app.config import settings


def _split_sentences(text: str) -> List[str]:
    parts = re.split(r"(?<=[.!?])\s+", text.strip())
    return [item.strip() for item in parts if item.strip()]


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

    book = epub.read_epub(BytesIO(raw))
    blocks: List[Dict[str, Any]] = []
    full_text_parts: List[str] = []
    for doc in book.get_items_of_type(ITEM_DOCUMENT):
        soup = BeautifulSoup(doc.get_content(), "html.parser")
        for paragraph in soup.find_all(["h1", "h2", "h3", "h4", "h5", "h6", "p"]):
            text = paragraph.get_text(" ", strip=True)
            if not text:
                continue
            full_text_parts.append(text)
            tag = paragraph.name.lower()
            if tag.startswith("h"):
                blocks.append(
                    {
                        "type": "heading",
                        "text": text,
                        "sentences": [],
                        "level": int(tag[1])
                        if len(tag) > 1 and tag[1].isdigit()
                        else 1,
                    }
                )
            else:
                blocks.append(
                    {
                        "type": "paragraph",
                        "text": text,
                        "sentences": _split_sentences(text),
                    }
                )

    full_text = "\n\n".join(full_text_parts)
    return {
        "id": f"plugin:epub:{item_id}",
        "source_type": "epub",
        "title": str(resource.get("title") or item_id),
        "blocks": blocks,
        "sentences": [],
        "metadata": {"resolved_from": "resource", "resource_url": url},
        "assets": [],
        "full_text": full_text,
    }
