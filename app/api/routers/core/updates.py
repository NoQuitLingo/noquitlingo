"""Official update catalog. No learning account, session or configured server URL."""

import hmac

from fastapi import APIRouter, Depends, Header, HTTPException, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.db import get_db
from app.models.core.update_schemas import (
    UpdateCheckRequest,
    UpdateCheckResponse,
    UpdateManifest,
    UpdateWithdrawal,
)
from app.services.core import update_catalog
from app.services.core.update_selection import select_update


def _official_catalog(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"
    if (
        not settings.UPDATE_CENTER_ENABLED
        or settings.NOQUITLINGO_EMBEDDED_BACKEND
        or settings.NOQUITLINGO_LOCAL_DATABASE_PATH
    ):
        raise HTTPException(404, "Not found")


def _publisher(authorization: str | None = Header(default=None)) -> None:
    key = settings.UPDATE_PUBLISHER_KEY.get_secret_value().strip()
    if len(key) < 32:
        raise HTTPException(404, "Not found")
    if not authorization or not hmac.compare_digest(
        authorization.encode(), f"Bearer {key}".encode()
    ):
        raise HTTPException(401, "Invalid publisher credential")


router = APIRouter(
    prefix="/api/updates", tags=["updates"], dependencies=[Depends(_official_catalog)]
)


@router.post("/check", response_model=UpdateCheckResponse)
async def check_for_update(
    payload: UpdateCheckRequest,
    db: AsyncSession = Depends(get_db),
) -> UpdateCheckResponse:
    if payload.channel and payload.channel not in settings.UPDATE_ENABLED_CHANNELS:
        raise HTTPException(422, "Update channel is disabled")
    return select_update(
        payload,
        await update_catalog.active_releases(db, payload.platform),
        default=settings.UPDATE_DEFAULT_CHANNEL,
        enabled=settings.UPDATE_ENABLED_CHANNELS,
    )


def _publication(
    payload: UpdateManifest, mirror: str = Header(alias="X-Update-Mirror")
) -> UpdateManifest:
    if (
        mirror != settings.UPDATE_MIRROR_REPOSITORY
        or payload.channel not in settings.UPDATE_ENABLED_CHANNELS
    ):
        raise HTTPException(409, "Mirror or channel not enabled")
    return payload


@router.post("/preflight", include_in_schema=False, dependencies=[Depends(_publisher)])
async def preflight_update(
    payload: UpdateManifest = Depends(_publication),
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    try:
        status = await update_catalog.preflight(
            db, payload, settings.UPDATE_MIRROR_REPOSITORY
        )
    except update_catalog.ReleaseConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    return {"tag": payload.tag, "status": status}


@router.post("/publish", include_in_schema=False, dependencies=[Depends(_publisher)])
async def publish_update(
    payload: UpdateManifest = Depends(_publication),
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    try:
        await update_catalog.publish(db, payload, settings.UPDATE_MIRROR_REPOSITORY)
    except update_catalog.ReleaseConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    return {"tag": payload.tag, "status": "active"}


@router.post("/withdraw", include_in_schema=False, dependencies=[Depends(_publisher)])
async def withdraw_update(
    payload: UpdateWithdrawal,
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    if not await update_catalog.withdraw(db, payload.tag):
        raise HTTPException(404, "Unknown release")
    return {"tag": payload.tag, "status": "withdrawn"}
