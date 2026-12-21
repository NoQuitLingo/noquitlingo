"""Admit visual-reader vocabulary writes against the exact indexed document."""

import re

from fastapi import HTTPException
from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.orm import ContentSource, SourceItem, SourceItemUnit
from app.services.content.core.content_publications import (
    ContentPublicationError,
    resolve_content_resource,
)
from app.services.core.source_id import parse_strict_source_id
from app.services.learning.reading_target_review_service import lock_source_publication
from app.services.learning.source_admission import (
    accessible_learning_source_clauses,
    learning_source_revision,
)


def _current_language(detail, revision: str):
    return case(
        (
            detail["language_revision"].as_string() == revision,
            detail["content_language"].as_string(),
        )
    )


async def visual_lookup_language(
    db: AsyncSession, *, user_id: str, source_type: str, source_id: str, revision: str
) -> str:
    # Web and native useWordExplainer log resourceId, not the contextual
    # :page:N[:region:...] locator. Never strip a suffix to grant access.
    if source_type not in {"pdf", "comic"} or not source_id.startswith(
        f"{source_type}:"
    ):
        raise HTTPException(409, "learning_source_type_conflict")
    parsed = parse_strict_source_id(source_id)
    if (
        parsed is None
        or source_id != f"{source_type}:{parsed.item_id}:0"
        or not re.fullmatch(r"sha256:[0-9a-f]{64}", revision)
    ):
        raise HTTPException(409, "learning_source_revision_conflict")

    item_id = await lock_source_publication(db, user_id, source_id)
    # Recheck membership after the publication lock. Comic scans can leave an
    # old/null checksum; their indexed document_revision is authoritative.
    item = SourceItem.detail_json
    unit = SourceItemUnit.detail_json
    document_clauses = (
        (SourceItem.item_type == "comic_book",)
        if source_type == "comic"
        else (
            SourceItem.item_type == "book",
            SourceItem.source_format == "pdf",
            item["indexed_pdf_revision"].as_string() == revision,
        )
    )
    # Even the item-level decision may belong to a previous PDF revision.
    language = func.coalesce(
        _current_language(unit, revision), _current_language(item, revision), "und"
    )
    row = (
        await db.execute(
            select(
                language, SourceItem.catalog_metadata_json["storage_mode"].as_string()
            )
            .select_from(SourceItemUnit)
            .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
            .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
            .where(
                *accessible_learning_source_clauses(user_id),
                *document_clauses,
                SourceItem.id == item_id,
                SourceItem.item_id == parsed.item_id,
                SourceItem.index_status == "indexed",
                SourceItemUnit.source_id == source_id,
                SourceItemUnit.source_type == source_type,
                SourceItemUnit.unit_index == 0,
                SourceItemUnit.progress_unit == "page",
                SourceItemUnit.progress_total > 0,
                learning_source_revision() == revision,
                unit["document_revision"].as_string() == revision,
            )
        )
    ).one_or_none()
    if row is None:
        raise HTTPException(409, "learning_source_revision_conflict")
    content_language, storage_mode = row
    if storage_mode == "managed":
        # The index alone cannot attest to an active managed unit map.
        try:
            await resolve_content_resource(
                db,
                user_id=user_id,
                item_id=item_id,
                source_id=source_id,
                expected_revision=revision,
            )
        except ContentPublicationError as exc:
            raise HTTPException(409, "learning_source_revision_conflict") from exc
    return content_language
