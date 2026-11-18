"""Explicit internal diagnostic reads; library responses contain summaries only."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.responses import JSONResponse

from app.api.deps.auth import UserAccessContext, get_current_user_access
from app.api.deps.content_runtime import get_managed_files
from app.core.db import get_db
from app.services.content.core.content_publications import ContentPublicationError
from app.services.content.core.managed_resource_response import (
    managed_resource_response,
)
from app.services.content.reading.epub_parse_reports import resolve_parse_report
from app.services.core.managed_files import ManagedFiles

router = APIRouter()


@router.get("/api/content/diagnostics/epub-parse-report")
async def get_epub_parse_report(
    item_id: Annotated[int, Query(ge=1)],
    document_revision: Annotated[str | None, Query(max_length=128)] = None,
    report_id: Annotated[str | None, Query(pattern="^[0-9a-f]{32}$")] = None,
    access: UserAccessContext = Depends(get_current_user_access),
    db: AsyncSession = Depends(get_db),
    files: ManagedFiles | None = Depends(get_managed_files),
):
    if not access.is_admin_or_local:
        raise HTTPException(status_code=403, detail="Diagnostic access required")
    if (document_revision is None) == (report_id is None):
        raise HTTPException(
            status_code=422, detail="Select a content revision or a retained report"
        )
    try:
        report = await resolve_parse_report(
            db,
            user_id=access.user_id,
            item_id=item_id,
            revision=document_revision,
            report_id=report_id,
        )
    except ContentPublicationError as exc:
        raise HTTPException(
            status_code=409 if exc.code == "content.revision_changed" else 404,
            detail=exc.code,
        ) from None
    await db.close()
    if isinstance(report, dict):
        return JSONResponse(report, headers={"Cache-Control": "private, no-store"})
    if files is None:
        raise HTTPException(status_code=503, detail="Content storage unavailable")
    return await managed_resource_response(
        report,
        files,
        method="GET",
        maximum=64 * 1024 * 1024,
    )
