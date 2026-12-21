import logging

from fastapi import APIRouter, Depends
from app.api.deps.ai_consent import ai_consent_scope
from app.models.content.reading_wordwise_schemas import (
    WordWiseRequest,
    WordWiseResponse,
)
from app.services.learning.reading_wordwise_service import (
    WordWiseBusyError,
    reading_wordwise_service,
)
from app.services.core.observability import ApplicationError, report_exception
from sqlalchemy.ext.asyncio import AsyncSession
from app.database import get_reading_stats_v2
from app.api.deps.auth import get_current_user_id
from app.core.db import get_db

router = APIRouter(prefix="/api/reading", tags=["reading"])
logger = logging.getLogger(__name__)


@router.post("/wordwise", response_model=WordWiseResponse)
@router.post(
    "/wordwise/extension",
    response_model=WordWiseResponse,
    dependencies=[ai_consent_scope("phrase")],
)
async def api_reading_wordwise(
    request: WordWiseRequest,
    user_id: str = Depends(get_current_user_id),
):
    """Generate hints without recording lookups, mastery or review activity."""
    try:
        return await reading_wordwise_service.generate(
            user_id, request.items, learning_language=request.learning_language
        )
    except WordWiseBusyError as exc:
        raise ApplicationError(
            code="WORDWISE_BUSY",
            status_code=429,
            safe_message="Reading hints are busy. Try again shortly.",
            retryable=True,
            headers={"Retry-After": "2"},
        ) from exc
    except ApplicationError:
        raise
    except Exception as exc:
        report_exception(logger, "reading.wordwise.failed", exc)
        raise ApplicationError(
            code="WORDWISE_UNAVAILABLE",
            status_code=503,
            safe_message="Reading hints are unavailable. Your highlights are unchanged.",
            retryable=True,
        ) from exc


@router.get("/stats")
async def api_reading_stats(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Get reading statistics from content activity/progress state."""
    return await get_reading_stats_v2(user_id=user_id, db=db)
