from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.content.content_annotation_schemas import (
    ContentAnnotationCreateRequest,
    ContentAnnotationResponse,
)
from app.models.orm import ContentAnnotation
from app.services.content.index import content_index_query_service
from app.services.core.observability import ApplicationError
from app.services.core.source_id import parse_strict_source_id
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)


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
            ContentAnnotation.deleted_at.is_(None),
        )
        .order_by(ContentAnnotation.page_index, ContentAnnotation.id)
    )
    return list(result.scalars().all())


async def create_annotation(
    db: AsyncSession,
    *,
    user_id: str,
    req: ContentAnnotationCreateRequest,
    client_id: str | None = None,
    command_id: str | None = None,
    commit: bool = True,
) -> ContentAnnotation:
    try:
        row = await _create_annotation(
            db, user_id=user_id, req=req, client_id=client_id
        )
        await _record_mutation(db, row=row, operation="create", command_id=command_id)
        if commit:
            await db.commit()
        return row
    except BaseException:
        if commit:
            await db.rollback()
        raise


async def _create_annotation(
    db: AsyncSession,
    *,
    user_id: str,
    req: ContentAnnotationCreateRequest,
    client_id: str | None,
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
        raise ApplicationError(
            code="pdf.revision_required",
            status_code=422,
            safe_message="A PDF document revision is required.",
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

    if client_id is not None:
        existing = await db.scalar(
            select(ContentAnnotation.id).where(
                ContentAnnotation.user_id == user_id,
                ContentAnnotation.client_id == client_id,
            )
        )
        if existing is not None:
            raise HTTPException(status_code=409, detail="annotation_client_id_conflict")

    row = ContentAnnotation(
        client_id=client_id,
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
    await db.flush()
    await db.refresh(row)
    return row


async def delete_annotation(
    db: AsyncSession,
    *,
    user_id: str,
    annotation_id: int,
    document_revision: str | None,
    command_id: str | None = None,
    commit: bool = True,
) -> ContentAnnotation:
    try:
        row, changed = await _delete_annotation(
            db,
            user_id=user_id,
            annotation_id=annotation_id,
            document_revision=document_revision,
        )
        if changed:
            await _record_mutation(
                db, row=row, operation="delete", command_id=command_id
            )
        if commit:
            await db.commit()
        return row
    except BaseException:
        if commit:
            await db.rollback()
        raise


async def _delete_annotation(
    db: AsyncSession,
    *,
    user_id: str,
    annotation_id: int,
    document_revision: str | None,
) -> tuple[ContentAnnotation, bool]:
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
            raise ApplicationError(
                code="pdf.revision_required",
                status_code=422,
                safe_message="A PDF document revision is required.",
            )
        resource = await _resolve_pdf_resource(
            db,
            user_id=user_id,
            source_id=row.source_id,
            requested_revision=document_revision,
            lock_for_write=True,
        )
        await db.refresh(row)
        if row.document_revision != resource.document_revision:
            raise content_index_query_service.pdf_revision_changed_error(resource)
    if row.deleted_at is not None:
        return row, False
    row.deleted_at = utc_now()
    await db.flush()
    await db.refresh(row)
    return row, True


async def _record_mutation(
    db: AsyncSession,
    *,
    row: ContentAnnotation,
    operation: str,
    command_id: str | None,
) -> None:
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=row.user_id,
        mutation_class="versioned_user_authored_record",
        domain="content",
        entity_type="annotation",
        entity_id=str(row.id),
        operation=operation,
        payload=to_response(row).model_dump(mode="json"),
        client_mutation_id=command_id,
        commit=False,
    )


def to_response(row: ContentAnnotation) -> ContentAnnotationResponse:
    return ContentAnnotationResponse.model_validate(row)
