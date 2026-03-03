import base64
import hashlib
import hmac
import ipaddress
import json
import uuid
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional

import httpx
from sqlalchemy import select
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.content.plugin_orm import (
    PluginDefinition,
    PluginRelease,
    SourceInstance,
    SourceSyncState,
)
from app.models.content.plugin_schemas import SourceInstanceStatus
from app.services.plugins.connectors import connector_runtime
from app.services.plugins.crypto import decrypt_config, encrypt_config
from app.services.plugins.registry import plugin_registry_service


def _utc_now() -> datetime:
    # DB columns use TIMESTAMP WITHOUT TIME ZONE, keep naive UTC here.
    return datetime.utcnow()


def _asset_signing_key() -> bytes:
    value = settings.PLUGIN_ASSET_SIGNING_KEY.strip() or settings.SECRET_KEY
    return value.encode("utf-8")


def _sign_payload(payload: str) -> str:
    sig = hmac.new(
        _asset_signing_key(), payload.encode("utf-8"), hashlib.sha256
    ).digest()
    return base64.urlsafe_b64encode(sig).decode("utf-8").rstrip("=")


def _encode_asset_payload(source_id: str, upstream_url: str) -> str:
    payload = json.dumps({"sid": source_id, "url": upstream_url}, separators=(",", ":"))
    token = (
        base64.urlsafe_b64encode(payload.encode("utf-8")).decode("utf-8").rstrip("=")
    )
    signature = _sign_payload(token)
    return f"{token}.{signature}"


def _decode_asset_payload(asset_id: str) -> Dict[str, str]:
    try:
        token, signature = asset_id.split(".", 1)
    except ValueError as exc:
        raise ValueError("ASSET_FORBIDDEN") from exc
    expected = _sign_payload(token)
    if not hmac.compare_digest(signature, expected):
        raise ValueError("ASSET_FORBIDDEN")
    padded = token + "=" * (-len(token) % 4)
    decoded = base64.urlsafe_b64decode(padded.encode("utf-8")).decode("utf-8")
    payload = json.loads(decoded)
    if not isinstance(payload, dict):
        raise ValueError("ASSET_FORBIDDEN")
    return {
        "source_id": str(payload.get("sid") or ""),
        "upstream_url": str(payload.get("url") or ""),
    }


class PluginSystemService:
    def __init__(self) -> None:
        self._cache: Dict[str, tuple[datetime, Any]] = {}

    def _cache_get(self, key: str) -> Optional[Any]:
        value = self._cache.get(key)
        if not value:
            return None
        expire_at, payload = value
        if _utc_now() >= expire_at:
            self._cache.pop(key, None)
            return None
        return payload

    def _cache_set(self, key: str, payload: Any, ttl_seconds: int = 600) -> None:
        expire_at = _utc_now().replace(microsecond=0) + timedelta(
            seconds=max(ttl_seconds, 1)
        )
        self._cache[key] = (expire_at, payload)

    def _cache_delete_prefix(self, prefix: str) -> None:
        keys = [key for key in self._cache if key.startswith(prefix)]
        for key in keys:
            self._cache.pop(key, None)

    def _is_forbidden_host(self, host: str) -> bool:
        lowered = host.lower().strip()
        if lowered in {"localhost", "127.0.0.1", "::1"}:
            return True
        try:
            ip = ipaddress.ip_address(lowered)
            return ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved
        except ValueError:
            return False

    async def discover_plugins(self) -> Dict[str, Any]:
        return await plugin_registry_service.load_discover_index()

    def _manifest_default_config(self, manifest: Dict[str, Any]) -> Dict[str, Any]:
        schema = (
            (manifest.get("config_schema") or {}) if isinstance(manifest, dict) else {}
        )
        props = schema.get("properties") or {}
        if not isinstance(props, dict):
            return {}
        defaults: Dict[str, Any] = {}
        for key, value in props.items():
            if not isinstance(value, dict):
                continue
            if "default" in value:
                defaults[key] = value.get("default")
        return defaults

    async def discover_sources_catalog(self) -> List[Dict[str, Any]]:
        payload = await plugin_registry_service.load_discover_index()
        catalog: List[Dict[str, Any]] = []
        for plugin in payload.get("plugins", []):
            plugin_key = str(plugin.get("plugin_key") or "").strip()
            if not plugin_key:
                continue
            manifest = plugin.get("manifest") or {}
            defaults = self._manifest_default_config(manifest)
            catalog.append(
                {
                    "catalog_source_id": plugin_key,
                    "name": plugin.get("name") or plugin_key,
                    "description": plugin.get("description") or "",
                    "source_type": str(
                        (manifest.get("entry") or {}).get("name") or "generic"
                    ),
                    "default_config": defaults,
                }
            )
        return catalog

    async def install_plugin(
        self, db: AsyncSession, plugin_key: str, version: Optional[str]
    ) -> Dict[str, Any]:
        resolved = await plugin_registry_service.resolve_release(
            plugin_key=plugin_key, version=version
        )
        manifest = resolved.manifest
        if str(manifest.get("plugin_key") or "") != plugin_key:
            raise ValueError("SOURCE_CONFIG_INVALID")

        definition = await db.scalar(
            select(PluginDefinition).where(PluginDefinition.plugin_key == plugin_key)
        )
        if definition is None:
            definition = PluginDefinition(
                plugin_key=plugin_key,
                name=str(manifest.get("name") or plugin_key),
                api_version=str(manifest.get("api_version") or "v1"),
                manifest_json=manifest,
                is_official=resolved.is_official,
            )
            db.add(definition)
            await db.flush()
        else:
            definition.name = str(manifest.get("name") or definition.name)
            definition.api_version = str(manifest.get("api_version") or "v1")
            definition.manifest_json = manifest
            definition.is_official = resolved.is_official

        existing_release = await db.scalar(
            select(PluginRelease)
            .where(PluginRelease.plugin_key == plugin_key)
            .where(PluginRelease.version == resolved.version)
        )
        if existing_release is None:
            db.add(
                PluginRelease(
                    plugin_definition_id=definition.id,
                    plugin_key=plugin_key,
                    version=resolved.version,
                    distribution=resolved.distribution,
                    manifest_url=resolved.release.get("manifest_url"),
                    package_url=resolved.release.get("package_url"),
                    checksum_sha256=resolved.release.get("checksum_sha256"),
                    signature=resolved.release.get("signature"),
                    published_at=resolved.release.get("published_at"),
                    is_revoked=bool(resolved.release.get("is_revoked", False)),
                    release_meta_json=resolved.release,
                )
            )

        await db.commit()
        return {
            "plugin_key": plugin_key,
            "installed_version": resolved.version,
            "capabilities": list(manifest.get("capabilities") or []),
        }

    async def list_installed_plugins(self, db: AsyncSession) -> List[Dict[str, Any]]:
        definitions = (
            (
                await db.execute(
                    select(PluginDefinition).order_by(PluginDefinition.plugin_key)
                )
            )
            .scalars()
            .all()
        )
        items: List[Dict[str, Any]] = []
        for definition in definitions:
            latest_release = await db.scalar(
                select(PluginRelease)
                .where(PluginRelease.plugin_key == definition.plugin_key)
                .order_by(PluginRelease.id.desc())
            )
            if latest_release is None:
                continue
            manifest = definition.manifest_json or {}
            items.append(
                {
                    "plugin_key": definition.plugin_key,
                    "name": definition.name,
                    "version": latest_release.version,
                    "capabilities": list(manifest.get("capabilities") or []),
                    "is_official": definition.is_official,
                }
            )
        return items

    async def uninstall_plugin(self, db: AsyncSession, plugin_key: str) -> None:
        in_use = await db.scalar(
            select(SourceInstance.id)
            .where(SourceInstance.plugin_key == plugin_key)
            .limit(1)
        )
        if in_use is not None:
            raise ValueError("PLUGIN_IN_USE")

        definition = await db.scalar(
            select(PluginDefinition).where(PluginDefinition.plugin_key == plugin_key)
        )
        if definition is None:
            raise ValueError("PLUGIN_NOT_INSTALLED")

        await db.execute(
            delete(PluginRelease).where(PluginRelease.plugin_key == plugin_key)
        )
        await db.execute(
            delete(PluginDefinition).where(PluginDefinition.plugin_key == plugin_key)
        )
        await db.commit()

    async def create_source_instance(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        plugin_key: str,
        display_name: str,
        config: Dict[str, Any],
        plugin_version: Optional[str],
        sync_policy: Dict[str, Any],
    ) -> SourceInstance:
        definition = await db.scalar(
            select(PluginDefinition).where(PluginDefinition.plugin_key == plugin_key)
        )
        if definition is None:
            raise ValueError("PLUGIN_NOT_INSTALLED")

        release_query = (
            select(PluginRelease)
            .where(PluginRelease.plugin_key == plugin_key)
            .order_by(PluginRelease.id.desc())
        )
        if plugin_version:
            release_query = (
                select(PluginRelease)
                .where(PluginRelease.plugin_key == plugin_key)
                .where(PluginRelease.version == plugin_version)
                .order_by(PluginRelease.id.desc())
            )
        release = await db.scalar(release_query)
        if release is None:
            raise ValueError("PLUGIN_VERSION_INCOMPATIBLE")

        encrypted = encrypt_config(config)
        source = SourceInstance(
            id=str(uuid.uuid4()),
            user_id=user_id,
            plugin_key=plugin_key,
            plugin_version_pinned=release.version,
            display_name=display_name,
            config_encrypted=encrypted,
            status=SourceInstanceStatus.DRAFT.value,
            health_json={},
            sync_policy_json=sync_policy or {},
        )
        db.add(source)
        await db.flush()
        db.add(SourceSyncState(source_instance_id=source.id, stats_json={}))
        await db.commit()
        await db.refresh(source)
        return source

    async def subscribe_source(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        catalog_source_id: str,
        display_name: Optional[str],
        config_override: Optional[Dict[str, Any]],
    ) -> SourceInstance:
        catalog = await self.discover_sources_catalog()
        source_meta = next(
            (
                item
                for item in catalog
                if item.get("catalog_source_id") == catalog_source_id
            ),
            None,
        )
        if source_meta is None:
            raise ValueError("SOURCE_CONFIG_INVALID")

        installed = await db.scalar(
            select(PluginDefinition).where(
                PluginDefinition.plugin_key == catalog_source_id
            )
        )
        if installed is None:
            await self.install_plugin(db, plugin_key=catalog_source_id, version=None)

        defaults = (
            source_meta.get("default_config") if isinstance(source_meta, dict) else {}
        )
        merged_config = dict(defaults if isinstance(defaults, dict) else {})
        if isinstance(config_override, dict):
            merged_config.update(config_override)

        source = await self.create_source_instance(
            db,
            user_id=user_id,
            plugin_key=catalog_source_id,
            display_name=(
                display_name or str(source_meta.get("name") or catalog_source_id)
            ),
            config=merged_config,
            plugin_version=None,
            sync_policy={},
        )

        await self.test_source(db, source)
        await self.activate_source(db, source)
        await self.sync_source(db, source)
        return source

    async def get_source_instance(
        self, db: AsyncSession, *, user_id: str, source_id: str
    ) -> SourceInstance:
        source = await db.scalar(
            select(SourceInstance)
            .where(SourceInstance.id == source_id)
            .where(SourceInstance.user_id == user_id)
        )
        if source is None:
            raise ValueError("SOURCE_NOT_FOUND")
        return source

    async def delete_source_instance(
        self, db: AsyncSession, source: SourceInstance
    ) -> None:
        await db.execute(
            delete(SourceSyncState).where(
                SourceSyncState.source_instance_id == source.id
            )
        )
        await db.delete(source)
        await db.commit()

    async def list_source_instances(
        self, db: AsyncSession, *, user_id: str
    ) -> List[SourceInstance]:
        rows = (
            (
                await db.execute(
                    select(SourceInstance)
                    .where(SourceInstance.user_id == user_id)
                    .order_by(SourceInstance.updated_at.desc())
                )
            )
            .scalars()
            .all()
        )
        return list(rows)

    async def get_source_sync_state(
        self, db: AsyncSession, source_id: str
    ) -> Optional[SourceSyncState]:
        return await db.scalar(
            select(SourceSyncState).where(
                SourceSyncState.source_instance_id == source_id
            )
        )

    async def _get_connector_for_source(self, db: AsyncSession, source: SourceInstance):
        definition = await db.scalar(
            select(PluginDefinition).where(
                PluginDefinition.plugin_key == source.plugin_key
            )
        )
        if definition is None:
            raise ValueError("PLUGIN_NOT_INSTALLED")
        manifest = definition.manifest_json or {}
        entry = manifest.get("entry") or {}
        connector_name = str(entry.get("name") or "")
        if not connector_name:
            raise ValueError("PLUGIN_CAPABILITY_MISSING")
        return connector_runtime.get(connector_name), manifest

    async def test_source(
        self, db: AsyncSession, source: SourceInstance
    ) -> Dict[str, Any]:
        source.status = SourceInstanceStatus.TESTING.value
        await db.flush()
        connector, _ = await self._get_connector_for_source(db, source)
        config = decrypt_config(source.config_encrypted)
        health = await connector.healthcheck(config)
        source.health_json = health
        source.status = SourceInstanceStatus.DRAFT.value
        state = await self.get_source_sync_state(db, source.id)
        if state:
            state.last_error_code = None
            state.last_error_message = None
            state.last_success_at = _utc_now()
        await db.commit()
        return health

    async def activate_source(self, db: AsyncSession, source: SourceInstance) -> None:
        source.status = SourceInstanceStatus.ACTIVE.value
        await db.commit()

    async def disable_source(self, db: AsyncSession, source: SourceInstance) -> None:
        source.status = SourceInstanceStatus.DISABLED.value
        await db.commit()

    async def sync_source(
        self, db: AsyncSession, source: SourceInstance
    ) -> Dict[str, Any]:
        self._cache_delete_prefix(f"collections:{source.id}")
        self._cache_delete_prefix(f"items:{source.id}:")
        self._cache_delete_prefix(f"books:{source.id}")
        self._cache_delete_prefix(f"books_resource_map:{source.id}")
        self._cache_delete_prefix(f"resolve:{source.id}:")

        connector, _ = await self._get_connector_for_source(db, source)
        config = decrypt_config(source.config_encrypted)
        collections = await connector.list_collections(config)
        state = await self.get_source_sync_state(db, source.id)
        now = _utc_now()
        if state:
            state.last_sync_at = now
            state.last_success_at = now
            state.last_error_code = None
            state.last_error_message = None
            state.stats_json = {"collection_count": len(collections)}
        await db.commit()
        return {"collection_count": len(collections)}

    async def list_collections(
        self, db: AsyncSession, source: SourceInstance
    ) -> List[Dict[str, Any]]:
        cache_key = f"collections:{source.id}"
        cached = self._cache_get(cache_key)
        if cached is not None:
            return cached
        connector, _ = await self._get_connector_for_source(db, source)
        config = decrypt_config(source.config_encrypted)
        result = await connector.list_collections(config)
        self._cache_set(cache_key, result, ttl_seconds=300)
        return result

    async def list_items(
        self, db: AsyncSession, source: SourceInstance, collection_id: Optional[str]
    ) -> List[Dict[str, Any]]:
        cache_key = f"items:{source.id}:{collection_id or ''}"
        cached = self._cache_get(cache_key)
        if cached is not None:
            return cached
        connector, _ = await self._get_connector_for_source(db, source)
        config = decrypt_config(source.config_encrypted)
        result = await connector.list_items(config=config, collection_id=collection_id)
        self._cache_set(cache_key, result, ttl_seconds=300)
        return result

    async def list_books(
        self, db: AsyncSession, source: SourceInstance
    ) -> List[Dict[str, Any]]:
        cache_key = f"books:{source.id}"
        cached = self._cache_get(cache_key)
        if cached is not None:
            return cached

        collections = await self.list_collections(db, source)
        max_collections = (
            8 if source.plugin_key == "builtin-github-epub-directory" else 64
        )
        collections = sorted(
            collections,
            key=lambda item: str(item.get("collection_id") or item.get("title") or ""),
            reverse=True,
        )[:max_collections]

        books: List[Dict[str, Any]] = []
        resource_map: Dict[str, Dict[str, Any]] = {}
        for collection in collections:
            collection_id = str(collection.get("collection_id") or "")
            if not collection_id:
                continue
            try:
                items = await self.list_items(db, source, collection_id=collection_id)
            except ValueError as exc:
                if str(exc).startswith("UPSTREAM_RATE_LIMITED"):
                    break
                continue
            for item in items:
                resource = item.get("resource") or {}
                media_type = str(resource.get("media_type") or "")
                if media_type not in {
                    "epub",
                    "audio",
                    "video",
                    "epub_local_chapter",
                    "file",
                }:
                    continue
                item_id = str(item.get("item_id") or "")
                if item_id:
                    resource_map[item_id] = {
                        "item_id": item_id,
                        "collection_id": collection_id,
                        "resource": dict(resource)
                        if isinstance(resource, dict)
                        else {},
                    }
                books.append(
                    {
                        "book_id": item_id,
                        "title": str(
                            item.get("title") or item.get("item_id") or "Untitled"
                        ),
                        "collection_id": collection_id,
                        "media_type": media_type,
                    }
                )
        # de-duplicate by book_id while preserving order
        seen = set()
        unique_books: List[Dict[str, Any]] = []
        for book in books:
            book_id = book.get("book_id")
            if not book_id or book_id in seen:
                continue
            seen.add(book_id)
            unique_books.append(book)
        self._cache_set(
            f"books_resource_map:{source.id}", resource_map, ttl_seconds=300
        )
        self._cache_set(cache_key, unique_books, ttl_seconds=300)
        return unique_books

    async def list_book_units(
        self, db: AsyncSession, source: SourceInstance, book_id: str
    ) -> List[Dict[str, Any]]:
        # v1 simplified: each remote book is treated as one study unit.
        title = book_id.rsplit("/", 1)[-1] if "/" in book_id else book_id
        return [
            {
                "unit_id": "0",
                "title": f"{title} (Full Book)",
                "book_id": book_id,
            }
        ]

    async def resolve_book_bundle(
        self,
        db: AsyncSession,
        source: SourceInstance,
        *,
        book_id: str,
        unit_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        resource_map = self._cache_get(f"books_resource_map:{source.id}")
        if isinstance(resource_map, dict):
            cached = resource_map.get(book_id)
            if isinstance(cached, dict):
                resource = cached.get("resource")
                if isinstance(resource, dict):
                    return await self.resolve_item(
                        db,
                        source,
                        item_id=str(cached.get("item_id") or book_id),
                        resource=resource,
                    )

        if source.plugin_key == "builtin-github-epub-directory" and "/" in book_id:
            collection_id = book_id.rsplit("/", 1)[0]
            if collection_id:
                items = await self.list_items(db, source, collection_id=collection_id)
                matched_item = next(
                    (
                        item
                        for item in items
                        if str(item.get("item_id") or "") == book_id
                    ),
                    None,
                )
                if matched_item is not None:
                    resource = matched_item.get("resource")
                    if not isinstance(resource, dict):
                        raise ValueError("RESOURCE_UNSUPPORTED")
                    return await self.resolve_item(
                        db,
                        source,
                        item_id=str(matched_item.get("item_id") or book_id),
                        resource=resource,
                    )

        collections = await self.list_collections(db, source)
        matched_item: Optional[Dict[str, Any]] = None
        for collection in collections:
            collection_id = str(collection.get("collection_id") or "")
            if not collection_id:
                continue
            items = await self.list_items(db, source, collection_id=collection_id)
            matched_item = next(
                (item for item in items if str(item.get("item_id") or "") == book_id),
                None,
            )
            if matched_item is not None:
                break

        if matched_item is None:
            raise ValueError("RESOURCE_UNSUPPORTED")

        resource = matched_item.get("resource")
        if not isinstance(resource, dict):
            raise ValueError("RESOURCE_UNSUPPORTED")
        return await self.resolve_item(
            db,
            source,
            item_id=str(matched_item.get("item_id") or book_id),
            resource=resource,
        )

    async def resolve_item(
        self,
        db: AsyncSession,
        source: SourceInstance,
        item_id: str,
        resource: Optional[Dict[str, Any]],
    ) -> Dict[str, Any]:
        connector, _ = await self._get_connector_for_source(db, source)
        config = decrypt_config(source.config_encrypted)
        if not resource:
            raise ValueError("RESOURCE_UNSUPPORTED")

        resource_url = str(resource.get("url") or "")
        resolve_cache_key = (
            f"resolve:{source.id}:{item_id}:"
            f"{resource.get('checksum') or hashlib.sha1(resource_url.encode('utf-8')).hexdigest()}"
        )
        cached = self._cache_get(resolve_cache_key)
        if cached is not None:
            return cached

        bundle = await connector.resolve_resource(
            config=config,
            item_id=item_id,
            resource=resource,
        )
        assets: List[Dict[str, Any]] = []
        for asset in list(bundle.get("assets") or []):
            upstream = str(asset.get("url") or "")
            if not upstream:
                continue
            asset_id = _encode_asset_payload(source.id, upstream)
            copied = dict(asset)
            copied["asset_id"] = asset_id
            copied["url"] = f"/api/reading-sources/{source.id}/asset/{asset_id}"
            assets.append(copied)
        bundle["assets"] = assets
        self._cache_set(resolve_cache_key, bundle, ttl_seconds=900)
        return bundle

    async def fetch_asset(self, source: SourceInstance, asset_id: str):
        payload = _decode_asset_payload(asset_id)
        if payload["source_id"] != source.id:
            raise ValueError("ASSET_FORBIDDEN")

        parsed = httpx.URL(payload["upstream_url"])
        if not parsed.host:
            raise ValueError("ASSET_FORBIDDEN")
        if self._is_forbidden_host(parsed.host):
            raise ValueError("ASSET_FORBIDDEN")

        async with httpx.AsyncClient(
            verify=settings.OUTBOUND_SSL_VERIFY, timeout=60.0
        ) as client:
            response = await client.get(str(parsed))
            response.raise_for_status()
            return {
                "content": response.content,
                "content_type": response.headers.get(
                    "content-type", "application/octet-stream"
                ),
                "cache_control": response.headers.get(
                    "cache-control", "public, max-age=600"
                ),
            }


plugin_service = PluginSystemService()
