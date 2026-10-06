from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.content.content_annotation_schemas import (
    ContentAnnotationCreateRequest,
    ContentAnnotationListResponse,
    ContentAnnotationResponse,
    LocalAnnotationReplayRequest,
    LocalAnnotationReplayResponse,
    LocalAnnotationSyncResponse,
)
from app.services.content.core import (
    content_annotation_service,
    local_annotation_service,
)


router = APIRouter()


@router.get("/api/content/annotations", response_model=ContentAnnotationListResponse)
async def get_content_annotations(
    source_type: str,
    source_id: str,
    document_revision: str | None = None,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> ContentAnnotationListResponse:
    rows = await content_annotation_service.list_annotations(
        db,
        user_id=user_id,
        source_type=source_type,
        source_id=source_id,
        document_revision=document_revision,
    )
    return ContentAnnotationListResponse(
        items=[content_annotation_service.to_response(row) for row in rows]
    )


@router.post("/api/content/annotations", response_model=ContentAnnotationResponse)
async def post_content_annotation(
    req: ContentAnnotationCreateRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> ContentAnnotationResponse:
    row = await content_annotation_service.create_annotation(
        db, user_id=user_id, req=req
    )
    return content_annotation_service.to_response(row)


@router.get(
    "/api/content/annotations/local", response_model=LocalAnnotationSyncResponse
)
async def get_local_content_annotations(
    source_id: str = Query(min_length=1, max_length=1024),
    document_revision: str = Query(pattern=r"^sha256:[a-f0-9]{64}$"),
    after_id: int | None = Query(default=None, gt=0),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> LocalAnnotationSyncResponse:
    return await local_annotation_service.sync_annotations(
        db,
        user_id=user_id,
        source_id=source_id,
        document_revision=document_revision,
        after_id=after_id,
    )


@router.post(
    "/api/content/annotations/local/replay",
    response_model=LocalAnnotationReplayResponse,
)
async def replay_local_content_annotation(
    req: LocalAnnotationReplayRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> LocalAnnotationReplayResponse:
    return await local_annotation_service.replay_annotation(
        db, user_id=user_id, req=req
    )


@router.delete("/api/content/annotations/{annotation_id}")
async def delete_content_annotation(
    annotation_id: int,
    document_revision: str | None = None,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    await content_annotation_service.delete_annotation(
        db,
        user_id=user_id,
        annotation_id=annotation_id,
        document_revision=document_revision,
    )
    return {"status": "ok"}
