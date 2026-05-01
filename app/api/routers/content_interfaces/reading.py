from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession
from app.database import get_reading_stats_v2
from app.api.deps.auth import get_current_user_id
from app.core.db import get_db

router = APIRouter(prefix="/api/reading", tags=["reading"])


@router.get("/stats")
async def api_reading_stats(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Get reading statistics from content activity/progress state."""
    return await get_reading_stats_v2(user_id=user_id, db=db)
