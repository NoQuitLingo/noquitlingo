"""Exact-revision PDF annotation replay and numeric-ID tombstone snapshots."""

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.content_annotation_schemas import (
    LocalAnnotationCreate,
    LocalAnnotationReplayRequest,
    LocalAnnotationReplayResponse,
    LocalAnnotationSyncResponse,
)
from app.models.content.content_orm import ContentAnnotation
from app.services.content.core import content_annotation_service as owner
from app.services.core.local_command_receipts import claim_local_command


async def sync_annotations(
    db: AsyncSession,
    *,
    user_id: str,
    source_id: str,
    document_revision: str,
    after_id: int | None = None,
) -> LocalAnnotationSyncResponse:
    resource = await owner._resolve_pdf_resource(
        db,
        user_id=user_id,
        source_id=source_id,
        requested_revision=document_revision,
    )
    rows = list(
        (
            await db.scalars(
                select(ContentAnnotation)
                .where(
                    ContentAnnotation.user_id == user_id,
                    ContentAnnotation.source_type == "pdf",
                    ContentAnnotation.source_id == source_id,
                    ContentAnnotation.document_revision == resource.document_revision,
                    ContentAnnotation.id > (after_id or 0),
                )
                .order_by(ContentAnnotation.id)
                .limit(101)
            )
        ).all()
    )
    page = rows[:100]
    # Each new snapshot starts at zero: deleting an earlier ID is not a new ID.
    return LocalAnnotationSyncResponse(
        items=[owner.to_response(row) for row in page],
        next_id=page[-1].id if len(rows) > 100 else None,
    )


async def replay_annotation(
    db: AsyncSession,
    *,
    user_id: str,
    req: LocalAnnotationReplayRequest,
) -> LocalAnnotationReplayResponse:
    operation_id = str(req.operation_id)
    command = req.command
    payload = command.model_dump(mode="json")
    payload["version"] = req.version
    try:
        receipt, fresh = await claim_local_command(
            db,
            user_id=user_id,
            operation_id=operation_id,
            domain="pdf-annotations",
            payload=payload,
        )
        if not fresh:
            response = LocalAnnotationReplayResponse.model_validate(receipt.result)
            await db.commit()
            return response

        command_id = f"annotation:{operation_id}"
        if isinstance(command, LocalAnnotationCreate):
            row = await owner.create_annotation(
                db,
                user_id=user_id,
                req=command.value,
                client_id=str(command.client_id),
                command_id=command_id,
                commit=False,
            )
        else:
            resource = await owner._resolve_pdf_resource(
                db,
                user_id=user_id,
                source_id=command.source_id,
                requested_revision=command.document_revision,
                lock_for_write=True,
            )
            identity = (
                ContentAnnotation.id == command.annotation_id
                if command.annotation_id is not None
                else ContentAnnotation.client_id == str(command.client_id)
            )
            row = await db.scalar(
                select(ContentAnnotation)
                .where(
                    ContentAnnotation.user_id == user_id,
                    ContentAnnotation.source_type == "pdf",
                    ContentAnnotation.source_id == command.source_id,
                    ContentAnnotation.document_revision == resource.document_revision,
                    identity,
                )
                .execution_options(populate_existing=True)
            )
            if row is None:
                raise HTTPException(status_code=404, detail="Annotation not found.")
            row = await owner.delete_annotation(
                db,
                user_id=user_id,
                annotation_id=row.id,
                document_revision=command.document_revision,
                command_id=command_id,
                commit=False,
            )

        response = LocalAnnotationReplayResponse(
            operation_id=operation_id, annotation=owner.to_response(row)
        )
        receipt.result = response.model_dump(mode="json")
        await db.commit()
        return response
    except IntegrityError as exc:
        await db.rollback()
        # Different source locks can race on the account-wide stable UUID.
        # Only this unique-key failure maps to the domain conflict.
        message = str(exc.orig)
        if isinstance(command, LocalAnnotationCreate) and (
            "uq_content_annotations_user_client_id" in message
            or "UNIQUE constraint failed: content_annotations.user_id, "
            "content_annotations.client_id"
            in message
        ):
            raise HTTPException(
                status_code=409, detail="annotation_client_id_conflict"
            ) from None
        raise
    except BaseException:
        await db.rollback()
        raise
