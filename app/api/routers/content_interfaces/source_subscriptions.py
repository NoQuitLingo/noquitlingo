from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.content.source_subscription_schemas import (
    ContentSourceSummaryResponse,
    DiscoverSourceDetailResponse,
    LocalSourceLibraryResponse,
)
from app.services.content.subscription import source_summary_service
from app.services.content.subscription.library_collection_service import (
    regenerate_library_collections_with_llm_in_new_session,
)
from app.services.content.subscription.source_subscription_service import (
    get_discover_source_detail,
)

router = APIRouter()


@router.get("/api/content/source-summary", response_model=ContentSourceSummaryResponse)
async def get_content_source_summary(
    collection: str | None = Query(default=None),
    preview_limit: int = Query(default=3, ge=0, le=5000),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> ContentSourceSummaryResponse:
    try:
        return await source_summary_service.get_content_source_summary(
            db,
            user_id=user_id,
            preview_limit=preview_limit,
            collection=collection,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/api/content/local-source-library", response_model=LocalSourceLibraryResponse)
async def get_local_source_library(
    background_tasks: BackgroundTasks,
    source_id: str | None = Query(default=None),
    collection_key: str | None = Query(default=None),
    items_limit: int | None = Query(default=None, ge=0, le=500),
    items_offset: int = Query(default=0, ge=0),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> LocalSourceLibraryResponse:
    def schedule_collection_generation(
        target_user_id: str,
        source_id: str,
        fingerprint: str,
        folder_keys: tuple[str, ...],
    ) -> None:
        background_tasks.add_task(
            regenerate_library_collections_with_llm_in_new_session,
            target_user_id,
            source_id,
            fingerprint,
            folder_keys,
        )

    return await source_summary_service.get_local_source_library(
        db,
        user_id=user_id,
        source_id=source_id,
        collection_key=collection_key,
        items_limit=items_limit,
        items_offset=items_offset,
        schedule_collection_generation=schedule_collection_generation,
    )


@router.get(
    "/api/discover/sources/{source_id}", response_model=DiscoverSourceDetailResponse
)
async def discover_source_detail(
    source_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> DiscoverSourceDetailResponse:
    try:
        detail = await get_discover_source_detail(
            db, user_id=user_id, source_id=source_id
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return DiscoverSourceDetailResponse(source=detail)


