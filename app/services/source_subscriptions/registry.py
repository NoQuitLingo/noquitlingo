import hashlib
import json
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional, cast
from urllib.parse import urlparse

import httpx

from app.config import settings
from app.services.source_subscriptions.builtin_index import BUILTIN_SOURCE_REGISTRY


@dataclass
class ResolvedSourceDefinitionRelease:
    source_definition_id: str
    version: str
    distribution: str
    release: Dict[str, Any]
    manifest: Dict[str, Any]
    is_official: bool


class SourceRegistryService:
    def __init__(self) -> None:
        self._cache: Dict[str, tuple[datetime, Dict[str, Any]]] = {}

    def _host_allowed(self, url: str) -> bool:
        parsed = urlparse(url)
        host = parsed.hostname or ""
        if not settings.SOURCE_REGISTRY_ALLOW_HOSTS:
            return True
        allowed = {
            item.strip().lower() for item in settings.SOURCE_REGISTRY_ALLOW_HOSTS
        }
        return host.lower() in allowed

    async def _fetch_registry_url(self, url: str) -> Dict[str, Any]:
        if not self._host_allowed(url):
            raise ValueError(f"Registry URL host not allowlisted: {url}")

        async with httpx.AsyncClient(
            verify=settings.OUTBOUND_SSL_VERIFY, timeout=20.0
        ) as client:
            response = await client.get(url)
            response.raise_for_status()
            payload = response.json()
            if not isinstance(payload, dict):
                raise ValueError(f"Invalid source registry payload from {url}")
            return payload

    def _normalize_definition(self, source: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        if not isinstance(source, dict):
            return None

        source_definition_id = str(
            source.get("source_definition_id") or source.get("source_id") or ""
        ).strip()
        if not source_definition_id:
            return None

        manifest_value = source.get("manifest")
        manifest: Dict[str, Any] = cast(
            Dict[str, Any], manifest_value if isinstance(manifest_value, dict) else {}
        )
        connector_type = str(
            source.get("connector_type")
            or (manifest.get("entry") or {}).get("name")
            or ""
        ).strip()
        if not connector_type:
            return None

        config_schema = source.get("config_schema")
        if not isinstance(config_schema, dict):
            config_schema = (
                manifest.get("config_schema") if isinstance(manifest, dict) else {}
            )
        if not isinstance(config_schema, dict):
            config_schema = {"type": "object", "properties": {}}

        if not manifest or not isinstance(manifest.get("entry"), dict):
            manifest = {
                "source_definition_id": source_definition_id,
                "name": str(source.get("name") or source_definition_id),
                "version": str(source.get("version") or "1.0.0"),
                "api_version": "v1",
                "capabilities": [
                    "list_collections",
                    "list_items",
                    "resolve_resource",
                    "healthcheck",
                ],
                "config_schema": config_schema,
                "permissions": source.get("permissions")
                if isinstance(source.get("permissions"), dict)
                else {"network": {"allow_hosts": []}, "storage": {}},
                "entry": {"type": "connector", "name": connector_type},
            }
        else:
            manifest = dict(manifest)
            manifest["source_definition_id"] = str(
                manifest.get("source_definition_id") or source_definition_id
            )
            manifest.setdefault("name", str(source.get("name") or source_definition_id))
            manifest.setdefault("api_version", "v1")
            manifest.setdefault("config_schema", config_schema)
            manifest.setdefault(
                "capabilities",
                ["list_collections", "list_items", "resolve_resource", "healthcheck"],
            )

        releases = source.get("releases")
        if not isinstance(releases, list) or not releases:
            releases = [
                {
                    "version": str(source.get("version") or "1.0.0"),
                    "distribution": "registry",
                }
            ]

        return {
            "source_definition_id": source_definition_id,
            "name": str(source.get("name") or source_definition_id),
            "description": str(source.get("description") or ""),
            "resource_domain": str(source.get("resource_domain") or "reading"),
            "connector_type": connector_type,
            "manifest": manifest,
            "releases": releases,
            "is_official": bool(source.get("is_official", False)),
            "repo": source.get("repo") or source.get("homepage"),
        }

    def _normalize_registry_payload(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        merged: Dict[str, Dict[str, Any]] = {}

        for item in payload.get("sources", []):
            normalized = self._normalize_definition(item)
            if normalized:
                merged[normalized["source_definition_id"]] = normalized

        return {"version": 1, "sources": list(merged.values())}

    async def load_source_registry(
        self,
        force_refresh: bool = False,
        additional_urls: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        extra_urls = [
            str(url).strip() for url in (additional_urls or []) if str(url).strip()
        ]
        configured_urls = [
            str(url).strip()
            for url in settings.SOURCE_REGISTRY_INDEX_URLS
            if str(url).strip()
        ]
        merged_urls = sorted(set(configured_urls + extra_urls))
        cache_key = "|".join(merged_urls) if merged_urls else "__builtin_only__"

        now = datetime.utcnow()
        ttl_seconds = max(int(settings.SOURCE_REGISTRY_CACHE_TTL_SECONDS), 1)
        cached = self._cache.get(cache_key)
        if cached is not None and not force_refresh:
            expires_at, cached_payload = cached
            if now < expires_at:
                return cached_payload

        merged_sources: Dict[str, Dict[str, Any]] = {}
        builtin_payload = self._normalize_registry_payload(BUILTIN_SOURCE_REGISTRY)
        for item in builtin_payload.get("sources", []):
            merged_sources[str(item["source_definition_id"])] = item

        for url in merged_urls:
            try:
                payload = await self._fetch_registry_url(url)
                normalized = self._normalize_registry_payload(payload)
            except Exception:
                continue
            for item in normalized.get("sources", []):
                merged_sources[str(item["source_definition_id"])] = item

        result = {"version": 1, "sources": list(merged_sources.values())}
        self._cache[cache_key] = (now + timedelta(seconds=ttl_seconds), result)
        return result

    async def resolve_source_release(
        self,
        source_definition_id: str,
        version: Optional[str],
        additional_urls: Optional[List[str]] = None,
    ) -> ResolvedSourceDefinitionRelease:
        payload = await self.load_source_registry(additional_urls=additional_urls)
        source = next(
            (
                item
                for item in payload.get("sources", [])
                if item.get("source_definition_id") == source_definition_id
            ),
            None,
        )
        if source is None:
            raise ValueError(f"Unknown source_definition_id: {source_definition_id}")

        releases: List[Dict[str, Any]] = list(source.get("releases", []))
        if not releases:
            raise ValueError(f"Source has no releases: {source_definition_id}")

        if version:
            selected = next((r for r in releases if r.get("version") == version), None)
            if selected is None:
                raise ValueError(f"Release not found: {source_definition_id}@{version}")
        else:
            selected = releases[-1]

        manifest = source.get("manifest")
        if not isinstance(manifest, dict):
            manifest_url = selected.get("manifest_url")
            if not manifest_url:
                raise ValueError("Release missing manifest_url")
            if not self._host_allowed(manifest_url):
                raise ValueError(f"Manifest URL host not allowlisted: {manifest_url}")
            async with httpx.AsyncClient(
                verify=settings.OUTBOUND_SSL_VERIFY, timeout=20.0
            ) as client:
                response = await client.get(manifest_url)
                response.raise_for_status()
                manifest = response.json()

        if not isinstance(manifest, dict):
            raise ValueError("Invalid manifest payload")

        checksum = selected.get("checksum_sha256")
        if checksum:
            digest = hashlib.sha256(
                json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode(
                    "utf-8"
                )
            ).hexdigest()
            if checksum.lower() != digest.lower():
                raise ValueError("SOURCE_DEFINITION_CHECKSUM_MISMATCH")

        if settings.SOURCE_REGISTRY_ENFORCE_SIGNATURE and not selected.get("signature"):
            raise ValueError("SOURCE_DEFINITION_SIGNATURE_INVALID")

        return ResolvedSourceDefinitionRelease(
            source_definition_id=source_definition_id,
            version=str(selected.get("version") or "1.0.0"),
            distribution=str(selected.get("distribution") or "manifest-only"),
            release=selected,
            manifest=manifest,
            is_official=bool(source.get("is_official", False)),
        )


source_registry_service = SourceRegistryService()
