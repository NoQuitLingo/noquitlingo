"""Resolve old pending positions through the indexed business migration owner.

No provider/file reads, index refresh, progress writes, or disposable caching.
The two opaque versions describe the observed mapping and live progress; callers
must not treat a resolution as an unconditional write/replay authorization.
"""

import hashlib
import json
from dataclasses import dataclass
from typing import Literal

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import ensure_utc_datetime
from app.models.content.content_schemas import (
    ContentAnchor,
    ReadingProgressResolutionResponse,
)
from app.models.orm import ContentProgress, ContentSource, SourceItem, SourceItemUnit
from app.services.content.core.content_publication_guard import lock_content_publication
from app.services.content.core.library_entries import accessible_indexed_item_clause
from app.services.content.core.source_item_reads import (
    source_item_summary_columns,
    source_item_summary_from_row,
)
from app.services.content.core.source_unit_reads import (
    source_unit_summary_columns,
    source_unit_summary_from_row,
)
from app.services.content.core import content_progress_service as progress_service
from app.services.content.core.content_progress_projection import (
    project_content_progress,
)
from app.services.core.observability import ApplicationError


def _version(value: object) -> str:
    return hashlib.sha256(
        json.dumps(
            value, sort_keys=True, separators=(",", ":"), ensure_ascii=False
        ).encode()
    ).hexdigest()


def _instant(value) -> str | None:
    normalized = ensure_utc_datetime(value)
    return normalized.isoformat() if normalized else None


def reading_progress_version(
    user_id: str, source_type: str, source_id: str, progress: ContentProgress | None
) -> str:
    return _version(
        [
            user_id,
            source_type,
            source_id,
            None
            if progress is None
            else [
                progress.id,
                progress.anchor_kind,
                progress.anchor_index,
                _instant(progress.updated_at),
                _instant(progress.last_activity_at),
                bool(progress.is_completed),
                _instant(progress.completed_at),
            ],
        ]
    )


def _unavailable() -> None:
    raise ApplicationError(
        code="reading.progress_resolution_changed",
        status_code=409,
        safe_message="The reading position mapping has changed. Try again.",
    )


@dataclass(frozen=True)
class ReadingProgressResolution:
    response: ReadingProgressResolutionResponse
    metadata: progress_service.ContentUnitProgressMetadata
    progress: ContentProgress | None


async def resolve_reading_progress_state(
    db: AsyncSession,
    *,
    user_id: str,
    source_type: Literal["epub", "plain_text"],
    source_id: str,
    anchor: ContentAnchor,
    lock_for_replay: bool = False,
) -> ReadingProgressResolution:
    if source_type not in {"epub", "plain_text"}:
        raise HTTPException(
            status_code=400, detail="Unsupported reading progress source"
        )
    metadata = await progress_service.resolve_content_unit_progress_metadata(
        db,
        user_id=user_id,
        source_type=source_type,
        source_id=source_id,
        anchor_index=anchor.index,
        indexed_only=True,
    )
    locked_item_id = None
    if lock_for_replay:
        locked_item_id = await db.scalar(
            select(SourceItemUnit.source_item_id).where(
                SourceItemUnit.id == metadata.unit_id
            )
        )
        if (
            locked_item_id is None
            or await lock_content_publication(db, locked_item_id) is None
        ):
            _unavailable()
        # The alias map could have changed while acquiring the publication lock.
        metadata = await progress_service.resolve_content_unit_progress_metadata(
            db,
            user_id=user_id,
            source_type=source_type,
            source_id=source_id,
            anchor_index=anchor.index,
            indexed_only=True,
        )
    # Bind the exact resolved row, not a second lookup by a potentially ambiguous
    # source ID or ordinal. Recheck active content/access after alias resolution.
    row = (
        (
            await db.execute(
                select(
                    *source_unit_summary_columns(include_revision=True),
                    *source_item_summary_columns(),
                    SourceItem.updated_at.label("item_updated_at"),
                    ContentSource.source_id.label("content_source_id"),
                    ContentSource.source_type.label("content_source_type"),
                )
                .select_from(SourceItemUnit)
                .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
                .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
                .where(SourceItemUnit.id == metadata.unit_id)
                .where(accessible_indexed_item_clause(user_id))
                .where(SourceItemUnit.status == "active")
                .where(SourceItem.status == "active")
                .where(ContentSource.status == "active")
                .execution_options(populate_existing=True)
            )
        )
        .mappings()
        .first()
    )
    if row is None:
        _unavailable()
    unit = source_unit_summary_from_row(row)
    item = source_item_summary_from_row(row)
    if locked_item_id is not None and item.id != locked_item_id:
        _unavailable()
    if source_type == "epub" and not progress_service.indexed_epub_item_ready(
        item, row["content_source_id"], row["content_source_type"]
    ):
        raise HTTPException(status_code=404, detail="Reading unit not found")
    if (
        unit.source_type != source_type
        or unit.source_id != metadata.canonical_source_id
        or unit.progress_total != metadata.total
        or unit.progress_unit != metadata.progress_unit
    ):
        _unavailable()
    if source_type == "epub":
        artifact = item.active_epub_artifact_key
        if (
            not isinstance(artifact, str)
            or len(artifact) != 64
            or any(char not in "0123456789abcdef" for char in artifact)
            or unit.artifact_key != artifact
        ):
            _unavailable()
    else:
        artifact = item.checksum
        if not artifact:
            _unavailable()
    mapped = ContentAnchor(
        kind=anchor.kind,
        index=metadata.canonical_anchor_index
        if metadata.canonical_anchor_index is not None
        else anchor.index,
    )
    progress_service.validate_anchor_for_unit(
        anchor_kind=mapped.kind,
        anchor_index=mapped.index,
        expected_progress_unit=unit.progress_unit,
        total=metadata.total,
    )
    content_version = _version(
        [
            user_id,
            source_type,
            source_id,
            anchor.model_dump(),
            unit.id,
            unit.source_id,
            mapped.model_dump(),
            unit.progress_total,
            artifact,
            unit.indexed_generation,
            _instant(unit.indexed_at),
            _instant(unit.updated_at),
            _instant(row["item_updated_at"]),
        ]
    )
    progress = await progress_service.get_content_progress(
        db,
        user_id=user_id,
        source_type=source_type,
        source_id=unit.source_id,
    )
    if progress is not None:
        await db.refresh(progress)
    projected = project_content_progress(
        requested_source_type=source_type,
        requested_source_id=unit.source_id,
        progress=progress,
    )
    progress_version = reading_progress_version(
        user_id, source_type, unit.source_id, progress
    )
    projected.progress_version = progress_version
    response = ReadingProgressResolutionResponse(
        requested_source_id=source_id,
        source_type=source_type,
        source_id=unit.source_id,
        anchor=mapped,
        total=metadata.total,
        document_revision=artifact,
        content_version=content_version,
        progress_version=progress_version,
        progress=projected,
    )
    return ReadingProgressResolution(response, metadata, progress)


async def resolve_reading_progress(
    db: AsyncSession,
    *,
    user_id: str,
    source_type: Literal["epub", "plain_text"],
    source_id: str,
    anchor: ContentAnchor,
) -> ReadingProgressResolutionResponse:
    state = await resolve_reading_progress_state(
        db, user_id=user_id, source_type=source_type, source_id=source_id, anchor=anchor
    )
    return state.response
