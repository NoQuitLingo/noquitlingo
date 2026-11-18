from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

from fastapi import HTTPException
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.content.content_note_schemas import (
    ContentNoteAnchorInput,
    ContentNoteChapterLocator,
    ContentNoteCreateRequest,
    ContentNoteDeleteResponse,
    ContentNoteLocator,
    ContentNoteResponse,
    ContentNoteScope,
    ContentNoteSentenceLocator,
    ContentNoteTextRangeLocator,
    ContentNoteUpdateRequest,
    LocalNoteCommand,
    LocalNoteReceipt,
    ContentNoteSyncPage,
    ContentNoteSyncRow,
)
from app.models.orm import ContentNote
from app.services.content.core import content_progress_service
from app.services.core.observability import ApplicationError
from app.services.core.source_id import parse_source_id
from app.services.desktop_local_mutation_service import (
    append_desktop_local_mutation_without_commit,
)


SUPPORTED_NOTE_SOURCE_TYPES = {"epub", "plain_text"}
_SELECTOR_CONTEXT_LENGTH = 64
_LOCATOR_CONTEXT_FIELDS = (
    "document_path",
    "href",
    "toc_href",
    "start_fragment",
    "end_fragment",
)


@dataclass(frozen=True)
class ContentNoteListResult:
    scope: ContentNoteScope
    resolved_source_id: str
    item_id: str
    total: int
    limit: int
    offset: int
    rows: list[ContentNote]


def _not_found() -> HTTPException:
    return HTTPException(status_code=404, detail="Content note not found.")


def _version_conflict(
    *, expected_version: int, current_version: int
) -> ApplicationError:
    return ApplicationError(
        code="content_note.version_conflict",
        status_code=409,
        safe_message="The note changed before this update could be saved.",
        safe_params={
            "expected_version": expected_version,
            "current_version": current_version,
        },
    )


def _parse_item_id(*, source_type: str, source_id: str) -> str:
    parsed = parse_source_id(source_id)
    if parsed is None or parsed.source_type != source_type or parsed.unit_index < 0:
        raise HTTPException(status_code=400, detail="Invalid content note source_id.")
    return parsed.item_id


def _locator_context(
    raw_context: dict[str, object] | None,
    *,
    sentence_index: int | None,
) -> dict[str, Any]:
    context = dict(raw_context or {})
    result = {
        field: str(context[field])
        for field in _LOCATOR_CONTEXT_FIELDS
        if context.get(field) not in (None, "")
    }
    if sentence_index is not None:
        try:
            physical_sentence_index = int(context["physical_sentence_start"]) + int(
                sentence_index
            )
        except (KeyError, TypeError, ValueError):
            pass
        else:
            if physical_sentence_index >= 0:
                result["physical_sentence_index"] = physical_sentence_index
    return result


def _render_hint(anchor: ContentNoteAnchorInput) -> dict[str, str] | None:
    if anchor.render_hint is None:
        return None
    return anchor.render_hint.model_dump(mode="json", exclude_none=True)


async def _resolve_note_source(
    db: AsyncSession,
    *,
    user_id: str,
    source_type: str,
    source_id: str,
    anchor_index: int | None,
    prepared_epub: content_progress_service.PreparedEpubProgressMetadata | None = None,
) -> tuple[content_progress_service.ContentUnitProgressMetadata, int | None, str]:
    if source_type not in SUPPORTED_NOTE_SOURCE_TYPES:
        raise HTTPException(
            status_code=400,
            detail="Content notes currently support EPUB and plain-text reading units.",
        )
    metadata = await content_progress_service.resolve_content_unit_progress_metadata(
        db,
        user_id=user_id,
        source_type=source_type,
        source_id=source_id,
        anchor_index=anchor_index,
        **({"prepared_epub": prepared_epub} if prepared_epub is not None else {}),
    )
    if metadata.progress_unit != "sentence":
        raise HTTPException(
            status_code=400,
            detail="Content notes require a sentence-based reading unit.",
        )
    canonical_anchor_index = (
        metadata.canonical_anchor_index
        if metadata.canonical_anchor_index is not None
        else anchor_index
    )
    if canonical_anchor_index is not None:
        content_progress_service.validate_anchor_for_unit(
            anchor_kind="sentence",
            anchor_index=canonical_anchor_index,
            expected_progress_unit=metadata.progress_unit,
            total=metadata.total,
        )
    item_id = _parse_item_id(
        source_type=source_type,
        source_id=metadata.canonical_source_id,
    )
    return metadata, canonical_anchor_index, item_id


def _build_locator(
    *,
    anchor: ContentNoteAnchorInput,
    canonical_anchor_index: int | None,
    total_sentences: int,
    raw_context: dict[str, object] | None,
) -> tuple[ContentNoteLocator, str | None]:
    render_hint = _render_hint(anchor)
    if anchor.kind == "chapter":
        locator = ContentNoteChapterLocator(
            kind="chapter",
            render_hint=render_hint,
            **_locator_context(raw_context, sentence_index=None),
        )
        return locator, None

    if canonical_anchor_index is None:
        raise HTTPException(
            status_code=400, detail="Sentence anchor could not be resolved."
        )
    context = _locator_context(
        raw_context,
        sentence_index=canonical_anchor_index,
    )
    if anchor.kind == "sentence":
        locator = ContentNoteSentenceLocator(
            kind="sentence",
            sentence_index=canonical_anchor_index,
            total_sentences=total_sentences,
            sentence_text=anchor.sentence_text,
            render_hint=render_hint,
            **context,
        )
        return locator, anchor.sentence_text

    exact = anchor.sentence_text[anchor.start_offset : anchor.end_offset]
    prefix = anchor.sentence_text[
        max(0, anchor.start_offset - _SELECTOR_CONTEXT_LENGTH) : anchor.start_offset
    ]
    suffix = anchor.sentence_text[
        anchor.end_offset : anchor.end_offset + _SELECTOR_CONTEXT_LENGTH
    ]
    locator = ContentNoteTextRangeLocator(
        kind="text_range",
        sentence_index=canonical_anchor_index,
        total_sentences=total_sentences,
        sentence_text=anchor.sentence_text,
        start_offset=anchor.start_offset,
        end_offset=anchor.end_offset,
        offset_unit=anchor.offset_unit,
        exact=exact,
        prefix=prefix or None,
        suffix=suffix or None,
        render_hint=render_hint,
        **context,
    )
    return locator, exact


def to_response(row: ContentNote) -> ContentNoteResponse:
    return ContentNoteResponse.model_validate(row)


async def _record_note_mutation(
    db: AsyncSession,
    *,
    user_id: str,
    note_id: str,
    operation: str,
    version: int,
    payload: dict[str, Any],
    base_version: int | None,
) -> None:
    await append_desktop_local_mutation_without_commit(
        db,
        user_id=user_id,
        mutation_class="versioned_user_authored_record",
        domain="content",
        entity_type="note",
        entity_id=note_id,
        operation=operation,
        payload=payload,
        base_version=str(base_version) if base_version is not None else None,
        command_id=f"content-note:{note_id}:v{version}:{operation}",
    )


async def replay_local_note(
    db, *, user_id: str, request: LocalNoteCommand, prepared_epub=None
):
    from app.services.core.local_command_receipts import claim_local_command

    receipt, fresh = await claim_local_command(
        db,
        user_id=user_id,
        operation_id=request.operation_id,
        domain="content-notes",
        payload=request.model_dump(mode="json"),
    )
    if not fresh:
        return LocalNoteReceipt.model_validate(receipt.result)
    command = request.command
    result = LocalNoteReceipt(operation_id=request.operation_id)
    if command.action == "create":
        if command.value.id is None:
            raise HTTPException(status_code=422, detail="local_note_id_required")
        row = await create_note(
            db,
            user_id=user_id,
            req=command.value,
            prepared_epub=prepared_epub,
            commit=False,
        )
        result.note = to_response(row)
    elif command.action == "update":
        row = await update_note(
            db,
            user_id=user_id,
            note_id=command.note_id,
            req=command.value,
            commit=False,
        )
        result.note = to_response(row)
    else:
        result.tombstone = await delete_note(
            db,
            user_id=user_id,
            note_id=command.note_id,
            expected_version=command.expected_version,
            commit=False,
        )
    receipt.result = result.model_dump(mode="json")
    await db.commit()
    return result


async def sync_notes(
    db: AsyncSession, *, user_id: str, after_id: str | None, limit: int
) -> ContentNoteSyncPage:
    query = select(ContentNote).where(ContentNote.user_id == user_id)
    if after_id is not None:
        query = query.where(ContentNote.id > after_id)
    rows = list(
        (await db.scalars(query.order_by(ContentNote.id).limit(limit + 1))).all()
    )
    selected = rows[:limit]
    return ContentNoteSyncPage(
        items=[
            ContentNoteSyncRow(
                id=row.id,
                source_type=row.source_type,
                source_id=row.source_id,
                version=row.version,
                note=to_response(row) if row.deleted_at is None else None,
                deleted_at=row.deleted_at,
            )
            for row in selected
        ],
        next_id=selected[-1].id if len(rows) > limit else None,
    )


async def list_notes(
    db: AsyncSession,
    *,
    user_id: str,
    source_type: str,
    source_id: str,
    scope: ContentNoteScope,
    limit: int,
    offset: int,
    prepared_epub: content_progress_service.PreparedEpubProgressMetadata | None = None,
) -> ContentNoteListResult:
    metadata, _, item_id = await _resolve_note_source(
        db,
        user_id=user_id,
        source_type=source_type,
        source_id=source_id,
        anchor_index=None,
        prepared_epub=prepared_epub,
    )
    filters = [
        ContentNote.user_id == user_id,
        ContentNote.source_type == source_type,
        ContentNote.deleted_at.is_(None),
    ]
    if scope == "item":
        filters.append(ContentNote.item_id == item_id)
    else:
        filters.append(ContentNote.source_id == metadata.canonical_source_id)

    total = await db.scalar(select(func.count(ContentNote.id)).where(*filters))
    rows = list(
        (
            await db.scalars(
                select(ContentNote)
                .where(*filters)
                .order_by(ContentNote.updated_at.desc(), ContentNote.id.desc())
                .limit(limit)
                .offset(offset)
            )
        ).all()
    )
    return ContentNoteListResult(
        scope=scope,
        resolved_source_id=metadata.canonical_source_id,
        item_id=item_id,
        total=int(total or 0),
        limit=limit,
        offset=offset,
        rows=rows,
    )


async def get_note(
    db: AsyncSession,
    *,
    user_id: str,
    note_id: UUID | str,
) -> ContentNote:
    row = await db.scalar(
        select(ContentNote).where(
            ContentNote.id == str(note_id),
            ContentNote.user_id == user_id,
            ContentNote.deleted_at.is_(None),
        )
    )
    if row is None:
        raise _not_found()
    return row


async def create_note(
    db: AsyncSession,
    *,
    user_id: str,
    req: ContentNoteCreateRequest,
    commit: bool = True,
    prepared_epub: content_progress_service.PreparedEpubProgressMetadata | None = None,
) -> ContentNote:
    requested_anchor_index = (
        req.anchor.sentence_index if req.anchor.kind != "chapter" else None
    )
    metadata, canonical_anchor_index, item_id = await _resolve_note_source(
        db,
        user_id=user_id,
        source_type=req.source_type,
        source_id=req.source_id,
        anchor_index=requested_anchor_index,
        prepared_epub=prepared_epub,
    )
    locator, quote = _build_locator(
        anchor=req.anchor,
        canonical_anchor_index=canonical_anchor_index,
        total_sentences=metadata.total,
        raw_context=metadata.locator_context,
    )
    note_id = str(req.id or uuid4())
    existing = await db.scalar(select(ContentNote).where(ContentNote.id == note_id))
    if existing is not None:
        raise ApplicationError(
            code="content_note.id_conflict",
            status_code=409,
            safe_message="A note with this identifier already exists.",
            safe_params={"id": note_id},
        )

    row = ContentNote(
        id=note_id,
        user_id=user_id,
        source_type=req.source_type,
        source_id=metadata.canonical_source_id,
        item_id=item_id,
        body=req.body,
        quote=quote,
        locator=locator.model_dump(mode="json", exclude_none=True),
        version=1,
    )
    try:
        db.add(row)
        await db.flush()
        await db.refresh(row)
        await _record_note_mutation(
            db,
            user_id=user_id,
            note_id=row.id,
            operation="create",
            version=row.version,
            payload=to_response(row).model_dump(mode="json"),
            base_version=None,
        )
        if commit:
            await db.commit()
            await db.refresh(row)
    except IntegrityError as exc:
        await db.rollback()
        raise ApplicationError(
            code="content_note.id_conflict",
            status_code=409,
            safe_message="A note with this identifier already exists.",
            safe_params={"id": note_id},
        ) from exc
    except Exception:
        await db.rollback()
        raise
    return row


async def update_note(
    db: AsyncSession,
    *,
    user_id: str,
    note_id: UUID | str,
    req: ContentNoteUpdateRequest,
    commit: bool = True,
) -> ContentNote:
    row = await get_note(db, user_id=user_id, note_id=note_id)
    if row.version != req.expected_version:
        raise _version_conflict(
            expected_version=req.expected_version,
            current_version=row.version,
        )
    if row.body == req.body:
        return row

    resolved_note_id = row.id
    now = utc_now()
    try:
        result = await db.execute(
            update(ContentNote)
            .where(
                ContentNote.id == resolved_note_id,
                ContentNote.user_id == user_id,
                ContentNote.deleted_at.is_(None),
                ContentNote.version == req.expected_version,
            )
            .values(
                body=req.body,
                version=req.expected_version + 1,
                updated_at=now,
            )
            .execution_options(synchronize_session=False)
        )
        if result.rowcount != 1:
            await db.rollback()
            current = await db.scalar(
                select(ContentNote).where(
                    ContentNote.id == resolved_note_id,
                    ContentNote.user_id == user_id,
                    ContentNote.deleted_at.is_(None),
                )
            )
            if current is None:
                raise _not_found()
            raise _version_conflict(
                expected_version=req.expected_version,
                current_version=current.version,
            )
        await db.refresh(row)
        await _record_note_mutation(
            db,
            user_id=user_id,
            note_id=resolved_note_id,
            operation="update",
            version=row.version,
            payload=to_response(row).model_dump(mode="json"),
            base_version=req.expected_version,
        )
        if commit:
            await db.commit()
            await db.refresh(row)
    except Exception:
        await db.rollback()
        raise
    return row


async def delete_note(
    db: AsyncSession,
    *,
    user_id: str,
    note_id: UUID | str,
    expected_version: int,
    commit: bool = True,
) -> ContentNoteDeleteResponse:
    row = await get_note(db, user_id=user_id, note_id=note_id)
    if row.version != expected_version:
        raise _version_conflict(
            expected_version=expected_version,
            current_version=row.version,
        )

    resolved_note_id = row.id
    now = utc_now()
    next_version = expected_version + 1
    try:
        result = await db.execute(
            update(ContentNote)
            .where(
                ContentNote.id == resolved_note_id,
                ContentNote.user_id == user_id,
                ContentNote.deleted_at.is_(None),
                ContentNote.version == expected_version,
            )
            .values(
                version=next_version,
                updated_at=now,
                deleted_at=now,
            )
            .execution_options(synchronize_session=False)
        )
        if result.rowcount != 1:
            await db.rollback()
            current = await db.scalar(
                select(ContentNote).where(
                    ContentNote.id == resolved_note_id,
                    ContentNote.user_id == user_id,
                    ContentNote.deleted_at.is_(None),
                )
            )
            if current is None:
                raise _not_found()
            raise _version_conflict(
                expected_version=expected_version,
                current_version=current.version,
            )
        await db.refresh(row)
        response = ContentNoteDeleteResponse(
            id=UUID(resolved_note_id),
            version=next_version,
            deleted_at=now,
        )
        await _record_note_mutation(
            db,
            user_id=user_id,
            note_id=resolved_note_id,
            operation="delete",
            version=next_version,
            payload=response.model_dump(mode="json"),
            base_version=expected_version,
        )
        if commit:
            await db.commit()
    except Exception:
        await db.rollback()
        raise
    return response
