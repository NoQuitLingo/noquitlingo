from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.content.plugin_schemas import (
    CreateSourceRequest,
    InstallPluginRequest,
    InstallPluginResponse,
    InstalledPluginListResponse,
    PluginDiscoverItem,
    PluginDiscoverResponse,
    ResolveRequest,
    ResolveResponse,
    SourceActionResponse,
    SourceInstanceStatus,
    SourceInstanceView,
    SourceListResponse,
    SourceSyncStateView,
)
from app.models.content.plugin_orm import SourceInstance
from app.services.plugins.service import plugin_service

router = APIRouter()


def _map_error_to_http(exc: ValueError) -> HTTPException:
    code = str(exc)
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
    }
    status_code = mapping.get(code, 400)
    return HTTPException(status_code=status_code, detail=code)


async def _to_source_view(
    db: AsyncSession, source: SourceInstance
) -> SourceInstanceView:
    sync_state = await plugin_service.get_source_sync_state(db, source.id)
    return SourceInstanceView(
        id=source.id,
        plugin_key=source.plugin_key,
        plugin_version_pinned=source.plugin_version_pinned,
        display_name=source.display_name,
        status=SourceInstanceStatus(source.status),
        health=source.health_json or {},
        sync_policy=source.sync_policy_json or {},
        created_at=source.created_at,
        updated_at=source.updated_at,
        sync_state=SourceSyncStateView(
            last_sync_at=sync_state.last_sync_at if sync_state else None,
            last_success_at=sync_state.last_success_at if sync_state else None,
            last_error_code=sync_state.last_error_code if sync_state else None,
            last_error_message=sync_state.last_error_message if sync_state else None,
            stats=sync_state.stats_json if sync_state else {},
        ),
    )


@router.get("/api/plugins/discover", response_model=PluginDiscoverResponse)
async def discover_plugins(db: AsyncSession = Depends(get_db)):
    payload = await plugin_service.discover_plugins()
    installed = {
        item["plugin_key"]: item["version"]
        for item in await plugin_service.list_installed_plugins(db)
    }

    plugins = []
    for plugin in payload.get("plugins", []):
        releases = plugin.get("releases", [])
        latest_release = releases[-1] if releases else None
        manifest = plugin.get("manifest") or {}
        plugins.append(
            PluginDiscoverItem(
                plugin_key=plugin.get("plugin_key"),
                name=plugin.get("name") or plugin.get("plugin_key"),
                description=plugin.get("description"),
                repo=plugin.get("repo"),
                is_official=bool(plugin.get("is_official", False)),
                capabilities=list(manifest.get("capabilities") or []),
                latest_release=latest_release,
                installed_version=installed.get(plugin.get("plugin_key")),
            )
        )

    return PluginDiscoverResponse(version=1, plugins=plugins)


@router.post("/api/plugins/install", response_model=InstallPluginResponse)
async def install_plugin(
    body: InstallPluginRequest,
    db: AsyncSession = Depends(get_db),
):
    try:
        result = await plugin_service.install_plugin(
            db=db, plugin_key=body.plugin_key, version=body.version
        )
        return InstallPluginResponse(**result)
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.get("/api/plugins/installed", response_model=InstalledPluginListResponse)
async def list_installed_plugins(db: AsyncSession = Depends(get_db)):
    rows = await plugin_service.list_installed_plugins(db)
    return InstalledPluginListResponse.model_validate({"items": rows})


@router.delete("/api/plugins/{plugin_key}")
async def uninstall_plugin(
    plugin_key: str,
    db: AsyncSession = Depends(get_db),
):
    try:
        await plugin_service.uninstall_plugin(db, plugin_key)
        return {"plugin_key": plugin_key, "detail": "Plugin uninstalled"}
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.post("/api/sources", response_model=SourceInstanceView)
async def create_source_instance(
    body: CreateSourceRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        source = await plugin_service.create_source_instance(
            db,
            user_id=user_id,
            plugin_key=body.plugin_key,
            display_name=body.display_name,
            config=body.config,
            plugin_version=body.plugin_version,
            sync_policy=body.sync_policy,
        )
        return await _to_source_view(db, source)
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.get("/api/sources", response_model=SourceListResponse)
async def list_sources(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    sources = await plugin_service.list_source_instances(db, user_id=user_id)
    return SourceListResponse(
        items=[await _to_source_view(db, source) for source in sources]
    )


@router.get("/api/sources/{source_id}", response_model=SourceInstanceView)
async def get_source(
    source_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        source = await plugin_service.get_source_instance(
            db=db, user_id=user_id, source_id=source_id
        )
        return await _to_source_view(db, source)
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.delete("/api/sources/{source_id}")
async def delete_source(
    source_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        source = await plugin_service.get_source_instance(
            db=db, user_id=user_id, source_id=source_id
        )
        await plugin_service.delete_source_instance(db, source)
        return {"source_id": source_id, "detail": "Source deleted"}
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.post("/api/sources/{source_id}/test", response_model=SourceActionResponse)
async def test_source(
    source_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        source = await plugin_service.get_source_instance(
            db=db, user_id=user_id, source_id=source_id
        )
        await plugin_service.test_source(db, source)
        return SourceActionResponse(
            source_id=source_id,
            status=SourceInstanceStatus(source.status),
            detail="Source test succeeded",
        )
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.post("/api/sources/{source_id}/activate", response_model=SourceActionResponse)
async def activate_source(
    source_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        source = await plugin_service.get_source_instance(
            db=db, user_id=user_id, source_id=source_id
        )
        await plugin_service.activate_source(db, source)
        return SourceActionResponse(
            source_id=source_id,
            status=SourceInstanceStatus(source.status),
            detail="Source activated",
        )
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.post("/api/sources/{source_id}/disable", response_model=SourceActionResponse)
async def disable_source(
    source_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        source = await plugin_service.get_source_instance(
            db=db, user_id=user_id, source_id=source_id
        )
        await plugin_service.disable_source(db, source)
        return SourceActionResponse(
            source_id=source_id,
            status=SourceInstanceStatus(source.status),
            detail="Source disabled",
        )
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.post("/api/sources/{source_id}/sync", response_model=SourceActionResponse)
async def sync_source(
    source_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        source = await plugin_service.get_source_instance(
            db=db, user_id=user_id, source_id=source_id
        )
        await plugin_service.sync_source(db, source)
        return SourceActionResponse(
            source_id=source_id,
            status=SourceInstanceStatus(source.status),
            detail="Source sync completed",
        )
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.get("/api/sources/{source_id}/collections")
async def list_source_collections(
    source_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        source = await plugin_service.get_source_instance(
            db=db, user_id=user_id, source_id=source_id
        )
        collections = await plugin_service.list_collections(db, source)
        return {"source_id": source_id, "collections": collections}
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.get("/api/sources/{source_id}/items")
async def list_source_items(
    source_id: str,
    collection_id: Optional[str] = Query(default=None),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        source = await plugin_service.get_source_instance(
            db=db, user_id=user_id, source_id=source_id
        )
        items = await plugin_service.list_items(db, source, collection_id=collection_id)
        return {"source_id": source_id, "collection_id": collection_id, "items": items}
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.post("/api/sources/{source_id}/resolve", response_model=ResolveResponse)
async def resolve_source_item(
    source_id: str,
    body: ResolveRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        source = await plugin_service.get_source_instance(
            db=db, user_id=user_id, source_id=source_id
        )
        bundle = await plugin_service.resolve_item(
            db,
            source,
            item_id=body.item_id,
            resource=body.resource.model_dump() if body.resource else None,
        )
        return ResolveResponse.model_validate({"bundle": bundle})
    except ValueError as exc:
        raise _map_error_to_http(exc) from exc


@router.get("/api/sources/{source_id}/asset/{asset_id}")
async def fetch_source_asset(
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
