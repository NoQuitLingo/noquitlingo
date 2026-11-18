from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import AsyncSessionFactory, get_async_session_factory, get_db
from app.models.content.content_note_schemas import (
    ContentNoteCreateRequest,
    ContentNoteDeleteResponse,
    ContentNoteListResponse,
    ContentNoteResponse,
    ContentNoteUpdateRequest,
    LocalNoteCommand,
    LocalNoteReceipt,
    ContentNoteSyncPage,
)
from app.services.content.core import content_note_service, content_progress_service


router = APIRouter(prefix="/api/content/notes", tags=["content-notes"])


@router.get("", response_model=ContentNoteListResponse)
async def get_content_notes(
    source_type: Literal["epub", "plain_text"],
    source_id: str = Query(min_length=1, max_length=512),
    scope: Literal["unit", "item"] = "unit",
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> ContentNoteListResponse:
    prepared_epub = await content_progress_service.prepare_epub_progress_metadata(
        session_factory, user_id=user_id, source_type=source_type, source_id=source_id
    )
    result = await content_note_service.list_notes(
        db,
        user_id=user_id,
        source_type=source_type,
        source_id=source_id,
        scope=scope,
        limit=limit,
        offset=offset,
        prepared_epub=prepared_epub,
    )
    return ContentNoteListResponse(
        scope=result.scope,
        resolved_source_id=result.resolved_source_id,
        item_id=result.item_id,
        total=result.total,
        limit=result.limit,
        offset=result.offset,
        items=[content_note_service.to_response(row) for row in result.rows],
    )


@router.post(
    "",
    response_model=ContentNoteResponse,
    status_code=status.HTTP_201_CREATED,
)
async def post_content_note(
    req: ContentNoteCreateRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> ContentNoteResponse:
    prepared_epub = await content_progress_service.prepare_epub_progress_metadata(
        session_factory,
        user_id=user_id,
        source_type=req.source_type,
        source_id=req.source_id,
    )
    row = await content_note_service.create_note(
        db,
        user_id=user_id,
        req=req,
        prepared_epub=prepared_epub,
    )
    return content_note_service.to_response(row)


@router.post("/local-command", response_model=LocalNoteReceipt)
async def replay_content_note(
    req: LocalNoteCommand,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
):
    prepared = None
    if req.command.action == "create":
        prepared = await content_progress_service.prepare_epub_progress_metadata(
            session_factory,
            user_id=user_id,
            source_type=req.command.value.source_type,
            source_id=req.command.value.source_id,
        )
    return await content_note_service.replay_local_note(
        db, user_id=user_id, request=req, prepared_epub=prepared
    )


@router.get("/sync", response_model=ContentNoteSyncPage)
async def sync_content_notes(
    after_id: UUID | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    return await content_note_service.sync_notes(
        db, user_id=user_id, after_id=str(after_id) if after_id else None, limit=limit
    )


@router.get("/{note_id}", response_model=ContentNoteResponse)
async def get_content_note(
    note_id: UUID,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> ContentNoteResponse:
    row = await content_note_service.get_note(
        db,
        user_id=user_id,
        note_id=note_id,
    )
    return content_note_service.to_response(row)


@router.patch("/{note_id}", response_model=ContentNoteResponse)
async def patch_content_note(
    note_id: UUID,
    req: ContentNoteUpdateRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> ContentNoteResponse:
    row = await content_note_service.update_note(
        db,
        user_id=user_id,
        note_id=note_id,
        req=req,
    )
    return content_note_service.to_response(row)


@router.delete("/{note_id}", response_model=ContentNoteDeleteResponse)
async def delete_content_note(
    note_id: UUID,
    expected_version: int = Query(ge=1),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> ContentNoteDeleteResponse:
    return await content_note_service.delete_note(
        db,
        user_id=user_id,
        note_id=note_id,
        expected_version=expected_version,
    )
