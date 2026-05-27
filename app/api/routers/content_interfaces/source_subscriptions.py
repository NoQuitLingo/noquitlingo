from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.content.source_subscription_schemas import (
    ContentSourceSummaryResponse,
    DiscoverSourceDetailResponse,
    DiscoverSourcesResponse,
    DiscoverSourceType,
    SubscriptionCreateRequest,
    SubscriptionCreateResponse,
    SubscriptionInfo,
    SubscriptionListItem,
    SubscriptionListResponse,
)
from app.services.content.subscription import source_summary_service
from app.services.content.subscription.source_subscription_service import (
    disable_subscription,
    get_discover_source_detail,
    list_discover_sources,
    list_user_subscriptions,
    upsert_subscription_from_source_id,
)

router = APIRouter()


@router.get("/api/discover/sources", response_model=DiscoverSourcesResponse)
async def discover_sources(
    q: str | None = Query(default=None),
    limit: int = Query(default=20, ge=1, le=100),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> DiscoverSourcesResponse:
    items = await list_discover_sources(db, user_id=user_id, q=q, limit=limit)
    return DiscoverSourcesResponse(items=items)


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


@router.post("/api/subscriptions", response_model=SubscriptionCreateResponse)
async def create_subscription(
    req: SubscriptionCreateRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> SubscriptionCreateResponse:
    try:
        sub = await upsert_subscription_from_source_id(
            db, user_id=user_id, source_id=req.source_id
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return SubscriptionCreateResponse(
        subscription=SubscriptionInfo(
            subscription_id=sub.id,
            source_id=req.source_id,
            status=sub.status,
            pinned=sub.pinned,
            last_opened_at=sub.last_opened_at,
            created_at=sub.created_at,
            updated_at=sub.updated_at,
        )
    )


@router.get("/api/subscriptions", response_model=SubscriptionListResponse)
async def get_subscriptions(
    source_type: DiscoverSourceType | None = Query(default=None),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> SubscriptionListResponse:
    rows = await list_user_subscriptions(db, user_id=user_id)
    items: list[SubscriptionListItem] = []
    for sub, source in rows:
        current_source_type = DiscoverSourceType(source.source_type)
        if source_type is not None and source_type != current_source_type:
            continue
        raw_supports = (
            source.detail_json.get("supports") if source.detail_json else None
        )
        supports = raw_supports if isinstance(raw_supports, list) else []
        items.append(
            SubscriptionListItem(
                subscription_id=sub.id,
                source_id=source.source_id,
                source_type=current_source_type,
                title=source.title,
                cover_url=source.cover_url,
                summary=source.summary,
                supports=supports,
                status=sub.status,
                pinned=sub.pinned,
                last_opened_at=sub.last_opened_at,
                created_at=sub.created_at,
                updated_at=sub.updated_at,
            )
        )

    return SubscriptionListResponse(items=items)


@router.delete("/api/subscriptions/{subscription_id}")
async def delete_subscription(
    subscription_id: int,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> dict:
    try:
        ok = await disable_subscription(
            db, user_id=user_id, subscription_id=subscription_id
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not ok:
        raise HTTPException(status_code=404, detail="Subscription not found")
    return {"success": True}
