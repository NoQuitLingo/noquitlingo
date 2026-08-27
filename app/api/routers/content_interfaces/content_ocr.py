from fastapi import APIRouter, Depends, HTTPException
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.content.content_schemas import (
    ContentOcrJobCreateRequest,
    ContentOcrJobResponse,
    ContentOcrJobStatusResponse,
    ContentOcrResponse,
    ContentOcrScanRequest,
    ContentOcrTarget,
)
from app.services.content.ocr.content_ocr_job_service import ContentOcrJobService
from app.services.content.ocr.content_ocr_service import (
    ContentOcrError,
    ContentOcrService,
)
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)

router = APIRouter()
content_ocr_service = ContentOcrService()
content_ocr_job_service = ContentOcrJobService(ocr_service=content_ocr_service)


def _map_ocr_error(exc: ContentOcrError) -> HTTPException:
    retry_after_seconds = getattr(exc, "retry_after_seconds", None)
    return HTTPException(
        status_code=exc.status_code,
        detail=getattr(exc, "detail", str(exc)),
        headers=(
            {"Retry-After": str(retry_after_seconds)}
            if retry_after_seconds is not None
            else None
        ),
    )


@router.get("/api/content/ocr", response_model=ContentOcrResponse)
async def get_content_ocr(
    source_id: str,
    target_kind: str,
    target_id: str,
    document_revision: str | None = None,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        target = ContentOcrTarget(kind=target_kind, id=target_id)
        return await content_ocr_service.get_status(
            source_id=source_id,
            target=target,
            user_id=user_id,
            db=db,
            expected_document_revision=document_revision,
        )
    except ValidationError as exc:
        raise HTTPException(status_code=400, detail="Invalid OCR target") from exc
    except ContentOcrError as exc:
        raise _map_ocr_error(exc) from exc


@router.post("/api/content/ocr/scan", response_model=ContentOcrResponse)
async def scan_content_ocr(
    request: ContentOcrScanRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        response = await content_ocr_service.scan(
            source_id=request.source_id,
            target=request.target,
            trigger=request.trigger,
            force=request.force,
            user_id=user_id,
            db=db,
            expected_document_revision=request.document_revision,
        )
        await record_desktop_local_mutation_if_enabled(
            db,
            user_id=user_id,
            mutation_class="provider_job",
            domain="content_ocr",
            entity_type="target_scan",
            entity_id=f"{request.source_id}:{request.target.kind}:{request.target.id}",
            operation="scan",
            payload={
                "source_id": request.source_id,
                "target": request.target.model_dump(mode="json"),
                "trigger": request.trigger,
                "force": request.force,
                "status": response.status,
                "job_id": response.job_id,
                "provider_upload_policy": "requires_configured_provider",
            },
        )
        return response
    except ContentOcrError as exc:
        raise _map_ocr_error(exc) from exc


@router.post("/api/content/ocr/jobs", response_model=ContentOcrJobResponse)
async def start_content_ocr_job(
    request: ContentOcrJobCreateRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        if request.scope != "item":
            raise HTTPException(status_code=400, detail="Unsupported OCR job scope")
        response = await content_ocr_job_service.start_item_job(
            db,
            user_id=user_id,
            source_id=request.source_id,
            force=request.force,
        )
        await record_desktop_local_mutation_if_enabled(
            db,
            user_id=user_id,
            mutation_class="provider_job",
            domain="content_ocr",
            entity_type="item_job",
            entity_id=str(response.job_id),
            operation="start",
            payload={
                "job_id": response.job_id,
                "source_id": response.source_id,
                "source_type": response.source_type,
                "scope": response.scope,
                "trigger": response.trigger,
                "status": response.status,
                "force": request.force,
                "provider_upload_policy": "requires_configured_provider",
            },
        )
        return response
    except ContentOcrError as exc:
        raise _map_ocr_error(exc) from exc


@router.get("/api/content/ocr/jobs", response_model=ContentOcrJobStatusResponse)
async def get_content_ocr_job(
    source_id: str,
    scope: str = "item",
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        if scope != "item":
            raise HTTPException(status_code=400, detail="Unsupported OCR job scope")
        return await content_ocr_job_service.get_latest_item_job(
            db,
            user_id=user_id,
            source_id=source_id,
        )
    except ContentOcrError as exc:
        raise _map_ocr_error(exc) from exc
