from fastapi import APIRouter, Depends, Header, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.core.language_schemas import LearningLanguage
from app.models.learning.highlight_state_schemas import HighlightStateResponse
from app.services.learning.highlight_state_service import (
    highlight_state_etag,
    highlight_state_service,
)

router = APIRouter(prefix="/api/learning", tags=["learning"])


@router.get("/highlight-state", response_model=HighlightStateResponse)
async def get_highlight_state(
    response: Response,
    learning_language: LearningLanguage,
    if_none_match: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    snapshot = await highlight_state_service.get_snapshot(
        db, user_id, learning_language
    )
    etag = highlight_state_etag(snapshot.revision)
    headers = {
        "Cache-Control": "private, no-cache",
        "Vary": "Authorization",
        "ETag": etag,
    }
    if if_none_match == etag:
        return Response(status_code=304, headers=headers)
    for name, value in headers.items():
        response.headers[name] = value
    return snapshot
