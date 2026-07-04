from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.config import settings
from app.core.db import get_db
from app.db.local_schema import is_desktop_local_sqlite_database
from app.services.desktop_local_backup_service import (
    build_desktop_local_backup_payload,
)
from app.services.desktop_local_mutation_service import (
    append_desktop_local_mutation,
    build_desktop_local_mutation_merge_preview,
    list_desktop_local_mutation_classes,
    list_desktop_local_mutations,
)

router = APIRouter(prefix="/api/desktop-local", tags=["desktop-local"])


class DesktopLocalMutationRequest(BaseModel):
    client_mutation_id: str = Field(min_length=1, max_length=128)
    mutation_class: str = Field(min_length=1, max_length=64)
    domain: str = Field(min_length=1, max_length=64)
    entity_type: str = Field(min_length=1, max_length=64)
    operation: str = Field(min_length=1, max_length=64)
    entity_id: str | None = Field(default=None, max_length=256)
    payload: dict[str, Any] = Field(default_factory=dict)
    base_version: str | None = Field(default=None, max_length=128)


class DesktopLocalRuntimeResponse(BaseModel):
    content_root: str


@router.get("/runtime", response_model=DesktopLocalRuntimeResponse)
async def get_desktop_local_runtime(
    _user_id: str = Depends(get_current_user_id),
):
    if not is_desktop_local_sqlite_database(
        database_url=settings.DATABASE_URL,
        local_database_path=settings.LUMORALINGO_LOCAL_DATABASE_PATH,
    ):
        raise HTTPException(status_code=404, detail="Desktop local runtime unavailable")
    return DesktopLocalRuntimeResponse(content_root=str(settings.content_root))


@router.get("/backup")
async def get_desktop_local_backup(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    if not is_desktop_local_sqlite_database(
        database_url=settings.DATABASE_URL,
        local_database_path=settings.LUMORALINGO_LOCAL_DATABASE_PATH,
    ):
        raise HTTPException(status_code=404, detail="Desktop local runtime unavailable")
    return await build_desktop_local_backup_payload(db, user_id=user_id)


@router.get("/mutation-classes")
async def get_desktop_local_mutation_classes():
    return {"items": list_desktop_local_mutation_classes()}


@router.post("/mutations")
async def create_desktop_local_mutation(
    request: DesktopLocalMutationRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        return await append_desktop_local_mutation(
            db,
            user_id=user_id,
            client_mutation_id=request.client_mutation_id,
            mutation_class=request.mutation_class,
            domain=request.domain,
            entity_type=request.entity_type,
            entity_id=request.entity_id,
            operation=request.operation,
            payload=request.payload,
            base_version=request.base_version,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


@router.get("/mutations")
async def get_desktop_local_mutations(
    sync_state: str | None = Query(default="pending"),
    limit: int = Query(default=100, ge=1, le=500),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        return {
            "items": await list_desktop_local_mutations(
                db,
                user_id=user_id,
                sync_state=sync_state,
                limit=limit,
            )
        }
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


@router.get("/merge-preview")
async def get_desktop_local_merge_preview(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    return await build_desktop_local_mutation_merge_preview(db, user_id=user_id)
