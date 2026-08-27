from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.content_annotation_schemas import (
    ContentAnnotationCreateRequest,
    ContentAnnotationResponse,
)
from app.models.orm import ContentAnnotation
from app.services.content.index import content_index_query_service
from app.services.core.source_id import parse_strict_source_id


SUPPORTED_SOURCE_TYPE = "pdf"
SUPPORTED_ANNOTATION_TYPE = "highlight"


async def _resolve_pdf_resource(
    db: AsyncSession,
    *,
    user_id: str,
    source_id: str,
    requested_revision: str | None,
    lock_for_write: bool = False,
) -> content_index_query_service.IndexedPdfResource:
    parsed = parse_strict_source_id(source_id)
    if (
        parsed is None
        or parsed.source_type != SUPPORTED_SOURCE_TYPE
        or parsed.unit_index != 0
    ):
        raise HTTPException(status_code=400, detail="Invalid PDF source_id.")
    resource = await content_index_query_service.resolve_indexed_pdf_resource(
        db,
        user_id=user_id,
        item_reference=parsed.item_id,
    )
    if resource is None:
        raise HTTPException(status_code=404, detail="PDF source not found.")
    content_index_query_service.require_pdf_document_revision(
        resource,
        requested_revision,
    )
    if lock_for_write:
        resource = await content_index_query_service.lock_indexed_pdf_revision(
            db,
            user_id=user_id,
            item_reference=parsed.item_id,
            expected_revision=resource.document_revision,
        )
    return resource


async def list_annotations(
    db: AsyncSession,
    *,
    user_id: str,
    source_type: str,
    source_id: str,
    document_revision: str | None = None,
) -> list[ContentAnnotation]:
    if source_type != SUPPORTED_SOURCE_TYPE:
        raise HTTPException(
            status_code=400, detail="Only PDF highlights are supported."
        )
    resource = await _resolve_pdf_resource(
        db,
        user_id=user_id,
        source_id=source_id,
        requested_revision=document_revision,
    )
    result = await db.execute(
        select(ContentAnnotation)
        .where(
            ContentAnnotation.user_id == user_id,
            ContentAnnotation.source_type == source_type,
            ContentAnnotation.source_id == source_id,
            ContentAnnotation.document_revision == resource.document_revision,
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
    if (
        req.source_type != SUPPORTED_SOURCE_TYPE
        or req.annotation_type != SUPPORTED_ANNOTATION_TYPE
    ):
        raise HTTPException(
            status_code=400, detail="Only PDF highlights are supported."
        )
    text = req.text.strip()
    if not text:
        raise HTTPException(status_code=422, detail="Annotation text cannot be empty.")
    if req.document_revision is None:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "pdf_revision_required",
                "message": "document_revision is required for PDF highlights.",
            },
        )

    resource = await _resolve_pdf_resource(
        db,
        user_id=user_id,
        source_id=req.source_id,
        requested_revision=req.document_revision,
        lock_for_write=True,
    )
    if req.page_index >= resource.page_count:
        raise HTTPException(
            status_code=400, detail="PDF highlight page is out of range."
        )

    row = ContentAnnotation(
        user_id=user_id,
        source_type=req.source_type,
        source_id=req.source_id,
        annotation_type=req.annotation_type,
        document_revision=resource.document_revision,
        page_index=req.page_index,
        text=text,
        rects=[rect.model_dump(mode="json") for rect in req.rects],
        color=req.color,
        coordinate_space=req.coordinate_space,
        page_box=req.page_box,
        page_x=req.page_x,
        page_y=req.page_y,
        page_width=req.page_width,
        page_height=req.page_height,
        page_user_unit=req.page_user_unit,
        page_rotation=req.page_rotation,
        pdf_quad_points=[point.model_dump(mode="json") for point in req.pdf_quad_points]
        if req.pdf_quad_points is not None
        else None,
        selector=(
            req.selector.model_dump(mode="json") if req.selector is not None else None
        ),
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
    document_revision: str | None,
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
    if row.source_type == SUPPORTED_SOURCE_TYPE:
        if document_revision is None:
            raise HTTPException(
                status_code=422,
                detail={
                    "code": "pdf_revision_required",
                    "message": "document_revision is required for PDF highlights.",
                },
            )
        resource = await _resolve_pdf_resource(
            db,
            user_id=user_id,
            source_id=row.source_id,
            requested_revision=document_revision,
            lock_for_write=True,
        )
        if row.document_revision != resource.document_revision:
            raise content_index_query_service.pdf_revision_changed_error(resource)
    await db.delete(row)
    await db.commit()


def to_response(row: ContentAnnotation) -> ContentAnnotationResponse:
    return ContentAnnotationResponse.model_validate(row)
