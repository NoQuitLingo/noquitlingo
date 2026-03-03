import hashlib
import json
from dataclasses import dataclass
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse

import httpx

from app.config import settings
from app.services.plugins.builtin_index import BUILTIN_PLUGIN_INDEX


@dataclass
class ResolvedRelease:
    plugin_key: str
    version: str
    distribution: str
    release: Dict[str, Any]
    manifest: Dict[str, Any]
    is_official: bool


class PluginRegistryService:
    def __init__(self) -> None:
        self._cache: Optional[Dict[str, Any]] = None

    def _host_allowed(self, url: str) -> bool:
        parsed = urlparse(url)
        host = parsed.hostname or ""
        if not settings.PLUGIN_REGISTRY_ALLOW_HOSTS:
            return True
        allowed = {
            item.strip().lower() for item in settings.PLUGIN_REGISTRY_ALLOW_HOSTS
        }
        return host.lower() in allowed

    async def _fetch_index_url(self, url: str) -> Dict[str, Any]:
        if not self._host_allowed(url):
            raise ValueError(f"Registry URL host not allowlisted: {url}")

        async with httpx.AsyncClient(
            verify=settings.OUTBOUND_SSL_VERIFY, timeout=20.0
        ) as client:
            response = await client.get(url)
            response.raise_for_status()
            payload = response.json()
            if not isinstance(payload, dict):
                raise ValueError(f"Invalid plugin index payload from {url}")
            return payload

    async def load_discover_index(self, force_refresh: bool = False) -> Dict[str, Any]:
        if self._cache is not None and not force_refresh:
            return self._cache

        merged_plugins: Dict[str, Dict[str, Any]] = {}
        for plugin in BUILTIN_PLUGIN_INDEX.get("plugins", []):
            if isinstance(plugin, dict) and plugin.get("plugin_key"):
                merged_plugins[plugin["plugin_key"]] = plugin

        for url in settings.PLUGIN_REGISTRY_INDEX_URLS:
            if not url.strip():
                continue
            try:
                payload = await self._fetch_index_url(url.strip())
            except Exception:
                continue
            for plugin in payload.get("plugins", []):
                if isinstance(plugin, dict) and plugin.get("plugin_key"):
                    merged_plugins[plugin["plugin_key"]] = plugin

        self._cache = {"version": 1, "plugins": list(merged_plugins.values())}
        return self._cache

    async def resolve_release(
        self, plugin_key: str, version: Optional[str]
    ) -> ResolvedRelease:
        index_payload = await self.load_discover_index()
        plugin = next(
            (
                p
                for p in index_payload.get("plugins", [])
                if p.get("plugin_key") == plugin_key
            ),
            None,
        )
        if plugin is None:
            raise ValueError(f"Unknown plugin_key: {plugin_key}")

        releases: List[Dict[str, Any]] = list(plugin.get("releases", []))
        if not releases:
            raise ValueError(f"Plugin has no releases: {plugin_key}")

        selected = None
        if version:
            selected = next((r for r in releases if r.get("version") == version), None)
            if selected is None:
                raise ValueError(f"Release not found: {plugin_key}@{version}")
        else:
            selected = releases[-1]

        manifest = plugin.get("manifest")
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
                raise ValueError("PLUGIN_CHECKSUM_MISMATCH")

        if settings.PLUGIN_ENFORCE_SIGNATURE and not selected.get("signature"):
            raise ValueError("PLUGIN_SIGNATURE_INVALID")

        return ResolvedRelease(
            plugin_key=plugin_key,
            version=str(selected.get("version")),
            distribution=str(selected.get("distribution") or "manifest-only"),
            release=selected,
            manifest=manifest,
            is_official=bool(plugin.get("is_official", False)),
        )


plugin_registry_service = PluginRegistryService()
