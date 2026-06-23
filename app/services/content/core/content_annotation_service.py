from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.content_annotation_schemas import (
    ContentAnnotationCreateRequest,
    ContentAnnotationResponse,
)
from app.models.orm import ContentAnnotation, SourceItemUnit


SUPPORTED_SOURCE_TYPE = "pdf"
SUPPORTED_ANNOTATION_TYPE = "highlight"


async def _get_pdf_page_count(db: AsyncSession, *, source_id: str) -> int | None:
    result = await db.execute(
        select(SourceItemUnit).where(
            SourceItemUnit.source_type == SUPPORTED_SOURCE_TYPE,
            SourceItemUnit.source_id == source_id,
            SourceItemUnit.status == "active",
        )
    )
    unit = result.scalar_one_or_none()
    if unit is None:
        return None
    if unit.progress_total and unit.progress_total > 0:
        return int(unit.progress_total)
    page_count = (unit.detail_json or {}).get("page_count")
    return int(page_count) if isinstance(page_count, int) and page_count > 0 else None


async def list_annotations(
    db: AsyncSession,
    *,
    user_id: str,
    source_type: str,
    source_id: str,
) -> list[ContentAnnotation]:
    if source_type != SUPPORTED_SOURCE_TYPE:
        raise HTTPException(status_code=400, detail="Only PDF highlights are supported.")
    result = await db.execute(
        select(ContentAnnotation)
        .where(
            ContentAnnotation.user_id == user_id,
            ContentAnnotation.source_type == source_type,
            ContentAnnotation.source_id == source_id,
        )
        .order_by(ContentAnnotation.page_index, ContentAnnotation.id)
    )
    return list(result.scalars().all())


async def create_annotation(
    db: AsyncSession,
    *,
    user_id: str,
    req: ContentAnnotationCreateRequest,
) -> ContentAnnotation:
    if req.source_type != SUPPORTED_SOURCE_TYPE or req.annotation_type != SUPPORTED_ANNOTATION_TYPE:
        raise HTTPException(status_code=400, detail="Only PDF highlights are supported.")
    text = req.text.strip()
    if not text:
        raise HTTPException(status_code=422, detail="Annotation text cannot be empty.")

    page_count = await _get_pdf_page_count(db, source_id=req.source_id)
    if page_count is None:
        raise HTTPException(status_code=404, detail="PDF source not found.")
    if req.page_index >= page_count:
        raise HTTPException(status_code=400, detail="PDF highlight page is out of range.")

    row = ContentAnnotation(
        user_id=user_id,
        source_type=req.source_type,
        source_id=req.source_id,
        annotation_type=req.annotation_type,
        page_index=req.page_index,
        text=text,
        rects=[rect.model_dump(mode="json") for rect in req.rects],
        color=req.color,
        coordinate_space=req.coordinate_space,
        page_box=req.page_box,
        page_width=req.page_width,
        page_height=req.page_height,
        page_rotation=req.page_rotation,
        pdf_quad_points=[point.model_dump(mode="json") for point in req.pdf_quad_points]
        if req.pdf_quad_points is not None
        else None,
        selector=req.selector.model_dump(mode="json") if req.selector is not None else None,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return row


async def delete_annotation(
    db: AsyncSession,
    *,
    user_id: str,
    annotation_id: int,
) -> None:
    result = await db.execute(
        select(ContentAnnotation).where(
            ContentAnnotation.id == annotation_id,
            ContentAnnotation.user_id == user_id,
        )
    )
    row = result.scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Annotation not found.")
    await db.delete(row)
    await db.commit()


def to_response(row: ContentAnnotation) -> ContentAnnotationResponse:
    return ContentAnnotationResponse.model_validate(row)
