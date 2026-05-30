from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.content.source_subscription_schemas import (
    DownloadListResponse,
    DownloadVerifyResponse,
)
from app.services.content.subscription import source_subscription_service

router = APIRouter()


@router.get("/api/downloads", response_model=DownloadListResponse)
async def list_downloads(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> DownloadListResponse:
    items = await source_subscription_service.list_download_records(db, user_id=user_id)
    return DownloadListResponse(items=items)


@router.get("/api/downloads/{download_id}")
async def get_download(
    download_id: int,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> dict:
    try:
        item = await source_subscription_service.get_download_record(
            db,
            user_id=user_id,
            download_id=download_id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {"schema_version": "1.0", "download": item}


@router.post(
    "/api/downloads/{download_id}/verify", response_model=DownloadVerifyResponse
)
async def verify_download(
    download_id: int,
    strict: bool = False,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> DownloadVerifyResponse:
    try:
        return await source_subscription_service.verify_download_record(
            db,
            user_id=user_id,
            download_id=download_id,
            strict=strict,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.delete("/api/downloads/{download_id}")
async def delete_download(
    download_id: int,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> dict:
    ok = await source_subscription_service.delete_download_record(
        db,
        user_id=user_id,
        download_id=download_id,
    )
    if not ok:
        raise HTTPException(status_code=404, detail="Download record not found")
    return {"success": True}
