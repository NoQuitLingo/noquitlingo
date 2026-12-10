from fastapi import APIRouter, Depends, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import AsyncSessionFactory, get_async_session_factory, get_db
from app.models.core.ai_consent_schemas import AiConsentRead, AiConsentUpdate
from app.services.core.ai_consent import read_ai_consent, update_ai_consent


router = APIRouter(prefix="/api/settings/ai-consent", tags=["ai-consent"])


@router.get("", response_model=AiConsentRead, response_model_exclude_none=True)
async def get_ai_consent(
    response: Response,
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> AiConsentRead:
    response.headers["Cache-Control"] = "private, no-store"
    return await read_ai_consent(session_factory, user_id)


@router.patch("", response_model=AiConsentRead, response_model_exclude_none=True)
async def patch_ai_consent(
    payload: AiConsentUpdate,
    response: Response,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> AiConsentRead:
    response.headers["Cache-Control"] = "private, no-store"
    return await update_ai_consent(db, user_id, payload)
