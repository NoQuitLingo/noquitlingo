from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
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
from app.services.content.ocr.capabilities import content_ocr_available
from app.services.content.ocr.content_ocr_job_service import ContentOcrJobService
from app.services.content.ocr.content_ocr_service import (
    ContentOcrError,
    ContentOcrService,
    ContentOcrUnavailable,
)
from app.services.core.feature_access import require_feature
from app.services.core.observability import ApplicationError
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)

router = APIRouter()
content_ocr_service = ContentOcrService()
content_ocr_job_service = ContentOcrJobService(ocr_service=content_ocr_service)


def get_content_ocr_service(request: Request):
    runtime = getattr(request.app.state, "content_runtime", None)
    return getattr(runtime, "ocr", None) or content_ocr_service


def get_content_ocr_jobs(request: Request):
    runtime = getattr(request.app.state, "content_runtime", None)
    return getattr(runtime, "ocr_jobs", None) or content_ocr_job_service


_OCR_ERROR_CONTRACTS = {
    "content_ocr_overloaded": (
        "content.ocr.overloaded",
        "OCR processing is busy. Try again shortly.",
    ),
    "pdf_runtime_busy": (
        "pdf.runtime.busy",
        "PDF processing is busy. Try again shortly.",
    ),
    "pdf_revision_required": (
        "pdf.revision.required",
        "A PDF document revision is required.",
    ),
    "pdf_revision_changed": (
        "pdf.revision.changed",
        "The PDF changed and must be reloaded.",
    ),
    "comic_revision_changed": (
        "comic.revision.changed",
        "The comic changed and must be reloaded.",
    ),
}
_OCR_STATUS_CONTRACTS = {
    400: ("content.ocr.request.invalid", "The OCR request is invalid."),
    404: ("content.ocr.not.found", "The OCR source was not found."),
    409: (
        "content.ocr.conflict",
        "The OCR source changed before processing completed.",
    ),
    429: ("content.ocr.overloaded", "OCR processing is busy. Try again shortly."),
    503: ("content.ocr.unavailable", "OCR is temporarily unavailable."),
    504: ("content.ocr.timeout", "OCR processing timed out."),
}


def _positive_retry_after(value: object) -> int | None:
    try:
        retry_after = int(value)
    except (TypeError, ValueError):
        return None
    return min(retry_after, 3600) if retry_after > 0 else None


def _map_ocr_error(exc: ContentOcrError) -> ApplicationError:
    detail = getattr(exc, "detail", None)
    detail = detail if isinstance(detail, dict) else {}
    raw_code = detail.get("code")
    contract = (
        _OCR_ERROR_CONTRACTS.get(raw_code) if isinstance(raw_code, str) else None
    ) or _OCR_STATUS_CONTRACTS.get(
        exc.status_code,
        ("content.ocr.failed", "OCR processing could not be completed."),
    )

    safe_params: dict[str, object] = {}
    current_revision = detail.get("current_document_revision")
    if isinstance(current_revision, str) and 0 < len(current_revision) <= 128:
        safe_params["current_document_revision"] = current_revision

    retry_after_seconds = _positive_retry_after(
        getattr(exc, "retry_after_seconds", detail.get("retry_after_seconds"))
    )
    if retry_after_seconds is not None:
        safe_params["retry_after_seconds"] = retry_after_seconds

    return ApplicationError(
        code=contract[0],
        status_code=exc.status_code,
        safe_message=contract[1],
        safe_params=safe_params,
        retryable=exc.status_code in {429, 503, 504},
        diagnostic_fields={"ocr_error_type": type(exc).__name__},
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
    retained_result: bool = False,
    request: Request = None,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    service: Annotated[ContentOcrService, Depends(get_content_ocr_service)] = None,
):
    try:
        target = ContentOcrTarget(kind=target_kind, id=target_id)
        result = await (service or content_ocr_service).get_status(
            source_id=source_id,
            target=target,
            user_id=user_id,
            db=db,
            expected_document_revision=document_revision,
        )
        if (
            not retained_result
            or result.status not in {"ready", "no_text"}
            or result.result is None
        ):
            return result
        from app.services.content.core.retained_json import (
            retained_json_key,
            retained_json_response,
        )

        payload = result.model_dump(
            mode="json",
            include={
                "status": True,
                "source_id": True,
                "target": True,
                "result": {
                    "source_type": True,
                    "source_id": True,
                    "document_revision": True,
                    "target": True,
                    "status": True,
                    "image_width": True,
                    "image_height": True,
                    "schema_version": True,
                    "engine_signature": True,
                    "normalization_signature": True,
                    "generated_at": True,
                    "coordinate_space": True,
                    "coordinate_origin": True,
                    "coordinate_unit": True,
                    "geometry_backprojected": True,
                    "regions": {
                        "__all__": {
                            "id",
                            "text",
                            "reading_order",
                            "bbox",
                            "confidence",
                            "recognition_confidence",
                            "geometry_quality",
                            "geometry_source",
                        }
                    },
                },
            },
        )
        return await retained_json_response(
            payload,
            key=retained_json_key("page-ocr", f"{source_id}:{target_id}"),
            revision=result.result.document_revision,
            if_none_match=request.headers.get("if-none-match") if request else None,
        )
    except ValidationError as exc:
        raise HTTPException(status_code=400, detail="Invalid OCR target") from exc
    except ContentOcrError as exc:
        raise _map_ocr_error(exc) from exc


def _require_ocr_action(user_id: str) -> None:
    require_feature(user_id, "ocr")
    if not content_ocr_available():
        raise _map_ocr_error(ContentOcrUnavailable())


@router.post("/api/content/ocr/scan", response_model=ContentOcrResponse)
async def scan_content_ocr(
    request: ContentOcrScanRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    service: Annotated[ContentOcrService, Depends(get_content_ocr_service)] = None,
):
    _require_ocr_action(user_id)
    try:
        response = await (service or content_ocr_service).scan(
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
    service: Annotated[ContentOcrJobService, Depends(get_content_ocr_jobs)] = None,
):
    _require_ocr_action(user_id)
    try:
        if request.scope != "item":
            raise HTTPException(status_code=400, detail="Unsupported OCR job scope")
        response = await (service or content_ocr_job_service).start_item_job(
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
    service: Annotated[ContentOcrJobService, Depends(get_content_ocr_jobs)] = None,
):
    try:
        if scope != "item":
            raise HTTPException(status_code=400, detail="Unsupported OCR job scope")
        return await (service or content_ocr_job_service).get_latest_item_job(
            db,
            user_id=user_id,
            source_id=source_id,
        )
    except ContentOcrError as exc:
        raise _map_ocr_error(exc) from exc
