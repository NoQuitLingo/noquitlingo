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


def _normalize_paragraphs(text: str) -> List[str]:
    cleaned = re.sub(r"\s+", " ", text).strip()
    if not cleaned:
        return []
    # try split by sentence groups if content is one long line
    if len(cleaned) > 1200:
        chunks = re.split(r"(?<=[.!?])\s+(?=[A-Z\"'])", cleaned)
        merged: List[str] = []
        buffer = ""
        for chunk in chunks:
            candidate = (buffer + " " + chunk).strip() if buffer else chunk.strip()
            if len(candidate) < 350:
                buffer = candidate
                continue
            merged.append(candidate)
            buffer = ""
        if buffer:
            merged.append(buffer)
        return [item for item in merged if item]
    return [cleaned]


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
        doc_blocks: List[Dict[str, Any]] = []
        for paragraph in soup.find_all(
            ["h1", "h2", "h3", "h4", "h5", "h6", "p", "blockquote", "li"]
        ):
            text = paragraph.get_text(" ", strip=True)
            if not text:
                continue
            full_text_parts.append(text)
            tag = paragraph.name.lower()
            if tag.startswith("h"):
                doc_blocks.append(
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
                doc_blocks.append(
                    {
                        "type": "paragraph",
                        "text": text,
                        "sentences": _split_sentences(text),
                    }
                )

        if not doc_blocks:
            fallback_text = soup.get_text("\n", strip=True)
            for paragraph_text in _normalize_paragraphs(fallback_text):
                full_text_parts.append(paragraph_text)
                doc_blocks.append(
                    {
                        "type": "paragraph",
                        "text": paragraph_text,
                        "sentences": _split_sentences(paragraph_text),
                    }
                )

        blocks.extend(doc_blocks)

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
