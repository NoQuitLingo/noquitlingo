from typing import Any, Dict, Optional

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.services.source_subscriptions.service import source_subscription_service

router = APIRouter()


def _map_error_to_http(exc: ValueError) -> HTTPException:
    code = str(exc)
    if code.startswith("UPSTREAM_RATE_LIMITED"):
        retry_after = None
        parts = code.split(":", 1)
        if len(parts) == 2 and parts[1].strip().isdigit():
            retry_after = parts[1].strip()
        return HTTPException(
            status_code=429,
            detail="UPSTREAM_RATE_LIMITED",
            headers={"Retry-After": retry_after} if retry_after else None,
        )

    mapping = {
        "SOURCE_DEFINITION_NOT_FOUND": 404,
        "SOURCE_DEFINITION_IN_USE": 409,
        "SOURCE_DEFINITION_VERSION_INCOMPATIBLE": 400,
        "SOURCE_DEFINITION_CAPABILITY_MISSING": 400,
        "SOURCE_DEFINITION_SIGNATURE_INVALID": 400,
        "SOURCE_DEFINITION_CHECKSUM_MISMATCH": 400,
        "SOURCE_CONFIG_INVALID": 400,
        "SOURCE_NOT_FOUND": 404,
        "ASSET_FORBIDDEN": 403,
        "RESOURCE_UNSUPPORTED": 400,
        "RESOURCE_NOT_PREPARED": 409,
        "RESOURCE_PREPARE_FAILED": 500,
    }
    return HTTPException(status_code=mapping.get(code, 400), detail=code)


@router.get("/api/discover/sources")
async def discover_sources(
    q: Optional[str] = Query(default=None),
    refresh: bool = Query(default=False),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    registries = await source_subscription_service.list_user_registry_sources(
        db, user_id=user_id
    )
    urls = [
        item.registry_url
        for item in registries
        if bool(item.enabled) and str(item.registry_url or "").strip()
    ]
    definitions = await source_subscription_service.discover_source_definitions(
        additional_registry_urls=urls,
        force_refresh=bool(refresh),
        q=q,
    )

    installed = {
        item["source_definition_id"]: item["definition_version"]
        for item in await source_subscription_service.list_source_definitions(db)
    }
    subscriptions = await source_subscription_service.list_subscriptions(
        db, user_id=user_id
    )
    subscribed_map: Dict[str, list[Dict[str, Any]]] = {}
    for subscription in subscriptions:
        subscribed_map.setdefault(subscription.source_definition_id, []).append(
            {
                "source_id": subscription.id,
                "name": subscription.display_name,
                "status": subscription.status,
            }
        )

    for item in definitions:
        source_definition_id = str(item.get("source_definition_id") or "")
        subscribed_sources = subscribed_map.get(source_definition_id) or []
        item["subscribed_sources"] = subscribed_sources
        item["subscribed_count"] = len(subscribed_sources)
        item["subscribed"] = bool(subscribed_sources)
        item["definition_version"] = installed.get(source_definition_id)

    return {
        "items": definitions,
        "registries": [
            {
                "registry_id": "builtin:official",
                "name": "Built-in Source Registry",
                "url": "builtin://official",
                "enabled": True,
                "builtin": True,
            },
            *[
                {
                    "registry_id": item.id,
                    "name": item.display_name,
                    "url": item.registry_url,
                    "enabled": item.enabled,
                    "builtin": False,
                }
                for item in registries
            ],
        ],
    }


@router.get("/api/source-registries")
async def list_source_registries(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    registries = await source_subscription_service.list_user_registry_sources(
        db, user_id=user_id
    )
    return {
        "items": [
            {
                "registry_id": "builtin:official",
                "name": "Built-in Source Registry",
                "url": "builtin://official",
                "enabled": True,
                "builtin": True,
            },
            *[
                {
                    "registry_id": item.id,
                    "name": item.display_name,
                    "url": item.registry_url,
                    "enabled": item.enabled,
                    "builtin": False,
                }
                for item in registries
            ],
        ]
    }


@router.post("/api/source-registries")
async def add_source_registry(
    body: Dict[str, Any] = Body(default={}),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    registry_url = str(body.get("url") or "").strip()
    if not registry_url:
        raise HTTPException(status_code=400, detail="url is required")
    try:
        item = await source_subscription_service.add_user_registry_source(
            db,
            user_id=user_id,
            display_name=(str(body.get("name") or "").strip() or None),
            registry_url=registry_url,
        )
        return {
            "registry_id": item.id,
            "name": item.display_name,
            "url": item.registry_url,
            "enabled": item.enabled,
            "builtin": False,
        }
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.delete("/api/source-registries/{registry_id}")
async def delete_source_registry(
    registry_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        await source_subscription_service.delete_user_registry_source(
            db,
            user_id=user_id,
            registry_id=registry_id,
        )
        return {"registry_id": registry_id, "detail": "deleted"}
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.post("/api/reading-sources/subscribe")
async def subscribe_reading_source(
    body: Dict[str, Any] = Body(default={}),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    source_definition_id = str(body.get("source_definition_id") or "").strip()
    if not source_definition_id:
        raise HTTPException(status_code=400, detail="source_definition_id is required")
    try:
        urls = await source_subscription_service.get_user_registry_urls(
            db, user_id=user_id
        )
        source = await source_subscription_service.subscribe_source_definition(
            db,
            user_id=user_id,
            source_definition_id=source_definition_id,
            display_name=(str(body.get("display_name") or "").strip() or None),
            config_override=(
                body.get("config_override")
                if isinstance(body.get("config_override"), dict)
                else None
            ),
            additional_registry_urls=urls,
        )
        return {
            "source_id": source.id,
            "name": source.display_name,
            "status": source.status,
        }
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.get("/api/reading-sources")
async def list_reading_sources(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        sources = await source_subscription_service.list_subscriptions(
            db, user_id=user_id
        )
        payload = []
        for source in sources:
            sync_state = await source_subscription_service.get_subscription_sync_state(
                db, source.id
            )
            payload.append(
                {
                    "source_id": source.id,
                    "name": source.display_name,
                    "source_definition_id": source.source_definition_id,
                    "status": source.status,
                    "last_sync_at": sync_state.last_sync_at if sync_state else None,
                }
            )
        return {"items": payload}
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.get("/api/reading-sources/search-books")
async def search_reading_source_books(
    q: str = Query(...),
    limit: int = Query(default=50, ge=1, le=200),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        sources = await source_subscription_service.list_subscriptions(
            db, user_id=user_id
        )
        hits = []
        for source in sources:
            books = await source_subscription_service.list_books(db, source, q=q)
            for book in books:
                hits.append(
                    {
                        "source_id": source.id,
                        "source_name": source.display_name,
                        "book": book,
                    }
                )
                if len(hits) >= limit:
                    return {"items": hits, "truncated": True}
        return {"items": hits, "truncated": False}
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.post("/api/reading-sources/{source_id}/refresh")
async def refresh_reading_source(
    source_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        source = await source_subscription_service.get_subscription(
            db=db, user_id=user_id, source_id=source_id
        )
        stats = await source_subscription_service.sync_subscription(db, source)
        return {"source_id": source_id, "detail": "refreshed", "stats": stats}
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.delete("/api/reading-sources/{source_id}")
async def unsubscribe_reading_source(
    source_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        source = await source_subscription_service.get_subscription(
            db=db, user_id=user_id, source_id=source_id
        )
        await source_subscription_service.delete_subscription(db, source)
        return {"source_id": source_id, "detail": "unsubscribed"}
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.get("/api/reading-sources/{source_id}/books")
async def list_reading_source_books(
    source_id: str,
    q: Optional[str] = Query(default=None),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        source = await source_subscription_service.get_subscription(
            db=db, user_id=user_id, source_id=source_id
        )
        books = await source_subscription_service.list_books(db, source, q=q)
        return {"source_id": source_id, "items": books}
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.get("/api/reading-sources/{source_id}/books/{book_id:path}/units")
async def list_reading_source_book_units(
    source_id: str,
    book_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        source = await source_subscription_service.get_subscription(
            db=db, user_id=user_id, source_id=source_id
        )
        units = await source_subscription_service.list_book_units(
            db, source, book_id=book_id
        )
        return {"source_id": source_id, "book_id": book_id, "items": units}
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.get("/api/reading-sources/{source_id}/books/{book_id:path}/prepare")
async def get_reading_source_book_prepare_status(
    source_id: str,
    book_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        source = await source_subscription_service.get_subscription(
            db=db, user_id=user_id, source_id=source_id
        )
        status = await source_subscription_service.get_book_prepare_status(
            db,
            source,
            book_id=book_id,
        )
        return {
            "source_id": source_id,
            "book_id": book_id,
            "prepare_status": status,
        }
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.post("/api/reading-sources/{source_id}/books/{book_id:path}/prepare")
async def prepare_reading_source_book(
    source_id: str,
    book_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        source = await source_subscription_service.get_subscription(
            db=db, user_id=user_id, source_id=source_id
        )
        status = await source_subscription_service.prepare_book_bundle(
            db,
            source,
            book_id=book_id,
        )
        return {
            "source_id": source_id,
            "book_id": book_id,
            "prepare_status": status,
        }
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.get("/api/reading-sources/{source_id}/bundle")
async def get_reading_source_bundle(
    source_id: str,
    book_id: str = Query(...),
    unit_id: Optional[str] = Query(default=None),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        source = await source_subscription_service.get_subscription(
            db=db, user_id=user_id, source_id=source_id
        )
        bundle = await source_subscription_service.resolve_book_bundle(
            db,
            source,
            book_id=book_id,
            unit_id=unit_id,
        )
        return {"bundle": bundle}
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.get("/api/reading-sources/{source_id}/asset/{asset_id}")
async def fetch_reading_source_asset(
    source_id: str,
    asset_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        source = await source_subscription_service.get_subscription(
            db=db, user_id=user_id, source_id=source_id
        )
        payload = await source_subscription_service.fetch_asset(source, asset_id)
        return Response(
            content=payload["content"],
            media_type=payload["content_type"],
            headers={"Cache-Control": payload["cache_control"]},
        )
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc
