from __future__ import annotations

import hashlib
import re
from pathlib import Path
from typing import Any

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.content.source_subscription_schemas import (
    DiscoverSourceType,
    LearningMode,
    ModeCapabilityState,
)
from app.models.orm import ContentSource, SourceItem, SourceItemUnit
from app.services.content.core.content_catalog_service import count_article_words
from app.services.content.core.content_payloads import (
    source_item_content_options,
    source_unit_content_options,
)
from app.services.content.subscription.source_subscription_service import (
    BUILTIN_LOCAL_PROVIDER,
    BUILTIN_READING_SOURCE_ID,
)
from app.language_core import resolve_language_context, segment_sentences
from app.language_core.material import (
    material_language,
    language_fields,
    restrict_learning,
)
from app.services.core.cache_service import cache_service
from app.services.core.source_id import parse_source_id


PLAIN_TEXT_SOURCE_FORMAT = "plain_text"
PLAIN_TEXT_IMPORT_SCHEMA_VERSION = "plain-text-import-v1"
_BLANK_LINE_RE = re.compile(r"(?:\r?\n\s*){2,}")


def _normal_title(title: str | None, file_name: str | None) -> str:
    candidate = (title or "").strip()
    if candidate:
        return candidate[:200]
    file_candidate = (file_name or "").strip()
    if file_candidate:
        return Path(file_candidate).stem[:200] or "Untitled Text"
    return "Untitled Text"


def _preview(text: str) -> str:
    compact = re.sub(r"\s+", " ", text).strip()
    if len(compact) <= 240:
        return compact
    return f"{compact[:237].rstrip()}..."


def _item_id_for(user_id: str, title: str, text: str) -> str:
    digest = hashlib.sha256(f"{user_id}\n{title}\n{text}".encode("utf-8")).hexdigest()[
        :16
    ]
    return f"plain-text-{digest}"


def _build_blocks(text: str) -> list[dict[str, Any]]:
    blocks: list[dict[str, Any]] = []
    paragraphs = [
        paragraph.strip()
        for paragraph in _BLANK_LINE_RE.split(text.strip())
        if paragraph.strip()
    ]
    if not paragraphs and text.strip():
        paragraphs = [text.strip()]

    for index, paragraph in enumerate(paragraphs):
        spans = list(segment_sentences(paragraph))
        blocks.append(
            {
                "type": "paragraph",
                "block_id": f"p{index + 1}",
                "anchor_id": f"p{index + 1}",
                "text": paragraph,
                "sentences": [span.text for span in spans],
                "sentence_spans": [
                    {"start": span.start, "end": span.end} for span in spans
                ],
            }
        )
    return blocks


async def _ensure_builtin_reading_source(db: AsyncSession) -> ContentSource:
    source = await db.scalar(
        select(ContentSource).where(
            ContentSource.source_id == BUILTIN_READING_SOURCE_ID
        )
    )
    detail_json = {
        "provider": BUILTIN_LOCAL_PROVIDER,
        "supports": [LearningMode.READING.value, LearningMode.SENTENCE_STUDY.value],
        "auto_managed": True,
        "allow_unsubscribe": False,
    }
    if source is None:
        source = ContentSource(
            source_id=BUILTIN_READING_SOURCE_ID,
            source_type=DiscoverSourceType.READING.value,
            title="Local Reading Library",
            summary="Auto-managed local reading resources.",
            detail_json=detail_json,
            status="active",
        )
        db.add(source)
        await db.flush()
        return source

    source.source_type = DiscoverSourceType.READING.value
    source.title = source.title or "Local Reading Library"
    source.summary = source.summary or "Auto-managed local reading resources."
    source.detail_json = {**detail_json, **dict(source.detail_json or {})}
    source.status = "active"
    await db.flush()
    return source


def _unit_payload(unit: SourceItemUnit) -> dict[str, Any]:
    detail = dict(unit.detail_json) if isinstance(unit.detail_json, dict) else {}
    return {
        "source_id": unit.source_id,
        "id": unit.source_id,
        "item_id": detail.get("item_id") or "",
        "item_db_id": unit.source_item_id,
        "source_type": unit.source_type,
        "title": unit.title,
        "preview": unit.preview,
        "status": "not_started",
        "sentence_count": int(detail.get("sentence_count") or unit.progress_total or 0),
        "word_count": int(unit.word_count or 0),
        "progress_total": int(unit.progress_total or 0),
        "progress_unit": unit.progress_unit,
        "content_profile": unit.content_profile or "prose",
        "capabilities": dict(unit.capabilities_json or {}),
    }


def _bundle_payload(
    item: SourceItem, unit: SourceItemUnit, *, include_sentences: bool
) -> dict[str, Any]:
    detail = dict(unit.detail_json) if isinstance(unit.detail_json, dict) else {}
    item_detail = dict(item.detail_json) if isinstance(item.detail_json, dict) else {}
    blocks = detail.get("blocks") if isinstance(detail.get("blocks"), list) else []
    full_text = str(detail.get("full_text") or item_detail.get("full_text") or "")
    sentences: list[dict[str, Any]] = []
    for block in blocks:
        if not isinstance(block, dict) or block.get("type") != "paragraph":
            continue
        block_sentences = block.get("sentences")
        if not isinstance(block_sentences, list):
            continue
        for index, sentence in enumerate(block_sentences):
            sentence_payload: dict[str, Any] = {
                "index": len(sentences),
                "text": str(sentence),
            }
            block_id = block.get("block_id")
            if isinstance(block_id, str) and block_id:
                sentence_payload.update(
                    {
                        "anchor_id": f"{unit.source_id}#{block_id}:s{index}",
                        "block_id": block_id,
                        "block_sentence_index": index,
                    }
                )
            sentences.append(sentence_payload)

    metadata = {
        **(
            language_fields(item_detail)
            if "content_language" in item_detail
            else material_language(item.checksum, text=full_text)
        ),
        "source_item_id": item.item_id,
        "filename": item_detail.get("filename") or item.item_id,
        "source_format": PLAIN_TEXT_SOURCE_FORMAT,
        "document_revision": item.checksum,
        "content_profile": unit.content_profile or "prose",
        "progress_unit": unit.progress_unit,
        "capabilities": dict(unit.capabilities_json or {}),
    }
    return {
        "id": unit.source_id,
        "source_type": PLAIN_TEXT_SOURCE_FORMAT,
        "title": unit.title,
        "full_text": full_text,
        "metadata": restrict_learning(metadata),
        "highlights": [],
        "study_highlights": [],
        "blocks": blocks,
        "sentence_count": len(sentences),
        **({"sentences": sentences} if include_sentences else {}),
    }


async def import_plain_text_content(
    db: AsyncSession,
    *,
    user_id: str,
    title: str | None,
    text: str,
    file_name: str | None = None,
    mime_type: str | None = None,
) -> dict[str, Any]:
    normalized_text = (text or "").strip()
    if not normalized_text:
        raise HTTPException(status_code=400, detail="Text content is empty")

    normalized_title = _normal_title(title, file_name)
    item_id = _item_id_for(user_id, normalized_title, normalized_text)
    source_id = f"{PLAIN_TEXT_SOURCE_FORMAT}:{item_id}:0"
    blocks = _build_blocks(normalized_text)
    sentence_count = sum(
        len(block.get("sentences") or [])
        for block in blocks
        if isinstance(block, dict) and block.get("type") == "paragraph"
    )
    word_count = count_article_words({}, normalized_text)
    now = utc_now()
    text_hash = hashlib.sha256(normalized_text.encode("utf-8")).hexdigest()
    size_bytes = len(normalized_text.encode("utf-8"))

    source = await _ensure_builtin_reading_source(db)
    item = await db.scalar(
        select(SourceItem)
        .where(SourceItem.source_db_id == source.id)
        .where(SourceItem.item_id == item_id)
    )
    language = material_language(text_hash, text=normalized_text)
    supports_study = (
        resolve_language_context(language["content_language"]).learning_language
        is not None
    )
    item_detail = {
        **language,
        "source_format": PLAIN_TEXT_SOURCE_FORMAT,
        "filename": file_name or f"{item_id}.txt",
        "mime_type": mime_type or "text/plain",
        "text_hash": text_hash,
        "full_text": normalized_text,
        "index_status": "indexed",
        "indexed_units": 1,
        "owner_user_id": user_id,
        "import_schema_version": PLAIN_TEXT_IMPORT_SCHEMA_VERSION,
    }
    item_capabilities = {
        LearningMode.READING.value: ModeCapabilityState.NATIVE.value,
        LearningMode.SENTENCE_STUDY.value: (
            ModeCapabilityState.NATIVE
            if supports_study
            else ModeCapabilityState.UNSUPPORTED
        ).value,
    }
    if item is None:
        item = SourceItem(
            source_db_id=source.id,
            item_id=item_id,
            title=normalized_title,
            summary=_preview(normalized_text),
            item_type="book",
            size_bytes=size_bytes,
            checksum=text_hash,
            status="active",
            capabilities_json=item_capabilities,
            detail_json=item_detail,
            resources_json={},
            created_at=now,
            updated_at=now,
        )
        db.add(item)
        await db.flush()
    else:
        item.title = normalized_title
        item.summary = _preview(normalized_text)
        item.item_type = "book"
        item.size_bytes = size_bytes
        item.checksum = text_hash
        item.status = "active"
        item.capabilities_json = item_capabilities
        item.detail_json = item_detail
        item.updated_at = now
        await db.flush()

    unit_detail = {
        "item_id": item_id,
        "filename": item_detail["filename"],
        "source_format": PLAIN_TEXT_SOURCE_FORMAT,
        "sentence_count": sentence_count,
        "word_count": word_count,
        "full_text": normalized_text,
        "blocks": blocks,
        "text_hash": text_hash,
        "import_schema_version": PLAIN_TEXT_IMPORT_SCHEMA_VERSION,
    }
    unit = await db.scalar(
        select(SourceItemUnit)
        .where(SourceItemUnit.source_item_id == item.id)
        .where(SourceItemUnit.unit_index == 0)
    )
    if unit is None:
        unit = SourceItemUnit(
            source_item_id=item.id,
            source_id=source_id,
            source_type=PLAIN_TEXT_SOURCE_FORMAT,
            unit_index=0,
            title=normalized_title,
            preview=_preview(normalized_text),
            progress_unit="sentence",
            progress_total=sentence_count,
            word_count=word_count,
            content_profile="prose",
            capabilities_json={"supports_sentence_study": supports_study},
            detail_json=unit_detail,
            status="active",
            indexed_generation=1,
            indexed_at=now,
            created_at=now,
            updated_at=now,
        )
        db.add(unit)
        await db.flush()
    else:
        unit.source_id = source_id
        unit.source_type = PLAIN_TEXT_SOURCE_FORMAT
        unit.title = normalized_title
        unit.preview = _preview(normalized_text)
        unit.progress_unit = "sentence"
        unit.progress_total = sentence_count
        unit.word_count = word_count
        unit.content_profile = "prose"
        unit.capabilities_json = {"supports_sentence_study": supports_study}
        unit.detail_json = unit_detail
        unit.status = "active"
        unit.indexed_generation = int(unit.indexed_generation or 0) + 1
        unit.indexed_at = now
        unit.updated_at = now
        await db.flush()

    await db.commit()
    await cache_service.bump_version("content", user_id)
    return {
        "item": {
            "id": item.item_id,
            "filename": item_detail["filename"],
            "title": item.title,
            "size_bytes": item.size_bytes or 0,
            "source_type": PLAIN_TEXT_SOURCE_FORMAT,
            "created_at": item.created_at.isoformat()
            if item.created_at
            else now.isoformat(),
            "updated_at": item.updated_at.isoformat()
            if item.updated_at
            else now.isoformat(),
        },
        "unit": _unit_payload(unit),
        "bundle": _bundle_payload(item, unit, include_sentences=True),
    }


async def get_plain_text_bundle(
    db: AsyncSession,
    *,
    user_id: str,
    source_id: str,
    include_sentences: bool = True,
) -> dict[str, Any]:
    parsed = parse_source_id(source_id)
    if not parsed or parsed.source_type != PLAIN_TEXT_SOURCE_FORMAT:
        raise HTTPException(status_code=400, detail="Invalid plain_text source_id")
    result = await db.execute(
        select(SourceItem, SourceItemUnit)
        .options(source_item_content_options(), source_unit_content_options())
        .join(SourceItemUnit, SourceItemUnit.source_item_id == SourceItem.id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(ContentSource.source_id == BUILTIN_READING_SOURCE_ID)
        .where(ContentSource.status == "active")
        .where(SourceItem.item_id == parsed.item_id)
        .where(SourceItem.status == "active")
        .where(SourceItemUnit.source_type == PLAIN_TEXT_SOURCE_FORMAT)
        .where(SourceItemUnit.unit_index == parsed.unit_index)
        .where(SourceItemUnit.status == "active")
        .limit(1)
    )
    row = result.first()
    if row is None:
        raise HTTPException(status_code=404, detail="Plain text content not found")
    item, unit = row
    detail = item.detail_json if isinstance(item.detail_json, dict) else {}
    if detail.get("owner_user_id") != user_id:
        raise HTTPException(status_code=404, detail="Plain text content not found")
    return _bundle_payload(item, unit, include_sentences=include_sentences)
