from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import AsyncIterator
from urllib.parse import urljoin, urlsplit

import httpx

from app.config import settings
from app.services.content.podcast.podcast_outbound import (
    open_pinned_podcast_stream,
)
from app.services.content.podcast.url_policy import UnsafePodcastUrlError

logger = logging.getLogger(__name__)

_FEED_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36"
)
_FEED_ACCEPT = (
    "application/rss+xml, application/xml, application/atom+xml, "
    "text/xml;q=0.9, */*;q=0.8"
)
_REDIRECT_CODES = frozenset({301, 302, 303, 307, 308})
_MAX_REDIRECTS = 5


@dataclass(frozen=True)
class FetchedFeedDocument:
    body: bytes
    final_url: str = ""

    @property
    def response_bytes(self) -> int:
        return len(self.body)


class FeedFetchError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def _origin_hostname(url: str) -> str:
    try:
        return urlsplit(url).hostname or "unknown"
    except ValueError:
        return "unknown"


def _exception_label(exc: BaseException) -> str:
    message = str(exc).strip()
    name = type(exc).__name__
    return f"{name}: {message}" if message else name


class BoundedPodcastFeedFetcher:
    """Fetch one RSS document with DNS/redirect validation and a byte limit."""

    def __init__(self, *, timeout_seconds: float = 45.0, retry_count: int = 1) -> None:
        self._timeout_seconds = max(float(timeout_seconds), 1.0)
        self._retry_count = max(int(retry_count), 0)

    @asynccontextmanager
    async def client(self) -> AsyncIterator[httpx.AsyncClient]:
        proxy = settings.PROXY_URL or None
        async with httpx.AsyncClient(
            timeout=self._timeout_seconds,
            follow_redirects=False,
            proxy=proxy,
            verify=settings.OUTBOUND_SSL_VERIFY,
            trust_env=False,
            http2=False,
        ) as client:
            yield client

    async def fetch(
        self,
        client: httpx.AsyncClient,
        rss_url: str,
        *,
        max_body_bytes: int,
    ) -> FetchedFeedDocument:
        maximum = max(int(max_body_bytes), 1)
        headers = {
            "User-Agent": _FEED_USER_AGENT,
            "Accept": _FEED_ACCEPT,
        }
        origin = _origin_hostname(rss_url)

        for attempt in range(self._retry_count + 1):
            try:
                return await self._fetch_once(
                    client,
                    rss_url,
                    headers=headers,
                    max_body_bytes=maximum,
                )
            except FeedFetchError:
                raise
            except UnsafePodcastUrlError as exc:
                raise FeedFetchError(
                    "rss_unsafe_url",
                    "RSS URL or redirect target is not public",
                ) from exc
            except httpx.HTTPStatusError as exc:
                raise FeedFetchError(
                    "rss_http_error",
                    f"RSS origin returned HTTP {exc.response.status_code}",
                ) from exc
            except httpx.TransportError as exc:
                if attempt >= self._retry_count:
                    raise FeedFetchError(
                        "rss_transport_error",
                        f"RSS transport failed: {_exception_label(exc)}",
                    ) from exc
                logger.warning(
                    "Podcast RSS fetch retry: origin=%s attempt=%s error=%s",
                    origin,
                    attempt + 1,
                    _exception_label(exc),
                )

        raise AssertionError("unreachable")

    async def _fetch_once(
        self,
        client: httpx.AsyncClient,
        rss_url: str,
        *,
        headers: dict[str, str],
        max_body_bytes: int,
    ) -> FetchedFeedDocument:
        current_url = rss_url
        proxy_url = settings.PROXY_URL or None
        for redirect_count in range(_MAX_REDIRECTS + 1):
            async with open_pinned_podcast_stream(
                client,
                "GET",
                current_url,
                headers=headers,
                allow_private_feed=settings.PODCAST_ALLOW_PRIVATE_FEED_URLS,
                proxy_url=proxy_url,
            ) as pinned:
                response = pinned.response
                if response.status_code in _REDIRECT_CODES:
                    location = response.headers.get("location")
                    if not location:
                        raise FeedFetchError(
                            "rss_invalid_redirect",
                            "RSS redirect omitted Location",
                        )
                    if redirect_count >= _MAX_REDIRECTS:
                        raise FeedFetchError(
                            "rss_too_many_redirects",
                            "RSS origin redirected too often",
                        )
                    current_url = urljoin(pinned.logical_url, location)
                    continue

                response.raise_for_status()
                content_type = response.headers.get("content-type", "").lower()
                if content_type.startswith(("audio/", "image/", "video/")):
                    raise FeedFetchError(
                        "rss_invalid_content_type",
                        "RSS origin returned a non-feed content type",
                    )
                raw_length = response.headers.get("content-length")
                if raw_length:
                    try:
                        declared_length = int(raw_length)
                    except ValueError:
                        declared_length = None
                    if declared_length is not None and declared_length > max_body_bytes:
                        raise FeedFetchError(
                            "rss_body_too_large",
                            "RSS response Content-Length exceeds the internal limit",
                        )

                chunks: list[bytes] = []
                downloaded = 0
                async for chunk in response.aiter_bytes(chunk_size=64 * 1024):
                    if not chunk:
                        continue
                    downloaded += len(chunk)
                    if downloaded > max_body_bytes:
                        raise FeedFetchError(
                            "rss_body_too_large",
                            "RSS response exceeded the internal byte limit",
                        )
                    chunks.append(chunk)

                return FetchedFeedDocument(
                    body=b"".join(chunks),
                    final_url=pinned.logical_url,
                )

        raise FeedFetchError(
            "rss_too_many_redirects",
            "RSS origin redirected too often",
        )
