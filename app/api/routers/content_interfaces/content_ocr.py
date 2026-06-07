from fastapi import APIRouter, Depends, HTTPException
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.content.content_schemas import (
    ContentOcrResponse,
    ContentOcrScanRequest,
    ContentOcrTarget,
)
from app.services.content.ocr.content_ocr_service import (
    ContentOcrError,
    ContentOcrService,
)

router = APIRouter()
content_ocr_service = ContentOcrService()


def _map_ocr_error(exc: ContentOcrError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail=str(exc))


@router.get("/api/content/ocr", response_model=ContentOcrResponse)
async def get_content_ocr(
    source_id: str,
    target_kind: str,
    target_id: str,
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
        return await content_ocr_service.scan(
            source_id=request.source_id,
            target=request.target,
            trigger=request.trigger,
            user_id=user_id,
            db=db,
        )
    except ContentOcrError as exc:
        raise _map_ocr_error(exc) from exc
