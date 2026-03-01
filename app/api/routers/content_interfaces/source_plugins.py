from typing import Any, Dict, Optional

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.services.plugins.service import plugin_service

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
        "PLUGIN_NOT_INSTALLED": 404,
        "PLUGIN_NOT_WHITELISTED": 403,
        "PLUGIN_SIGNATURE_INVALID": 400,
        "PLUGIN_IN_USE": 409,
        "PLUGIN_VERSION_INCOMPATIBLE": 400,
        "SOURCE_CONFIG_INVALID": 400,
        "SOURCE_NOT_FOUND": 404,
        "ASSET_FORBIDDEN": 403,
        "RESOURCE_UNSUPPORTED": 400,
        "RESOURCE_NOT_PREPARED": 409,
        "RESOURCE_PREPARE_FAILED": 500,
    }
    status_code = mapping.get(code, 400)
    return HTTPException(status_code=status_code, detail=code)


@router.get("/api/discover/sources")
async def discover_sources(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    catalog = await plugin_service.discover_sources_catalog()
    installed = {
        item["plugin_key"]: item["version"]
        for item in await plugin_service.list_installed_plugins(db)
    }
    user_sources = await plugin_service.list_source_instances(db, user_id=user_id)
    subscribed_map: Dict[str, list[Dict[str, Any]]] = {}
    for source in user_sources:
        subscribed_map.setdefault(source.plugin_key, []).append(
            {
                "source_id": source.id,
                "name": source.display_name,
                "status": source.status,
            }
        )

    for item in catalog:
        plugin_key = str(item.get("catalog_source_id") or "")
        subscribed_sources = subscribed_map.get(plugin_key) or []
        item["subscribed_sources"] = subscribed_sources
        item["subscribed_count"] = len(subscribed_sources)
        item["subscribed"] = bool(subscribed_sources)
        item["installed_version"] = installed.get(plugin_key)
    return {"items": catalog}


@router.post("/api/reading-sources/subscribe")
async def subscribe_reading_source(
    body: Dict[str, Any] = Body(default={}),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    catalog_source_id = str(body.get("catalog_source_id") or "").strip()
    if not catalog_source_id:
        raise HTTPException(status_code=400, detail="catalog_source_id is required")
    try:
        source = await plugin_service.subscribe_source(
            db,
            user_id=user_id,
            catalog_source_id=catalog_source_id,
            display_name=(str(body.get("display_name") or "").strip() or None),
            config_override=(
                body.get("config_override")
                if isinstance(body.get("config_override"), dict)
                else None
            ),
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
        sources = await plugin_service.list_source_instances(db, user_id=user_id)
        payload = []
        for source in sources:
            sync_state = await plugin_service.get_source_sync_state(db, source.id)
            payload.append(
                {
                    "source_id": source.id,
                    "name": source.display_name,
                    "source_type": source.plugin_key,
                    "status": source.status,
                    "last_sync_at": sync_state.last_sync_at if sync_state else None,
                }
            )
        return {"items": payload}
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.post("/api/reading-sources/{source_id}/refresh")
async def refresh_reading_source(
    source_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        source = await plugin_service.get_source_instance(
            db=db, user_id=user_id, source_id=source_id
        )
        stats = await plugin_service.sync_source(db, source)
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
        source = await plugin_service.get_source_instance(
            db=db, user_id=user_id, source_id=source_id
        )
        await plugin_service.delete_source_instance(db, source)
        return {"source_id": source_id, "detail": "unsubscribed"}
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.get("/api/reading-sources/{source_id}/books")
async def list_reading_source_books(
    source_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        source = await plugin_service.get_source_instance(
            db=db, user_id=user_id, source_id=source_id
        )
        books = await plugin_service.list_books(db, source)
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
        source = await plugin_service.get_source_instance(
            db=db, user_id=user_id, source_id=source_id
        )
        units = await plugin_service.list_book_units(db, source, book_id=book_id)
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
        source = await plugin_service.get_source_instance(
            db=db, user_id=user_id, source_id=source_id
        )
        status = await plugin_service.get_book_prepare_status(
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
        source = await plugin_service.get_source_instance(
            db=db, user_id=user_id, source_id=source_id
        )
        status = await plugin_service.prepare_book_bundle(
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
        source = await plugin_service.get_source_instance(
            db=db, user_id=user_id, source_id=source_id
        )
        bundle = await plugin_service.resolve_book_bundle(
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
        source = await plugin_service.get_source_instance(
            db=db, user_id=user_id, source_id=source_id
        )
        payload = await plugin_service.fetch_asset(source, asset_id)
        return Response(
            content=payload["content"],
            media_type=payload["content_type"],
            headers={"Cache-Control": payload["cache_control"]},
        )
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc
