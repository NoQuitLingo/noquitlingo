from __future__ import annotations

from collections.abc import Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass
from types import TracebackType
from typing import AsyncIterator

import httpx

from app.services.content.podcast.url_policy import (
    PodcastDnsNetwork,
    resolve_podcast_url,
)


@dataclass(frozen=True, slots=True)
class PinnedPodcastResponse:
    """An HTTP response paired with its validated logical URL."""

    response: httpx.Response
    logical_url: str
    connected_address: str


async def send_pinned_podcast_request(
    client: httpx.AsyncClient,
    method: str,
    url: str,
    *,
    headers: dict[str, str] | None = None,
    allow_private_feed: bool = False,
    proxy_url: str | None = None,
    trusted_dns_cidrs: Sequence[PodcastDnsNetwork] = (),
    request_extensions: dict[str, object] | None = None,
    max_targets: int | None = None,
) -> PinnedPodcastResponse:
    """Send one request to a DNS-pinned target and leave its body open.

    Callers that stream the response own both ``response.aclose()`` and the
    client lifetime. Redirects intentionally remain the caller's job so every
    hop can be resolved and checked independently.
    """

    resolved = await resolve_podcast_url(
        url,
        allow_private_feed=allow_private_feed,
        proxy_configured=bool(proxy_url),
        trusted_dns_cidrs=trusted_dns_cidrs,
    )
    request_headers = {
        key: value
        for key, value in (headers or {}).items()
        if key.lower() not in {"host", "connection"}
    }
    request_headers["Connection"] = "close"

    last_transport_error: httpx.TransportError | None = None
    for target in resolved.targets[:max_targets]:
        request_headers["Host"] = target.host_header
        request = client.build_request(
            method, target.connect_url, headers=request_headers
        )
        extensions = getattr(request, "extensions", None)
        if isinstance(extensions, dict):
            extensions["sni_hostname"] = target.server_hostname
            if request_extensions:
                extensions.update(request_extensions)
        elif isinstance(request, dict):
            request_extensions_map = request.setdefault("extensions", {})
            request_extensions_map["sni_hostname"] = target.server_hostname
            if request_extensions:
                request_extensions_map.update(request_extensions)
        try:
            response = await client.send(request, stream=True)
        except httpx.TransportError as exc:
            last_transport_error = exc
            continue
        return PinnedPodcastResponse(
            response=response,
            logical_url=resolved.validated.value,
            connected_address=target.address,
        )

    if last_transport_error is not None:
        raise last_transport_error
    raise httpx.ConnectError("No validated podcast destination was available")


@asynccontextmanager
async def open_pinned_podcast_stream(
    client: httpx.AsyncClient,
    method: str,
    url: str,
    *,
    headers: dict[str, str] | None = None,
    allow_private_feed: bool = False,
    proxy_url: str | None = None,
    trusted_dns_cidrs: Sequence[PodcastDnsNetwork] = (),
) -> AsyncIterator[PinnedPodcastResponse]:
    """Open a response whose TCP destination is one validated DNS answer.

    The logical hostname remains in Host and TLS SNI/certificate verification,
    while the request URL uses the approved IP address. `Connection: close`
    prevents a pooled connection keyed by a shared IP from crossing logical
    hostnames and prevents reuse after a later DNS change.
    """

    resolved = await resolve_podcast_url(
        url,
        allow_private_feed=allow_private_feed,
        proxy_configured=bool(proxy_url),
        trusted_dns_cidrs=trusted_dns_cidrs,
    )
    request_headers = {
        key: value
        for key, value in (headers or {}).items()
        if key.lower() not in {"host", "connection"}
    }
    request_headers["Host"] = resolved.targets[0].host_header
    request_headers["Connection"] = "close"

    last_transport_error: httpx.TransportError | None = None
    for target in resolved.targets:
        request_headers["Host"] = target.host_header
        manager = client.stream(
            method,
            target.connect_url,
            headers=request_headers,
            follow_redirects=False,
            extensions={"sni_hostname": target.server_hostname},
        )
        try:
            response = await manager.__aenter__()
        except httpx.TransportError as exc:
            last_transport_error = exc
            continue

        exc_type: type[BaseException] | None = None
        exc_value: BaseException | None = None
        traceback: TracebackType | None = None
        try:
            yield PinnedPodcastResponse(
                response=response,
                logical_url=resolved.validated.value,
                connected_address=target.address,
            )
        except BaseException as exc:
            exc_type = type(exc)
            exc_value = exc
            traceback = exc.__traceback__
            raise
        finally:
            await manager.__aexit__(exc_type, exc_value, traceback)
        return

    if last_transport_error is not None:
        raise last_transport_error
    raise httpx.ConnectError("No validated podcast destination was available")
