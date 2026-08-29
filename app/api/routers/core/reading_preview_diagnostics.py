"""Temporary authenticated ingress/query API for Preview Reading telemetry."""

import logging
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.security.auth_deps import AuthenticatedPrincipal, require_current_user
from app.config import settings
from app.core.db import get_db
from app.models.core.reading_preview_diagnostics_schemas import (
    ReadingPreviewDiagnosticList,
    ReadingPreviewDiagnosticStored,
    ReadingPreviewDiagnosticSummary,
    ReadingPreviewDiagnosticUpload,
)
from app.models.orm import User
from app.services.core.observability import log_event
from app.services.core.reading_preview_diagnostics_service import (
    ReadingPreviewDiagnosticsRateLimitedError,
    ReadingPreviewDiagnosticsTooLargeError,
    reading_preview_diagnostics_store,
)


logger = logging.getLogger(__name__)


def _require_reading_preview_diagnostics_enabled() -> None:
    if not settings.READING_PREVIEW_DIAGNOSTICS_ENABLED:
        raise HTTPException(status_code=404, detail="Not found")


router = APIRouter(
    prefix="/api/diagnostics/reading-preview",
    tags=["diagnostics"],
    dependencies=[Depends(_require_reading_preview_diagnostics_enabled)],
)


async def _is_admin(db: AsyncSession, user_id: int) -> bool:
    role = await db.scalar(select(User.role).where(User.id == user_id))
    return role == "admin"


@router.post(
    "/sessions",
    response_model=ReadingPreviewDiagnosticSummary,
    status_code=status.HTTP_202_ACCEPTED,
)
async def upload_reading_preview_diagnostics(
    payload: ReadingPreviewDiagnosticUpload,
    principal: AuthenticatedPrincipal = Depends(require_current_user),
):
    try:
        summary = await run_in_threadpool(
            reading_preview_diagnostics_store.save,
            user_id=principal.user_id,
            snapshot=payload,
        )
    except ReadingPreviewDiagnosticsTooLargeError as exc:
        raise HTTPException(
            status_code=413, detail="Diagnostic snapshot too large"
        ) from exc
    except ReadingPreviewDiagnosticsRateLimitedError as exc:
        raise HTTPException(
            status_code=429,
            detail="Diagnostic upload rate limit exceeded",
            headers={"Retry-After": "60"},
        ) from exc
    log_event(
        logger,
        "reading_preview_diagnostics.uploaded",
        fields={
            "event_count": summary.event_count,
            "upload_sequence": summary.upload_sequence,
        },
    )
    return summary


@router.get("/sessions", response_model=ReadingPreviewDiagnosticList)
async def list_reading_preview_diagnostics(
    user_id: int | None = Query(default=None, ge=1),
    all_users: bool = False,
    limit: int = Query(default=20, ge=1, le=100),
    principal: AuthenticatedPrincipal = Depends(require_current_user),
    db: AsyncSession = Depends(get_db),
):
    requested_user_id = user_id or principal.user_id
    if all_users or requested_user_id != principal.user_id:
        is_admin = await _is_admin(db, principal.user_id)
        await db.close()
        if not is_admin:
            raise HTTPException(status_code=403, detail="Admin access required")
        requested_user_id = None if all_users else requested_user_id
    sessions = await run_in_threadpool(
        reading_preview_diagnostics_store.list,
        user_id=requested_user_id,
        limit=limit,
    )
    return ReadingPreviewDiagnosticList(sessions=sessions)


@router.get(
    "/sessions/{session_id}",
    response_model=ReadingPreviewDiagnosticStored,
)
async def get_reading_preview_diagnostics(
    session_id: UUID,
    principal: AuthenticatedPrincipal = Depends(require_current_user),
    db: AsyncSession = Depends(get_db),
):
    stored = await run_in_threadpool(
        reading_preview_diagnostics_store.get,
        user_id=principal.user_id,
        session_id=session_id,
    )
    if stored is not None:
        return stored
    is_admin = await _is_admin(db, principal.user_id)
    await db.close()
    if is_admin:
        stored = await run_in_threadpool(
            reading_preview_diagnostics_store.find_any,
            session_id,
        )
        if stored is not None:
            return stored
    raise HTTPException(status_code=404, detail="Diagnostic session not found")
