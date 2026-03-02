import base64
import hashlib
import hmac
import ipaddress
import json
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import unquote
from urllib.parse import quote

import httpx
from sqlalchemy import delete
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.content.source_subscription_orm import (
    SourceDefinition,
    SourceDefinitionRelease,
    SourceSubscription,
    SourceSubscriptionSyncState,
    UserSourceRegistry,
)
from app.models.content.source_subscription_schemas import SourceSubscriptionStatus
from app.services.source_subscriptions.connectors import connector_runtime
from app.services.source_subscriptions.crypto import decrypt_config, encrypt_config
from app.services.source_subscriptions.registry import source_registry_service


def _utc_now() -> datetime:
    # DB columns use TIMESTAMP WITHOUT TIME ZONE, keep naive UTC here.
    return datetime.utcnow()


def _asset_signing_key() -> bytes:
    value = settings.SOURCE_ASSET_SIGNING_KEY.strip() or settings.SECRET_KEY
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


PREPARE_STATUS_NOT_PREPARED = "not_prepared"
PREPARE_STATUS_PREPARING = "preparing"
PREPARE_STATUS_READY = "ready"
PREPARE_STATUS_FAILED = "failed"
PREPARE_STATUS_STALE = "stale"


class SourceSubscriptionService:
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

    def _extract_books_snapshot(
        self, state: Optional[SourceSubscriptionSyncState]
    ) -> Tuple[List[Dict[str, Any]], Dict[str, Dict[str, Any]]]:
        if state is None or not isinstance(state.stats_json, dict):
            return [], {}
        books_snapshot = state.stats_json.get("books_snapshot")
        resource_map = state.stats_json.get("books_resource_map")
        books = books_snapshot if isinstance(books_snapshot, list) else []
        resources = resource_map if isinstance(resource_map, dict) else {}
        return books, resources

    def _extract_books_prepare_state(
        self, state: Optional[SourceSubscriptionSyncState]
    ) -> Dict[str, Dict[str, Any]]:
        if state is None or not isinstance(state.stats_json, dict):
            return {}
        prepare_state = state.stats_json.get("books_prepare_state")
        return prepare_state if isinstance(prepare_state, dict) else {}

    def _resource_fingerprint(self, resource: Optional[Dict[str, Any]]) -> str:
        if not isinstance(resource, dict):
            return ""
        checksum = str(resource.get("checksum") or "").strip()
        if checksum:
            return checksum[:128]
        url = str(resource.get("url") or "").strip()
        if not url:
            return ""
        return hashlib.sha1(url.encode("utf-8")).hexdigest()

    def _normalize_book_key(self, value: str) -> str:
        return unquote(str(value or "")).strip().strip("/")

    def _lookup_resource_entry(
        self, resource_map: Dict[str, Dict[str, Any]], book_id: str
    ) -> Optional[Dict[str, Any]]:
        direct = resource_map.get(book_id)
        if isinstance(direct, dict):
            return direct

        target = self._normalize_book_key(book_id)
        for key, value in resource_map.items():
            if not isinstance(value, dict):
                continue
            if self._normalize_book_key(key) == target:
                return value
        return None

    def _build_github_fallback_resource(
        self,
        *,
        source: SourceSubscription,
        book_id: str,
    ) -> Optional[Dict[str, Any]]:
        if source.source_definition_id != "builtin-github-epub-directory":
            return None

        config = decrypt_config(source.config_encrypted)
        tree_url = str(config.get("tree_url") or "").strip()
        if not tree_url:
            return None
        try:
            parsed = httpx.URL(tree_url)
            if (parsed.host or "").lower() != "github.com":
                return None
            chunks = [chunk for chunk in (parsed.path or "").split("/") if chunk]
            if len(chunks) < 4 or chunks[2] != "tree":
                return None
            owner, repo, ref = chunks[0], chunks[1], chunks[3]
            base_path = "/".join(chunks[4:]).strip("/")
            normalized_book_id = self._normalize_book_key(book_id)
            if not normalized_book_id:
                return None
            if base_path and not normalized_book_id.startswith(base_path + "/"):
                full_path = f"{base_path}/{normalized_book_id}"
            else:
                full_path = normalized_book_id
            raw_url = (
                f"https://raw.githubusercontent.com/{owner}/{repo}/{ref}/{full_path}"
            )
            return {
                "item_id": normalized_book_id,
                "collection_id": normalized_book_id.rsplit("/", 1)[0]
                if "/" in normalized_book_id
                else "index",
                "resource": {
                    "media_type": "epub",
                    "url": raw_url,
                    "mime": "application/epub+zip",
                },
            }
        except Exception:
            return None

    def _build_prepare_status_snapshot(
        self,
        *,
        entry: Optional[Dict[str, Any]],
        resource: Optional[Dict[str, Any]],
    ) -> Dict[str, Any]:
        payload = dict(entry) if isinstance(entry, dict) else {}
        status = str(payload.get("status") or PREPARE_STATUS_NOT_PREPARED)
        payload["status"] = status
        payload["resource_fingerprint"] = self._resource_fingerprint(resource)
        payload.setdefault("last_error_code", None)
        payload.setdefault("last_error_message", None)
        payload.setdefault("updated_at", None)
        metadata = payload.get("metadata")
        payload["metadata"] = metadata if isinstance(metadata, dict) else {}
        return payload

    def _is_forbidden_host(self, host: str) -> bool:
        lowered = host.lower().strip()
        if lowered in {"localhost", "127.0.0.1", "::1"}:
            return True
        try:
            ip = ipaddress.ip_address(lowered)
            return ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved
        except ValueError:
            return False

    def _normalize_registry_url(self, url: str) -> str:
        raw = str(url or "").strip()
        if not raw:
            raise ValueError("SOURCE_CONFIG_INVALID")
        try:
            parsed = httpx.URL(raw)
        except Exception as exc:
            raise ValueError("SOURCE_CONFIG_INVALID") from exc
        if parsed.scheme not in {"http", "https"}:
            raise ValueError("SOURCE_CONFIG_INVALID")
        if not parsed.host:
            raise ValueError("SOURCE_CONFIG_INVALID")
        if self._is_forbidden_host(parsed.host):
            raise ValueError("SOURCE_CONFIG_INVALID")
        return str(parsed)

    async def list_user_registry_sources(
        self,
        db: AsyncSession,
        *,
        user_id: str,
    ) -> List[UserSourceRegistry]:
        rows = (
            (
                await db.execute(
                    select(UserSourceRegistry)
                    .where(UserSourceRegistry.user_id == user_id)
                    .order_by(UserSourceRegistry.updated_at.desc())
                )
            )
            .scalars()
            .all()
        )
        return list(rows)

    async def add_user_registry_source(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        display_name: Optional[str],
        registry_url: str,
    ) -> UserSourceRegistry:
        normalized_url = self._normalize_registry_url(registry_url)

        existing = await db.scalar(
            select(UserSourceRegistry)
            .where(UserSourceRegistry.user_id == user_id)
            .where(UserSourceRegistry.registry_url == normalized_url)
        )
        if existing is not None:
            existing.enabled = True
            if display_name and str(display_name).strip():
                existing.display_name = str(display_name).strip()
            await db.commit()
            await db.refresh(existing)
            return existing

        record = UserSourceRegistry(
            id=str(uuid.uuid4()),
            user_id=user_id,
            display_name=(
                str(display_name).strip() if display_name else normalized_url
            ),
            registry_url=normalized_url,
            enabled=True,
        )
        db.add(record)
        await db.commit()
        await db.refresh(record)
        return record

    async def delete_user_registry_source(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        registry_id: str,
    ) -> None:
        record = await db.scalar(
            select(UserSourceRegistry)
            .where(UserSourceRegistry.user_id == user_id)
            .where(UserSourceRegistry.id == registry_id)
        )
        if record is None:
            raise ValueError("SOURCE_NOT_FOUND")
        await db.delete(record)
        await db.commit()

    async def get_user_registry_urls(
        self, db: AsyncSession, *, user_id: str
    ) -> List[str]:
        items = await self.list_user_registry_sources(db, user_id=user_id)
        urls = []
        for item in items:
            if not item.enabled:
                continue
            url = str(item.registry_url or "").strip()
            if url:
                urls.append(url)
        return urls

    async def discover_source_registry(
        self,
        *,
        additional_registry_urls: Optional[List[str]] = None,
        force_refresh: bool = False,
    ) -> Dict[str, Any]:
        return await source_registry_service.load_source_registry(
            force_refresh=force_refresh,
            additional_urls=additional_registry_urls,
        )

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

    async def discover_source_definitions(
        self,
        *,
        additional_registry_urls: Optional[List[str]] = None,
        force_refresh: bool = False,
        q: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        payload = await source_registry_service.load_source_registry(
            force_refresh=force_refresh,
            additional_urls=additional_registry_urls,
        )
        query = str(q or "").strip().lower()
        catalog: List[Dict[str, Any]] = []
        for source_definition in payload.get("sources", []):
            source_definition_id = str(
                source_definition.get("source_definition_id") or ""
            ).strip()
            if not source_definition_id:
                continue
            manifest = source_definition.get("manifest") or {}
            defaults = self._manifest_default_config(manifest)
            connector_type = str((manifest.get("entry") or {}).get("name") or "generic")
            resource_domain = str(
                source_definition.get("resource_domain")
                or (manifest.get("metadata") or {}).get("resource_domain")
                or "reading"
            )
            item = {
                "source_definition_id": source_definition_id,
                "name": source_definition.get("name") or source_definition_id,
                "description": source_definition.get("description") or "",
                "source_type": connector_type,
                "connector_type": connector_type,
                "resource_domain": resource_domain,
                "default_config": defaults,
            }
            if query:
                haystack = " ".join(
                    [
                        str(item.get("source_definition_id") or ""),
                        str(item.get("name") or ""),
                        str(item.get("description") or ""),
                        str(item.get("connector_type") or ""),
                        str(item.get("resource_domain") or ""),
                    ]
                ).lower()
                if query not in haystack:
                    continue
            catalog.append(item)
        return catalog

    async def upsert_source_definition(
        self,
        db: AsyncSession,
        source_definition_id: str,
        version: Optional[str],
        additional_registry_urls: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        resolved = await source_registry_service.resolve_source_release(
            source_definition_id=source_definition_id,
            version=version,
            additional_urls=additional_registry_urls,
        )
        manifest = resolved.manifest
        if str(manifest.get("source_definition_id") or "") != source_definition_id:
            raise ValueError("SOURCE_CONFIG_INVALID")

        definition = await db.scalar(
            select(SourceDefinition).where(
                SourceDefinition.source_definition_id == source_definition_id
            )
        )
        if definition is None:
            definition = SourceDefinition(
                source_definition_id=source_definition_id,
                name=str(manifest.get("name") or source_definition_id),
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
            select(SourceDefinitionRelease)
            .where(SourceDefinitionRelease.source_definition_id == source_definition_id)
            .where(SourceDefinitionRelease.version == resolved.version)
        )
        if existing_release is None:
            db.add(
                SourceDefinitionRelease(
                    source_definition_ref_id=definition.id,
                    source_definition_id=source_definition_id,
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
            "source_definition_id": source_definition_id,
            "definition_version": resolved.version,
            "capabilities": list(manifest.get("capabilities") or []),
        }

    async def list_source_definitions(self, db: AsyncSession) -> List[Dict[str, Any]]:
        definitions = (
            (
                await db.execute(
                    select(SourceDefinition).order_by(
                        SourceDefinition.source_definition_id
                    )
                )
            )
            .scalars()
            .all()
        )
        items: List[Dict[str, Any]] = []
        for definition in definitions:
            latest_release = await db.scalar(
                select(SourceDefinitionRelease)
                .where(
                    SourceDefinitionRelease.source_definition_id
                    == definition.source_definition_id
                )
                .order_by(SourceDefinitionRelease.id.desc())
            )
            if latest_release is None:
                continue
            manifest = definition.manifest_json or {}
            items.append(
                {
                    "source_definition_id": definition.source_definition_id,
                    "name": definition.name,
                    "definition_version": latest_release.version,
                    "capabilities": list(manifest.get("capabilities") or []),
                    "is_official": definition.is_official,
                }
            )
        return items

    async def remove_source_definition(
        self, db: AsyncSession, source_definition_id: str
    ) -> None:
        in_use = await db.scalar(
            select(SourceSubscription.id)
            .where(SourceSubscription.source_definition_id == source_definition_id)
            .limit(1)
        )
        if in_use is not None:
            raise ValueError("SOURCE_DEFINITION_IN_USE")

        definition = await db.scalar(
            select(SourceDefinition).where(
                SourceDefinition.source_definition_id == source_definition_id
            )
        )
        if definition is None:
            raise ValueError("SOURCE_DEFINITION_NOT_FOUND")

        await db.execute(
            delete(SourceDefinitionRelease).where(
                SourceDefinitionRelease.source_definition_id == source_definition_id
            )
        )
        await db.execute(
            delete(SourceDefinition).where(
                SourceDefinition.source_definition_id == source_definition_id
            )
        )
        await db.commit()

    async def create_subscription(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        source_definition_id: str,
        display_name: str,
        config: Dict[str, Any],
        definition_version: Optional[str],
        sync_policy: Dict[str, Any],
    ) -> SourceSubscription:
        definition = await db.scalar(
            select(SourceDefinition).where(
                SourceDefinition.source_definition_id == source_definition_id
            )
        )
        if definition is None:
            raise ValueError("SOURCE_DEFINITION_NOT_FOUND")

        release_query = (
            select(SourceDefinitionRelease)
            .where(SourceDefinitionRelease.source_definition_id == source_definition_id)
            .order_by(SourceDefinitionRelease.id.desc())
        )
        if definition_version:
            release_query = (
                select(SourceDefinitionRelease)
                .where(
                    SourceDefinitionRelease.source_definition_id == source_definition_id
                )
                .where(SourceDefinitionRelease.version == definition_version)
                .order_by(SourceDefinitionRelease.id.desc())
            )
        release = await db.scalar(release_query)
        if release is None:
            raise ValueError("SOURCE_DEFINITION_VERSION_INCOMPATIBLE")

        encrypted = encrypt_config(config)
        source = SourceSubscription(
            id=str(uuid.uuid4()),
            user_id=user_id,
            source_definition_id=source_definition_id,
            definition_version=release.version,
            display_name=display_name,
            config_encrypted=encrypted,
            status=SourceSubscriptionStatus.DRAFT.value,
            health_json={},
            sync_policy_json=sync_policy or {},
        )
        db.add(source)
        await db.flush()
        db.add(SourceSubscriptionSyncState(subscription_id=source.id, stats_json={}))
        await db.commit()
        await db.refresh(source)
        return source

    async def subscribe_source_definition(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        source_definition_id: str,
        display_name: Optional[str],
        config_override: Optional[Dict[str, Any]],
        additional_registry_urls: Optional[List[str]] = None,
    ) -> SourceSubscription:
        catalog = await self.discover_source_definitions(
            additional_registry_urls=additional_registry_urls
        )
        source_meta = next(
            (
                item
                for item in catalog
                if item.get("source_definition_id") == source_definition_id
            ),
            None,
        )
        if source_meta is None:
            raise ValueError("SOURCE_CONFIG_INVALID")

        installed = await db.scalar(
            select(SourceDefinition).where(
                SourceDefinition.source_definition_id == source_definition_id
            )
        )
        if installed is None:
            await self.upsert_source_definition(
                db,
                source_definition_id=source_definition_id,
                version=None,
                additional_registry_urls=additional_registry_urls,
            )

        defaults = (
            source_meta.get("default_config") if isinstance(source_meta, dict) else {}
        )
        merged_config = dict(defaults if isinstance(defaults, dict) else {})
        if isinstance(config_override, dict):
            merged_config.update(config_override)

        source = await self.create_subscription(
            db,
            user_id=user_id,
            source_definition_id=source_definition_id,
            display_name=(
                display_name or str(source_meta.get("name") or source_definition_id)
            ),
            config=merged_config,
            definition_version=None,
            sync_policy={},
        )

        await self.test_subscription(db, source)
        await self.activate_subscription(db, source)
        await self.sync_subscription(db, source)
        return source

    async def get_subscription(
        self, db: AsyncSession, *, user_id: str, source_id: str
    ) -> SourceSubscription:
        source = await db.scalar(
            select(SourceSubscription)
            .where(SourceSubscription.id == source_id)
            .where(SourceSubscription.user_id == user_id)
        )
        if source is None:
            raise ValueError("SOURCE_NOT_FOUND")
        return source

    async def delete_subscription(
        self, db: AsyncSession, source: SourceSubscription
    ) -> None:
        await db.execute(
            delete(SourceSubscriptionSyncState).where(
                SourceSubscriptionSyncState.subscription_id == source.id
            )
        )
        await db.delete(source)
        await db.commit()

    async def list_subscriptions(
        self, db: AsyncSession, *, user_id: str
    ) -> List[SourceSubscription]:
        rows = (
            (
                await db.execute(
                    select(SourceSubscription)
                    .where(SourceSubscription.user_id == user_id)
                    .order_by(SourceSubscription.updated_at.desc())
                )
            )
            .scalars()
            .all()
        )
        return list(rows)

    async def get_subscription_sync_state(
        self, db: AsyncSession, source_id: str
    ) -> Optional[SourceSubscriptionSyncState]:
        return await db.scalar(
            select(SourceSubscriptionSyncState).where(
                SourceSubscriptionSyncState.subscription_id == source_id
            )
        )

    async def _get_connector_for_subscription(
        self, db: AsyncSession, source: SourceSubscription
    ):
        definition = await db.scalar(
            select(SourceDefinition).where(
                SourceDefinition.source_definition_id == source.source_definition_id
            )
        )
        if definition is None:
            raise ValueError("SOURCE_DEFINITION_NOT_FOUND")
        manifest = definition.manifest_json or {}
        entry = manifest.get("entry") or {}
        connector_name = str(entry.get("name") or "")
        if not connector_name:
            raise ValueError("SOURCE_DEFINITION_CAPABILITY_MISSING")
        return connector_runtime.get(connector_name), manifest

    async def test_subscription(
        self, db: AsyncSession, source: SourceSubscription
    ) -> Dict[str, Any]:
        source.status = SourceSubscriptionStatus.TESTING.value
        await db.flush()
        connector, _ = await self._get_connector_for_subscription(db, source)
        config = decrypt_config(source.config_encrypted)
        health = await connector.healthcheck(config)
        source.health_json = health
        source.status = SourceSubscriptionStatus.DRAFT.value
        state = await self.get_subscription_sync_state(db, source.id)
        if state:
            state.last_error_code = None
            state.last_error_message = None
            state.last_success_at = _utc_now()
        await db.commit()
        return health

    async def activate_subscription(
        self, db: AsyncSession, source: SourceSubscription
    ) -> None:
        source.status = SourceSubscriptionStatus.ACTIVE.value
        await db.commit()

    async def disable_subscription(
        self, db: AsyncSession, source: SourceSubscription
    ) -> None:
        source.status = SourceSubscriptionStatus.DISABLED.value
        await db.commit()

    async def sync_subscription(
        self, db: AsyncSession, source: SourceSubscription
    ) -> Dict[str, Any]:
        self._cache_delete_prefix(f"collections:{source.id}")
        self._cache_delete_prefix(f"items:{source.id}:")
        self._cache_delete_prefix(f"books:{source.id}")
        self._cache_delete_prefix(f"books_resource_map:{source.id}")
        self._cache_delete_prefix(f"resolve:{source.id}:")

        connector, _ = await self._get_connector_for_subscription(db, source)
        config = decrypt_config(source.config_encrypted)
        collections = await connector.list_collections(config)
        books, resource_map = await self._collect_books_from_upstream(db, source)
        state = await self.get_subscription_sync_state(db, source.id)
        now = _utc_now()
        if state:
            stats_json = (
                dict(state.stats_json) if isinstance(state.stats_json, dict) else {}
            )
            existing_prepare_state = stats_json.get("books_prepare_state")
            prepare_state = (
                existing_prepare_state
                if isinstance(existing_prepare_state, dict)
                else {}
            )
            normalized_prepare_state: Dict[str, Dict[str, Any]] = {}
            for book in books:
                book_id = str(book.get("book_id") or "")
                if not book_id:
                    continue
                resource_entry = resource_map.get(book_id)
                resource_payload = (
                    resource_entry.get("resource")
                    if isinstance(resource_entry, dict)
                    else None
                )
                fingerprint = self._resource_fingerprint(resource_payload)
                previous = prepare_state.get(book_id)
                normalized = self._build_prepare_status_snapshot(
                    entry=previous,
                    resource=resource_payload,
                )
                if (
                    normalized.get("status") == PREPARE_STATUS_READY
                    and str(normalized.get("resource_fingerprint") or "") != fingerprint
                ):
                    normalized["status"] = PREPARE_STATUS_STALE
                normalized["resource_fingerprint"] = fingerprint
                normalized_prepare_state[book_id] = normalized

            stats_json.update(
                {
                    "collection_count": len(collections),
                    "book_count": len(books),
                    "books_snapshot": books,
                    "books_resource_map": resource_map,
                    "books_prepare_state": normalized_prepare_state,
                }
            )
            state.last_sync_at = now
            state.last_success_at = now
            state.last_error_code = None
            state.last_error_message = None
            state.stats_json = stats_json
        self._cache_set(
            f"books_resource_map:{source.id}", resource_map, ttl_seconds=300
        )
        self._cache_set(f"books:{source.id}", books, ttl_seconds=300)
        await db.commit()
        return {"collection_count": len(collections), "book_count": len(books)}

    async def list_collections(
        self, db: AsyncSession, source: SourceSubscription
    ) -> List[Dict[str, Any]]:
        cache_key = f"collections:{source.id}"
        cached = self._cache_get(cache_key)
        if cached is not None:
            return cached
        connector, _ = await self._get_connector_for_subscription(db, source)
        config = decrypt_config(source.config_encrypted)
        result = await connector.list_collections(config)
        self._cache_set(cache_key, result, ttl_seconds=300)
        return result

    async def list_items(
        self, db: AsyncSession, source: SourceSubscription, collection_id: Optional[str]
    ) -> List[Dict[str, Any]]:
        cache_key = f"items:{source.id}:{collection_id or ''}"
        cached = self._cache_get(cache_key)
        if cached is not None:
            return cached
        connector, _ = await self._get_connector_for_subscription(db, source)
        config = decrypt_config(source.config_encrypted)
        result = await connector.list_items(config=config, collection_id=collection_id)
        self._cache_set(cache_key, result, ttl_seconds=300)
        return result

    async def _collect_books_from_upstream(
        self, db: AsyncSession, source: SourceSubscription
    ) -> Tuple[List[Dict[str, Any]], Dict[str, Dict[str, Any]]]:
        books: List[Dict[str, Any]] = []
        resource_map: Dict[str, Dict[str, Any]] = {}

        def push_items(
            items: List[Dict[str, Any]], fallback_collection_id: str = ""
        ) -> None:
            for item in items:
                resource = item.get("resource") or {}
                metadata = item.get("metadata") or {}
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
                collection_id = str(
                    item.get("collection_id") or fallback_collection_id or "index"
                )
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
                        "cover_url": metadata.get("cover_url")
                        if isinstance(metadata, dict)
                        else None,
                        "published_at": metadata.get("published_at")
                        if isinstance(metadata, dict)
                        else None,
                        "is_latest": metadata.get("is_latest")
                        if isinstance(metadata, dict)
                        else None,
                    }
                )

        if source.source_definition_id == "builtin-github-epub-directory":
            config = decrypt_config(source.config_encrypted)
            if str(config.get("index_url") or "").strip():
                try:
                    index_items = await self.list_items(db, source, collection_id=None)
                    push_items(index_items)
                except ValueError as exc:
                    if str(exc).startswith("UPSTREAM_RATE_LIMITED"):
                        pass
                    else:
                        raise
            else:
                collections = await self.list_collections(db, source)
                max_collections = 8
                collections = sorted(
                    collections,
                    key=lambda item: str(
                        item.get("collection_id") or item.get("title") or ""
                    ),
                    reverse=True,
                )[:max_collections]

                for collection in collections:
                    collection_id = str(collection.get("collection_id") or "")
                    if not collection_id:
                        continue
                    try:
                        items = await self.list_items(
                            db, source, collection_id=collection_id
                        )
                    except ValueError as exc:
                        if str(exc).startswith("UPSTREAM_RATE_LIMITED"):
                            break
                        continue
                    push_items(items, fallback_collection_id=collection_id)
        else:
            collections = await self.list_collections(db, source)
            max_collections = 64
            collections = sorted(
                collections,
                key=lambda item: str(
                    item.get("collection_id") or item.get("title") or ""
                ),
                reverse=True,
            )[:max_collections]

            for collection in collections:
                collection_id = str(collection.get("collection_id") or "")
                if not collection_id:
                    continue
                try:
                    items = await self.list_items(
                        db, source, collection_id=collection_id
                    )
                except ValueError as exc:
                    if str(exc).startswith("UPSTREAM_RATE_LIMITED"):
                        break
                    continue
                push_items(items, fallback_collection_id=collection_id)
        # de-duplicate by book_id while preserving order
        seen = set()
        unique_books: List[Dict[str, Any]] = []
        for book in books:
            book_id = book.get("book_id")
            if not book_id or book_id in seen:
                continue
            seen.add(book_id)
            unique_books.append(book)
        return unique_books, resource_map

    async def list_books(
        self,
        db: AsyncSession,
        source: SourceSubscription,
        *,
        q: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        cache_key = f"books:{source.id}"
        cached = self._cache_get(cache_key)
        if cached is not None:
            query = str(q or "").strip().lower()
            if not query:
                return cached
            filtered_cached: List[Dict[str, Any]] = []
            for item in cached:
                title = str(item.get("title") or "")
                book_id = str(item.get("book_id") or "")
                collection_id = str(item.get("collection_id") or "")
                haystack = f"{title} {book_id} {collection_id}".lower()
                if query in haystack:
                    filtered_cached.append(item)
            return filtered_cached

        state = await self.get_subscription_sync_state(db, source.id)
        if state is None:
            db.add(
                SourceSubscriptionSyncState(subscription_id=source.id, stats_json={})
            )
            await db.commit()
            state = await self.get_subscription_sync_state(db, source.id)
        books, resource_map = self._extract_books_snapshot(state)
        prepare_state = self._extract_books_prepare_state(state)

        local_cover_url_by_book_id: Dict[str, str] = {}
        needs_local_cover_lookup = False
        for book in books:
            if not isinstance(book, dict):
                continue
            if str(book.get("cover_url") or "").strip():
                continue
            book_id = str(book.get("book_id") or "")
            if not book_id:
                continue
            entry = prepare_state.get(book_id)
            if isinstance(entry, dict) and entry.get("status") == PREPARE_STATUS_READY:
                needs_local_cover_lookup = True
                break

        if needs_local_cover_lookup:
            try:
                from app.services.content_providers.epub_provider import EpubProvider

                provider = EpubProvider()
                for entry in provider.list_books():
                    item_id = str(entry.get("id") or "").strip()
                    cover_path = str(entry.get("cover_path") or "").strip()
                    if not item_id or not cover_path:
                        continue
                    encoded_path = quote(cover_path, safe="")
                    local_cover_url_by_book_id[item_id] = (
                        f"/api/content/asset?source_id=epub:{item_id}:0&path={encoded_path}"
                    )
            except Exception:
                local_cover_url_by_book_id = {}

        books_with_prepare: List[Dict[str, Any]] = []
        for book in books:
            copied = dict(book) if isinstance(book, dict) else {}
            book_id = str(copied.get("book_id") or "")
            resource_entry = resource_map.get(book_id)
            resource_payload = (
                resource_entry.get("resource")
                if isinstance(resource_entry, dict)
                else None
            )
            prepare_snapshot = self._build_prepare_status_snapshot(
                entry=prepare_state.get(book_id) if book_id else None,
                resource=resource_payload,
            )
            copied["prepare_status"] = prepare_snapshot

            if (
                not str(copied.get("cover_url") or "").strip()
                and prepare_snapshot.get("status") == PREPARE_STATUS_READY
            ):
                metadata: Dict[str, Any] = {}
                metadata_value = prepare_snapshot.get("metadata")
                if isinstance(metadata_value, dict):
                    metadata = metadata_value
                local_book_id = str(metadata.get("local_book_id") or "").strip()
                if local_book_id and local_book_id in local_cover_url_by_book_id:
                    copied["cover_url"] = local_cover_url_by_book_id[local_book_id]

            books_with_prepare.append(copied)

        if resource_map:
            self._cache_set(
                f"books_resource_map:{source.id}", resource_map, ttl_seconds=300
            )
        self._cache_set(cache_key, books_with_prepare, ttl_seconds=300)

        query = str(q or "").strip().lower()
        if not query:
            return books_with_prepare

        filtered: List[Dict[str, Any]] = []
        for item in books_with_prepare:
            title = str(item.get("title") or "")
            book_id = str(item.get("book_id") or "")
            collection_id = str(item.get("collection_id") or "")
            haystack = f"{title} {book_id} {collection_id}".lower()
            if query in haystack:
                filtered.append(item)
        return filtered

    async def get_book_prepare_status(
        self,
        db: AsyncSession,
        source: SourceSubscription,
        *,
        book_id: str,
    ) -> Dict[str, Any]:
        state = await self.get_subscription_sync_state(db, source.id)
        _, resource_map = self._extract_books_snapshot(state)
        resource_entry = (
            self._lookup_resource_entry(resource_map, book_id)
            if isinstance(resource_map, dict)
            else None
        )
        if not isinstance(resource_entry, dict):
            resource_entry = self._build_github_fallback_resource(
                source=source,
                book_id=book_id,
            )
        resource_payload = (
            resource_entry.get("resource") if isinstance(resource_entry, dict) else None
        )
        if not isinstance(resource_payload, dict):
            raise ValueError("RESOURCE_UNSUPPORTED")

        prepare_state = self._extract_books_prepare_state(state)
        entry = self._build_prepare_status_snapshot(
            entry=prepare_state.get(book_id),
            resource=resource_payload,
        )

        changed = False
        metadata: Dict[str, Any] = {}
        if isinstance(entry.get("metadata"), dict):
            metadata = entry["metadata"]
        local_path = str(metadata.get("local_path") or "").strip()
        if entry.get("status") == PREPARE_STATUS_READY and local_path:
            if not Path(local_path).exists():
                entry["status"] = PREPARE_STATUS_STALE
                entry["last_error_code"] = "CACHE_MISSING"
                entry["last_error_message"] = "Prepared local EPUB cache is missing"
                entry["updated_at"] = _utc_now().isoformat()
                changed = True

        if changed and state is not None and isinstance(state.stats_json, dict):
            stats_json = dict(state.stats_json)
            current = stats_json.get("books_prepare_state")
            current_map = dict(current) if isinstance(current, dict) else {}
            current_map[book_id] = entry
            stats_json["books_prepare_state"] = current_map
            state.stats_json = stats_json
            await db.commit()

        return entry

    async def prepare_book_bundle(
        self,
        db: AsyncSession,
        source: SourceSubscription,
        *,
        book_id: str,
    ) -> Dict[str, Any]:
        state = await self.get_subscription_sync_state(db, source.id)
        _, resource_map = self._extract_books_snapshot(state)
        resource_entry = (
            self._lookup_resource_entry(resource_map, book_id)
            if isinstance(resource_map, dict)
            else None
        )
        if not isinstance(resource_entry, dict):
            resource_entry = self._build_github_fallback_resource(
                source=source,
                book_id=book_id,
            )
        if not isinstance(resource_entry, dict):
            raise ValueError("RESOURCE_UNSUPPORTED")

        item_id = str(resource_entry.get("item_id") or book_id)
        resource_payload = resource_entry.get("resource")
        if not isinstance(resource_payload, dict):
            raise ValueError("RESOURCE_UNSUPPORTED")

        now_iso = _utc_now().isoformat()
        fingerprint = self._resource_fingerprint(resource_payload)

        if state is not None and isinstance(state.stats_json, dict):
            stats_json = dict(state.stats_json)
            current = stats_json.get("books_prepare_state")
            prepare_map = dict(current) if isinstance(current, dict) else {}
            preparing = self._build_prepare_status_snapshot(
                entry=prepare_map.get(book_id),
                resource=resource_payload,
            )
            preparing["status"] = PREPARE_STATUS_PREPARING
            preparing["resource_fingerprint"] = fingerprint
            preparing["last_error_code"] = None
            preparing["last_error_message"] = None
            preparing["updated_at"] = now_iso
            prepare_map[book_id] = preparing
            stats_json["books_prepare_state"] = prepare_map
            state.stats_json = stats_json
            await db.commit()

        try:
            bundle = await self.resolve_item(
                db,
                source,
                item_id=item_id,
                resource=resource_payload,
            )
            metadata = bundle.get("metadata") if isinstance(bundle, dict) else {}
            meta_payload = metadata if isinstance(metadata, dict) else {}
            local_path = str(meta_payload.get("local_path") or "").strip()
            if local_path and not Path(local_path).exists():
                raise ValueError("RESOURCE_PREPARE_FAILED")

            ready_payload = {
                "status": PREPARE_STATUS_READY,
                "resource_fingerprint": fingerprint,
                "updated_at": _utc_now().isoformat(),
                "last_error_code": None,
                "last_error_message": None,
                "metadata": {
                    "local_path": local_path or None,
                    "local_book_id": str(meta_payload.get("local_book_id") or "")
                    or None,
                    "resource_fingerprint": str(
                        meta_payload.get("resource_fingerprint") or ""
                    )
                    or None,
                },
            }

            refresh_state = await self.get_subscription_sync_state(db, source.id)
            if refresh_state is not None and isinstance(refresh_state.stats_json, dict):
                stats_json = dict(refresh_state.stats_json)
                current = stats_json.get("books_prepare_state")
                prepare_map = dict(current) if isinstance(current, dict) else {}
                prepare_map[book_id] = ready_payload
                stats_json["books_prepare_state"] = prepare_map
                refresh_state.stats_json = stats_json
                await db.commit()

            self._cache_delete_prefix(f"books:{source.id}")
            return ready_payload
        except Exception as exc:
            fail_code = (
                str(exc) if isinstance(exc, ValueError) else "RESOURCE_PREPARE_FAILED"
            )
            fail_message = str(exc)
            refresh_state = await self.get_subscription_sync_state(db, source.id)
            if refresh_state is not None and isinstance(refresh_state.stats_json, dict):
                stats_json = dict(refresh_state.stats_json)
                current = stats_json.get("books_prepare_state")
                prepare_map = dict(current) if isinstance(current, dict) else {}
                failed = self._build_prepare_status_snapshot(
                    entry=prepare_map.get(book_id),
                    resource=resource_payload,
                )
                failed["status"] = PREPARE_STATUS_FAILED
                failed["last_error_code"] = fail_code
                failed["last_error_message"] = fail_message
                failed["updated_at"] = _utc_now().isoformat()
                prepare_map[book_id] = failed
                stats_json["books_prepare_state"] = prepare_map
                refresh_state.stats_json = stats_json
                await db.commit()
            self._cache_delete_prefix(f"books:{source.id}")
            if isinstance(exc, ValueError):
                raise
            raise ValueError("RESOURCE_PREPARE_FAILED") from exc

    async def list_book_units(
        self, db: AsyncSession, source: SourceSubscription, book_id: str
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
        source: SourceSubscription,
        *,
        book_id: str,
        unit_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        _ = unit_id
        status = await self.get_book_prepare_status(
            db,
            source,
            book_id=book_id,
        )
        if status.get("status") != PREPARE_STATUS_READY:
            raise ValueError("RESOURCE_NOT_PREPARED")

        metadata: Dict[str, Any] = {}
        if isinstance(status.get("metadata"), dict):
            metadata = status["metadata"]
        local_path = str(metadata.get("local_path") or "").strip()
        if local_path and not Path(local_path).exists():
            raise ValueError("RESOURCE_NOT_PREPARED")

        resource_map = self._cache_get(f"books_resource_map:{source.id}")
        if not isinstance(resource_map, dict):
            state = await self.get_subscription_sync_state(db, source.id)
            _, snapshot_resource_map = self._extract_books_snapshot(state)
            if snapshot_resource_map:
                resource_map = snapshot_resource_map
                self._cache_set(
                    f"books_resource_map:{source.id}",
                    snapshot_resource_map,
                    ttl_seconds=300,
                )
        if isinstance(resource_map, dict):
            cached = self._lookup_resource_entry(resource_map, book_id)
            if isinstance(cached, dict):
                resource = cached.get("resource")
                if isinstance(resource, dict):
                    return await self.resolve_item(
                        db,
                        source,
                        item_id=str(cached.get("item_id") or book_id),
                        resource=resource,
                    )
        fallback = self._build_github_fallback_resource(source=source, book_id=book_id)
        if isinstance(fallback, dict):
            resource = fallback.get("resource")
            if isinstance(resource, dict):
                return await self.resolve_item(
                    db,
                    source,
                    item_id=str(fallback.get("item_id") or book_id),
                    resource=resource,
                )
        raise ValueError("RESOURCE_UNSUPPORTED")

    async def resolve_item(
        self,
        db: AsyncSession,
        source: SourceSubscription,
        item_id: str,
        resource: Optional[Dict[str, Any]],
    ) -> Dict[str, Any]:
        connector, _ = await self._get_connector_for_subscription(db, source)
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

    async def fetch_asset(self, source: SourceSubscription, asset_id: str):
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


source_subscription_service = SourceSubscriptionService()
