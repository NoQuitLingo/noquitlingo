from __future__ import annotations

import asyncio
from abc import ABC, abstractmethod
import os
import time
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import quote, urlparse
import xml.etree.ElementTree as ET

import httpx

from app.config import settings
from app.models.content.content_schemas import SourceType
from app.services.content.content_service import content_service
from app.services.content_providers.epub_provider import EpubProvider
from app.services.source_subscriptions.resolver import resolve_epub_resource


class BaseConnector(ABC):
    @property
    @abstractmethod
    def name(self) -> str:
        raise NotImplementedError

    @abstractmethod
    async def list_collections(self, config: Dict[str, Any]) -> List[Dict[str, Any]]:
        raise NotImplementedError

    @abstractmethod
    async def list_items(
        self, config: Dict[str, Any], collection_id: Optional[str]
    ) -> List[Dict[str, Any]]:
        raise NotImplementedError

    async def resolve_resource(
        self, config: Dict[str, Any], item_id: str, resource: Dict[str, Any]
    ) -> Dict[str, Any]:
        media_type = str(resource.get("media_type") or "")
        if media_type == "epub":
            return await resolve_epub_resource(resource, item_id)
        raise ValueError("RESOURCE_UNSUPPORTED")

    async def healthcheck(self, config: Dict[str, Any]) -> Dict[str, Any]:
        return {"ok": True}


class LocalEpubConnector(BaseConnector):
    @property
    def name(self) -> str:
        return "local_epub"

    async def list_collections(self, config: Dict[str, Any]) -> List[Dict[str, Any]]:
        provider = EpubProvider()
        collections: List[Dict[str, Any]] = []
        for book in provider.list_books():
            item_id = book.get("id") or book.get("filename")
            if not item_id:
                continue
            collections.append(
                {
                    "collection_id": str(item_id),
                    "title": str(book.get("title") or item_id),
                    "metadata": {
                        "thumbnail_url": book.get("thumbnail_url"),
                        "filename": book.get("filename"),
                    },
                }
            )
        return collections

    async def list_items(
        self, config: Dict[str, Any], collection_id: Optional[str]
    ) -> List[Dict[str, Any]]:
        if not collection_id:
            return []
        provider = EpubProvider()
        articles = provider.get_articles(collection_id)
        if not articles:
            return []

        items: List[Dict[str, Any]] = []
        for index, article in enumerate(articles):
            if article.get("is_toc"):
                continue
            source_id = f"epub:{collection_id}:{index}"
            items.append(
                {
                    "item_id": source_id,
                    "title": str(article.get("title") or f"Chapter {index + 1}"),
                    "kind": "resource",
                    "resource": {
                        "media_type": "epub_local_chapter",
                        "url": source_id,
                        "mime": "application/vnd.nce.epub.chapter",
                    },
                    "hints": {"preferred_mode": "prefer_bundle"},
                }
            )
        return items

    async def resolve_resource(
        self, config: Dict[str, Any], item_id: str, resource: Dict[str, Any]
    ) -> Dict[str, Any]:
        if str(resource.get("media_type")) != "epub_local_chapter":
            return await super().resolve_resource(
                config=config, item_id=item_id, resource=resource
            )

        source_id = str(resource.get("url") or item_id)
        parts = source_id.split(":")
        if len(parts) != 3:
            raise ValueError("RESOURCE_UNSUPPORTED")
        _, filename, chapter_index_raw = parts
        chapter_index = int(chapter_index_raw)
        bundle = await content_service.get_content(
            SourceType.EPUB, filename=filename, chapter_index=chapter_index
        )
        return {
            "id": bundle.id,
            "source_type": "epub",
            "title": bundle.title,
            "blocks": [
                {
                    "type": block.type.value,
                    "text": block.text,
                    "sentences": block.sentences,
                    "image_path": block.image_path,
                    "alt": block.alt,
                    "caption": block.caption,
                    "level": block.level,
                }
                for block in bundle.blocks
            ],
            "sentences": [
                {
                    "text": sentence.text,
                    "translation": sentence.translation,
                    "audio_url": sentence.audio_url,
                    "start_time": sentence.start_time,
                    "end_time": sentence.end_time,
                }
                for sentence in bundle.sentences
            ],
            "metadata": bundle.metadata,
            "assets": [],
            "audio_url": bundle.audio_url,
            "full_text": bundle.full_text,
        }


def _parse_github_tree_url(url: str) -> Tuple[str, str, str, str]:
    parsed = urlparse(url)
    if parsed.netloc.lower() != "github.com":
        raise ValueError("SOURCE_CONFIG_INVALID")
    chunks = [chunk for chunk in parsed.path.split("/") if chunk]
    # /{owner}/{repo}/tree/{ref}/{path...}
    if len(chunks) < 4 or chunks[2] != "tree":
        raise ValueError("SOURCE_CONFIG_INVALID")
    owner = chunks[0]
    repo = chunks[1]
    ref = chunks[3]
    path = "/".join(chunks[4:])
    return owner, repo, ref, path


def _normalize_github_index_url(url: str) -> str:
    raw = url.strip()
    if not raw:
        return raw
    parsed = urlparse(raw)
    if parsed.netloc.lower() != "github.com":
        return raw

    chunks = [chunk for chunk in parsed.path.split("/") if chunk]
    # /{owner}/{repo}/blob/{ref}/{path...}
    if len(chunks) >= 5 and chunks[2] == "blob":
        owner = chunks[0]
        repo = chunks[1]
        ref = chunks[3]
        rel_path = "/".join(chunks[4:])
        return f"https://raw.githubusercontent.com/{owner}/{repo}/refs/heads/{ref}/{rel_path}"
    return raw


class GithubEpubConnector(BaseConnector):
    def __init__(self) -> None:
        self._rate_limited_until_epoch: float = 0.0
        self._index_cache: Dict[str, Dict[str, Any]] = {}
        self._index_revalidate_interval_seconds: float = 60.0

    @property
    def name(self) -> str:
        return "github_epub"

    def _rate_limit_error(self, wait_seconds: float) -> ValueError:
        wait = max(1, int(wait_seconds))
        return ValueError(f"UPSTREAM_RATE_LIMITED:{wait}")

    def _check_cooldown(self) -> None:
        now = time.time()
        if now < self._rate_limited_until_epoch:
            raise self._rate_limit_error(self._rate_limited_until_epoch - now)

    def _compute_wait_seconds(self, response: httpx.Response, attempt: int) -> float:
        retry_after = response.headers.get("retry-after")
        if retry_after:
            try:
                return max(float(retry_after), 1.0)
            except ValueError:
                pass

        remaining = (response.headers.get("x-ratelimit-remaining") or "").strip()
        reset_epoch_raw = (response.headers.get("x-ratelimit-reset") or "").strip()
        if remaining == "0" and reset_epoch_raw:
            try:
                reset_epoch = float(reset_epoch_raw)
                return max(reset_epoch - time.time(), 1.0)
            except ValueError:
                pass

        response_text = response.text.lower()
        is_secondary = "secondary rate limit" in response_text
        # Fallback: wait at least one minute; secondary rate limit uses exponential backoff.
        if is_secondary:
            return float(min(60 * (2**attempt), 15 * 60))
        return 60.0

    async def _list_contents(
        self, owner: str, repo: str, ref: str, path: str
    ) -> List[Dict[str, Any]]:
        self._check_cooldown()
        url = f"https://api.github.com/repos/{owner}/{repo}/contents/{quote(path)}"
        params = {"ref": ref} if ref else None
        headers = {
            "Accept": "application/vnd.github+json",
            "User-Agent": "nce-english-practices",
        }
        token = settings.GITHUB_TOKEN.strip()
        if token:
            headers["Authorization"] = (
                token if token.lower().startswith("bearer ") else f"Bearer {token}"
            )
        async with httpx.AsyncClient(
            verify=settings.OUTBOUND_SSL_VERIFY, timeout=20.0
        ) as client:
            max_retries = 3
            for attempt in range(max_retries + 1):
                response = await client.get(url, params=params, headers=headers)
                if response.status_code == 404:
                    return []

                is_rate_limited = response.status_code in {403, 429} and (
                    "rate limit" in response.text.lower()
                    or response.headers.get("retry-after") is not None
                    or response.headers.get("x-ratelimit-remaining") == "0"
                )
                if is_rate_limited:
                    wait_seconds = self._compute_wait_seconds(response, attempt)
                    self._rate_limited_until_epoch = max(
                        self._rate_limited_until_epoch, time.time() + wait_seconds
                    )

                    # If wait is long, fail fast and let callers retry later.
                    if wait_seconds > 30 or attempt >= max_retries:
                        raise self._rate_limit_error(wait_seconds)

                    await asyncio.sleep(wait_seconds)
                    continue

                response.raise_for_status()
                payload = response.json()
                if isinstance(payload, list):
                    return payload
                return [payload]

        return []

    async def _fetch_source_index(self, index_url: str) -> Optional[Dict[str, Any]]:
        url = _normalize_github_index_url(index_url)
        if not url:
            return None

        self._check_cooldown()
        parsed = urlparse(url)
        if parsed.scheme not in {"http", "https"}:
            raise ValueError("SOURCE_CONFIG_INVALID")

        cache = self._index_cache.get(url) or {}
        cached_payload = cache.get("payload")
        fetched_at = cache.get("fetched_at")
        if (
            isinstance(cached_payload, dict)
            and isinstance(fetched_at, (int, float))
            and (time.time() - float(fetched_at))
            < self._index_revalidate_interval_seconds
        ):
            return cached_payload

        headers = {
            "Accept": "application/json",
            "User-Agent": "nce-english-practices",
        }
        etag = str(cache.get("etag") or "").strip()
        last_modified = str(cache.get("last_modified") or "").strip()
        if etag:
            headers["If-None-Match"] = etag
        if last_modified:
            headers["If-Modified-Since"] = last_modified

        token = settings.GITHUB_TOKEN.strip()
        if (
            parsed.netloc.lower()
            in {
                "raw.githubusercontent.com",
                "api.github.com",
                "github.com",
            }
            and token
        ):
            headers["Authorization"] = (
                token if token.lower().startswith("bearer ") else f"Bearer {token}"
            )

        async with httpx.AsyncClient(
            verify=settings.OUTBOUND_SSL_VERIFY, timeout=20.0
        ) as client:
            max_retries = 3
            for attempt in range(max_retries + 1):
                response = await client.get(url, headers=headers)
                if response.status_code == 304:
                    if isinstance(cached_payload, dict):
                        self._index_cache[url] = {
                            **cache,
                            "fetched_at": time.time(),
                        }
                        return cached_payload
                    return None
                if response.status_code == 404:
                    return None

                is_rate_limited = response.status_code in {403, 429} and (
                    "rate limit" in response.text.lower()
                    or response.headers.get("retry-after") is not None
                    or response.headers.get("x-ratelimit-remaining") == "0"
                )
                if is_rate_limited:
                    wait_seconds = self._compute_wait_seconds(response, attempt)
                    self._rate_limited_until_epoch = max(
                        self._rate_limited_until_epoch, time.time() + wait_seconds
                    )
                    if wait_seconds > 30 or attempt >= max_retries:
                        raise self._rate_limit_error(wait_seconds)
                    await asyncio.sleep(wait_seconds)
                    continue

                response.raise_for_status()
                payload = response.json()
                if not isinstance(payload, dict):
                    raise ValueError("SOURCE_CONFIG_INVALID")
                self._index_cache[url] = {
                    "etag": response.headers.get("etag"),
                    "last_modified": response.headers.get("last-modified"),
                    "fetched_at": time.time(),
                    "payload": payload,
                }
                return payload

        return None

    def _normalize_index_items(self, payload: Dict[str, Any]) -> List[Dict[str, Any]]:
        books = payload.get("books")
        if not isinstance(books, list):
            raise ValueError("SOURCE_CONFIG_INVALID")

        items: List[Dict[str, Any]] = []
        for raw in books:
            if not isinstance(raw, dict):
                continue
            item_id = str(raw.get("book_id") or "").strip()
            title = str(raw.get("title") or "").strip()
            url = str(raw.get("url") or "").strip()
            if not item_id or not url:
                continue
            if not title:
                title = item_id
            collection_id = str(raw.get("collection_id") or "index").strip() or "index"

            resource: Dict[str, Any] = {
                "media_type": "epub",
                "url": url,
                "mime": str(raw.get("mime") or "application/epub+zip"),
            }
            if raw.get("size_bytes") is not None:
                resource["size"] = raw.get("size_bytes")
            if raw.get("checksum_sha256"):
                resource["checksum"] = f"sha256:{raw.get('checksum_sha256')}"

            metadata: Dict[str, Any] = {}
            for key in [
                "published_at",
                "cover_url",
                "description",
                "tags",
                "lang",
                "is_latest",
                "author",
            ]:
                if key in raw and raw.get(key) is not None:
                    metadata[key] = raw.get(key)

            items.append(
                {
                    "item_id": item_id,
                    "title": title,
                    "kind": "resource",
                    "collection_id": collection_id,
                    "resource": resource,
                    "metadata": metadata,
                    "hints": {"preferred_mode": "prefer_bundle"},
                }
            )
        return items

    async def _list_items_from_index(
        self, config: Dict[str, Any], collection_id: Optional[str]
    ) -> Optional[List[Dict[str, Any]]]:
        index_url = str(config.get("index_url") or "").strip()
        if not index_url:
            return None
        payload = await self._fetch_source_index(index_url)
        if payload is None:
            return None
        items = self._normalize_index_items(payload)
        if collection_id:
            return [
                item
                for item in items
                if str(item.get("collection_id") or "index") == collection_id
            ]
        return items

    async def list_collections(self, config: Dict[str, Any]) -> List[Dict[str, Any]]:
        indexed_items = await self._list_items_from_index(
            config=config, collection_id=None
        )
        if indexed_items is not None:
            groups: Dict[str, str] = {}
            for item in indexed_items:
                collection_id = str(item.get("collection_id") or "index")
                if collection_id not in groups:
                    groups[collection_id] = collection_id
            return [
                {
                    "collection_id": collection_id,
                    "title": title,
                    "metadata": {"type": "index"},
                }
                for collection_id, title in groups.items()
            ]

        tree_url = str(config.get("tree_url") or "")
        owner, repo, ref, path = _parse_github_tree_url(tree_url)
        entries = await self._list_contents(owner=owner, repo=repo, ref=ref, path=path)
        collections = [
            {
                "collection_id": str(item.get("path") or item.get("name")),
                "title": str(item.get("name") or item.get("path") or "Untitled"),
                "metadata": {"type": "directory"},
            }
            for item in entries
            if item.get("type") == "dir"
        ]
        if collections:
            return collections
        return [
            {
                "collection_id": path or ".",
                "title": path or f"{owner}/{repo}",
                "metadata": {"type": "virtual_root"},
            }
        ]

    async def list_items(
        self, config: Dict[str, Any], collection_id: Optional[str]
    ) -> List[Dict[str, Any]]:
        indexed_items = await self._list_items_from_index(
            config=config, collection_id=collection_id
        )
        if indexed_items is not None:
            return indexed_items

        tree_url = str(config.get("tree_url") or "")
        owner, repo, ref, base_path = _parse_github_tree_url(tree_url)
        target_path = collection_id or base_path
        entries = await self._list_contents(
            owner=owner, repo=repo, ref=ref, path=target_path
        )

        items: List[Dict[str, Any]] = []
        for item in entries:
            if item.get("type") != "file":
                continue
            name = str(item.get("name") or "")
            if not name.lower().endswith(".epub"):
                continue
            download_url = item.get("download_url") or item.get("html_url")
            if not download_url:
                continue
            item_id = str(item.get("path") or name)
            items.append(
                {
                    "item_id": item_id,
                    "title": name,
                    "kind": "resource",
                    "resource": {
                        "media_type": "epub",
                        "url": str(download_url),
                        "mime": "application/epub+zip",
                        "size": item.get("size"),
                    },
                    "hints": {"preferred_mode": "prefer_bundle"},
                }
            )
        return items

    async def healthcheck(self, config: Dict[str, Any]) -> Dict[str, Any]:
        indexed_items = await self._list_items_from_index(
            config=config, collection_id=None
        )
        if indexed_items is not None:
            return {"ok": True, "mode": "index", "book_count": len(indexed_items)}

        tree_url = str(config.get("tree_url") or "")
        owner, repo, ref, path = _parse_github_tree_url(tree_url)
        _ = await self._list_contents(owner=owner, repo=repo, ref=ref, path=path)
        return {"ok": True, "repo": f"{owner}/{repo}", "ref": ref, "path": path}


class WebdavConnector(BaseConnector):
    @property
    def name(self) -> str:
        return "webdav"

    def _join_url(self, base_url: str, path: str) -> str:
        return f"{base_url.rstrip('/')}/{path.lstrip('/')}"

    async def _propfind(
        self, base_url: str, path: str, username: str, password: str, depth: int
    ) -> List[Dict[str, Any]]:
        url = self._join_url(base_url, path)
        headers = {
            "Depth": str(depth),
            "Content-Type": "application/xml; charset=utf-8",
        }
        body = """<?xml version=\"1.0\" encoding=\"utf-8\" ?>
<d:propfind xmlns:d=\"DAV:\">
  <d:prop>
    <d:displayname />
    <d:resourcetype />
    <d:getcontentlength />
    <d:getcontenttype />
  </d:prop>
</d:propfind>
"""
        async with httpx.AsyncClient(
            verify=settings.OUTBOUND_SSL_VERIFY, timeout=30.0, auth=(username, password)
        ) as client:
            response = await client.request(
                "PROPFIND", url, headers=headers, content=body
            )
            response.raise_for_status()

        root = ET.fromstring(response.text)
        ns = {"d": "DAV:"}
        items: List[Dict[str, Any]] = []
        for node in root.findall("d:response", ns):
            href = (node.findtext("d:href", default="", namespaces=ns) or "").strip()
            propstat = node.find("d:propstat", ns)
            if propstat is None:
                continue
            prop = propstat.find("d:prop", ns)
            if prop is None:
                continue
            display_name = (
                prop.findtext("d:displayname", default="", namespaces=ns) or ""
            ).strip()
            resource_type_node = prop.find("d:resourcetype", ns)
            is_dir = (
                resource_type_node is not None
                and resource_type_node.find("d:collection", ns) is not None
            )
            content_length = prop.findtext(
                "d:getcontentlength", default=None, namespaces=ns
            )
            content_type = prop.findtext(
                "d:getcontenttype", default=None, namespaces=ns
            )
            items.append(
                {
                    "href": href,
                    "name": display_name,
                    "is_dir": is_dir,
                    "content_length": int(content_length)
                    if content_length and content_length.isdigit()
                    else None,
                    "content_type": content_type,
                }
            )
        return items

    def _guess_media_type(self, name: str) -> str:
        lower = name.lower()
        if lower.endswith(".epub"):
            return "epub"
        if lower.endswith((".mp3", ".m4a", ".aac", ".wav", ".flac", ".ogg")):
            return "audio"
        if lower.endswith((".mp4", ".mkv", ".webm")):
            return "video"
        if lower.endswith((".srt", ".vtt", ".lrc")):
            return "subtitle"
        return "file"

    async def list_collections(self, config: Dict[str, Any]) -> List[Dict[str, Any]]:
        base_url = str(config.get("base_url") or "").strip()
        username = str(config.get("username") or "").strip()
        password = str(config.get("password") or "").strip()
        root_path = str(config.get("root_path") or "/").strip()
        entries = await self._propfind(base_url, root_path, username, password, depth=1)
        collections = []
        for entry in entries:
            href = str(entry.get("href") or "")
            if not entry.get("is_dir"):
                continue
            collections.append(
                {
                    "collection_id": href,
                    "title": entry.get("name") or href,
                    "metadata": {"type": "directory"},
                }
            )
        return collections

    async def list_items(
        self, config: Dict[str, Any], collection_id: Optional[str]
    ) -> List[Dict[str, Any]]:
        base_url = str(config.get("base_url") or "").strip()
        username = str(config.get("username") or "").strip()
        password = str(config.get("password") or "").strip()
        root_path = str(config.get("root_path") or "/").strip()
        target = collection_id or root_path
        entries = await self._propfind(base_url, target, username, password, depth=1)
        items = []
        for entry in entries:
            if entry.get("is_dir"):
                continue
            href = str(entry.get("href") or "")
            title = str(entry.get("name") or href)
            media_type = self._guess_media_type(title)
            items.append(
                {
                    "item_id": href,
                    "title": title,
                    "kind": "resource",
                    "resource": {
                        "media_type": media_type,
                        "url": self._join_url(base_url, href),
                        "mime": entry.get("content_type"),
                        "size": entry.get("content_length"),
                    },
                }
            )
        return items

    async def healthcheck(self, config: Dict[str, Any]) -> Dict[str, Any]:
        base_url = str(config.get("base_url") or "").strip()
        username = str(config.get("username") or "").strip()
        password = str(config.get("password") or "").strip()
        root_path = str(config.get("root_path") or "/").strip()
        _ = await self._propfind(base_url, root_path, username, password, depth=0)
        return {"ok": True}


class OpenlistConnector(BaseConnector):
    @property
    def name(self) -> str:
        return "openlist"

    def _headers(self, config: Dict[str, Any]) -> Dict[str, str]:
        token = str(config.get("token") or "").strip()
        if not token:
            return {"Content-Type": "application/json"}
        return {
            "Content-Type": "application/json",
            "Authorization": token
            if token.lower().startswith("bearer ")
            else f"Bearer {token}",
        }

    def _guess_media_type(self, name: str) -> str:
        return WebdavConnector()._guess_media_type(name)

    async def _list_path(
        self, config: Dict[str, Any], path: str
    ) -> List[Dict[str, Any]]:
        base_url = str(config.get("base_url") or "").rstrip("/")
        payload = {
            "path": path,
            "password": "",
            "page": 1,
            "per_page": 1000,
            "refresh": False,
        }
        async with httpx.AsyncClient(
            verify=settings.OUTBOUND_SSL_VERIFY, timeout=30.0
        ) as client:
            response = await client.post(
                f"{base_url}/api/fs/list",
                json=payload,
                headers=self._headers(config),
            )
            response.raise_for_status()
            data = response.json()
        content = ((data or {}).get("data") or {}).get("content") or []
        if isinstance(content, list):
            return content
        return []

    async def list_collections(self, config: Dict[str, Any]) -> List[Dict[str, Any]]:
        root_path = str(config.get("root_path") or "/")
        content = await self._list_path(config, root_path)
        return [
            {
                "collection_id": str(item.get("path") or item.get("name") or ""),
                "title": str(item.get("name") or item.get("path") or "Untitled"),
                "metadata": {"type": "directory"},
            }
            for item in content
            if bool(item.get("is_dir"))
        ]

    async def list_items(
        self, config: Dict[str, Any], collection_id: Optional[str]
    ) -> List[Dict[str, Any]]:
        root_path = str(config.get("root_path") or "/")
        target_path = collection_id or root_path
        content = await self._list_path(config, target_path)
        base_url = str(config.get("base_url") or "").rstrip("/")
        items = []
        for item in content:
            if bool(item.get("is_dir")):
                continue
            name = str(item.get("name") or "")
            item_path = str(item.get("path") or name)
            sign = item.get("sign")
            raw_url = item.get("raw_url")
            if not raw_url:
                raw_url = f"{base_url}/d{item_path}"
                if sign:
                    sep = "&" if "?" in raw_url else "?"
                    raw_url = f"{raw_url}{sep}sign={quote(str(sign))}"
            items.append(
                {
                    "item_id": item_path,
                    "title": name or os.path.basename(item_path),
                    "kind": "resource",
                    "resource": {
                        "media_type": self._guess_media_type(name),
                        "url": raw_url,
                        "size": item.get("size"),
                    },
                }
            )
        return items

    async def healthcheck(self, config: Dict[str, Any]) -> Dict[str, Any]:
        root_path = str(config.get("root_path") or "/")
        _ = await self._list_path(config, root_path)
        return {"ok": True}


class ConnectorRuntime:
    def __init__(self) -> None:
        self._connectors: Dict[str, BaseConnector] = {
            "local_epub": LocalEpubConnector(),
            "github_epub": GithubEpubConnector(),
            "webdav": WebdavConnector(),
            "openlist": OpenlistConnector(),
        }

    def get(self, entry_name: str) -> BaseConnector:
        connector = self._connectors.get(entry_name)
        if connector is None:
            raise ValueError(
                f"SOURCE_DEFINITION_CAPABILITY_MISSING: unknown connector '{entry_name}'"
            )
        return connector


connector_runtime = ConnectorRuntime()
