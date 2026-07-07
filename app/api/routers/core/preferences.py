from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.core.preferences_schemas import UserPreferencesRead, UserPreferencesUpdate
from app.services.core.preferences_service import preferences_service


router = APIRouter(prefix="/api/settings/preferences", tags=["preferences"])


@router.get("", response_model=UserPreferencesRead)
async def get_preferences(
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
) -> UserPreferencesRead:
    return await preferences_service.read(db, user_id)


@router.patch("", response_model=UserPreferencesRead)
async def patch_preferences(
    payload: UserPreferencesUpdate,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
) -> UserPreferencesRead:
    try:
        return await preferences_service.update(db, user_id, payload)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
