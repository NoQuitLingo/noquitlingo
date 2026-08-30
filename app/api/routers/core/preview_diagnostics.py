"""Authenticated ingress/query API for bounded internal Preview diagnostics."""

import logging
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.security.auth_deps import AuthenticatedPrincipal, require_current_user
from app.config import settings
from app.core.db import get_db
from app.models.core.preview_diagnostics_schemas import (
    PreviewDiagnosticList,
    PreviewDiagnosticStored,
    PreviewDiagnosticSummary,
    PreviewDiagnosticUpload,
)
from app.models.orm import User
from app.services.core.observability import log_event
from app.services.core.preview_diagnostics_service import (
    PreviewDiagnosticsRateLimitedError,
    PreviewDiagnosticsTooLargeError,
    preview_diagnostics_store,
)


logger = logging.getLogger(__name__)


def _require_preview_diagnostics_enabled() -> None:
    if not settings.PREVIEW_DIAGNOSTICS_ENABLED:
        raise HTTPException(status_code=404, detail="Not found")


router = APIRouter(
    prefix="/api/diagnostics/preview",
    tags=["diagnostics"],
    dependencies=[Depends(_require_preview_diagnostics_enabled)],
)


async def _is_admin(db: AsyncSession, user_id: int) -> bool:
    role = await db.scalar(select(User.role).where(User.id == user_id))
    return role == "admin"


@router.post(
    "/sessions",
    response_model=PreviewDiagnosticSummary,
    status_code=status.HTTP_202_ACCEPTED,
)
async def upload_preview_diagnostics(
    payload: PreviewDiagnosticUpload,
    principal: AuthenticatedPrincipal = Depends(require_current_user),
):
    try:
        summary = await run_in_threadpool(
            preview_diagnostics_store.save,
            user_id=principal.user_id,
            snapshot=payload,
        )
    except PreviewDiagnosticsTooLargeError as exc:
        raise HTTPException(
            status_code=413, detail="Diagnostic snapshot too large"
        ) from exc
    except PreviewDiagnosticsRateLimitedError as exc:
        raise HTTPException(
            status_code=429,
            detail="Diagnostic upload rate limit exceeded",
            headers={"Retry-After": "60"},
        ) from exc
    log_event(
        logger,
        "preview_diagnostics.uploaded",
        fields={
            "module": summary.module,
            "event_count": summary.event_count,
            "upload_sequence": summary.upload_sequence,
        },
    )
    return summary


@router.get("/sessions", response_model=PreviewDiagnosticList)
async def list_preview_diagnostics(
    user_id: int | None = Query(default=None, ge=1),
    all_users: bool = False,
    module: str | None = Query(
        default=None, min_length=1, max_length=40, pattern=r"^[a-z][a-z0-9_-]*$"
    ),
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
        preview_diagnostics_store.list,
        user_id=requested_user_id,
        module=module,
        limit=limit,
    )
    return PreviewDiagnosticList(sessions=sessions)


@router.get(
    "/sessions/{session_id}",
    response_model=PreviewDiagnosticStored,
)
async def get_preview_diagnostics(
    session_id: UUID,
    principal: AuthenticatedPrincipal = Depends(require_current_user),
    db: AsyncSession = Depends(get_db),
):
    stored = await run_in_threadpool(
        preview_diagnostics_store.get,
        user_id=principal.user_id,
        session_id=session_id,
    )
    if stored is not None:
        return stored
    is_admin = await _is_admin(db, principal.user_id)
    await db.close()
    if is_admin:
        stored = await run_in_threadpool(
            preview_diagnostics_store.find_any,
            session_id,
        )
        if stored is not None:
            return stored
    raise HTTPException(status_code=404, detail="Diagnostic session not found")
