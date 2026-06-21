from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.content.content_annotation_schemas import (
    ContentAnnotationCreateRequest,
    ContentAnnotationListResponse,
    ContentAnnotationResponse,
)
from app.services.content.core import content_annotation_service


router = APIRouter()


@router.get("/api/content/annotations", response_model=ContentAnnotationListResponse)
async def get_content_annotations(
    source_type: str,
    source_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> ContentAnnotationListResponse:
    rows = await content_annotation_service.list_annotations(
        db,
        user_id=user_id,
        source_type=source_type,
        source_id=source_id,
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
    row = await content_annotation_service.create_annotation(db, user_id=user_id, req=req)
    return content_annotation_service.to_response(row)


@router.delete("/api/content/annotations/{annotation_id}")
async def delete_content_annotation(
    annotation_id: int,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    await content_annotation_service.delete_annotation(
        db,
        user_id=user_id,
        annotation_id=annotation_id,
    )
    return {"status": "ok"}
