from fastapi import APIRouter, HTTPException, Query

from app.services.content.index.content_index_service import refresh_content_index


router = APIRouter(prefix="/api/content/index", tags=["content-index"])


@router.post("/refresh")
async def refresh_index(
    scope: str = Query("all"),
    wait: bool = Query(False),
):
    try:
        return await refresh_content_index(scope=scope, wait=wait, reason="manual")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
