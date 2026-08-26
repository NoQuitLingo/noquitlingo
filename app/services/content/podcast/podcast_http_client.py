from __future__ import annotations

import ssl
from contextvars import ContextVar
from functools import cache
from typing import Any, Iterable

import httpcore
import httpx

from app.config import settings

_REQUEST_SNI_HOSTNAME: ContextVar[str | None] = ContextVar(
    "podcast_request_sni_hostname",
    default=None,
)


@cache
def _default_podcast_ssl_context() -> ssl.SSLContext:
    """Build the default CA context once, before request-time event-loop work."""

    return httpx.create_ssl_context(verify=True, trust_env=False)


def get_podcast_ssl_verify() -> ssl.SSLContext | str | bool:
    configured = settings.OUTBOUND_SSL_VERIFY
    if configured is True:
        return _default_podcast_ssl_context()
    return configured


# Loading the Windows CA bundle can take more than a second. Do it once while
# importing the application rather than once per artwork or media request.
if settings.OUTBOUND_SSL_VERIFY is True:
    _default_podcast_ssl_context()


class _SniPreservingStream(httpcore.AsyncNetworkStream):
    def __init__(self, stream: httpcore.AsyncNetworkStream) -> None:
        self._stream = stream

    async def read(self, max_bytes: int, timeout: float | None = None) -> bytes:
        return await self._stream.read(max_bytes, timeout)

    async def write(self, buffer: bytes, timeout: float | None = None) -> None:
        await self._stream.write(buffer, timeout)

    async def aclose(self) -> None:
        await self._stream.aclose()

    async def start_tls(
        self,
        ssl_context: ssl.SSLContext,
        server_hostname: str | None = None,
        timeout: float | None = None,
    ) -> httpcore.AsyncNetworkStream:
        logical_hostname = _REQUEST_SNI_HOSTNAME.get()
        return await self._stream.start_tls(
            ssl_context,
            logical_hostname or server_hostname,
            timeout,
        )

    def get_extra_info(self, info: str) -> Any:
        return self._stream.get_extra_info(info)


class _SniPreservingBackend(httpcore.AsyncNetworkBackend):
    def __init__(self, backend: httpcore.AsyncNetworkBackend) -> None:
        self._backend = backend

    async def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Iterable[httpcore.SOCKET_OPTION] | None = None,
    ) -> httpcore.AsyncNetworkStream:
        stream = await self._backend.connect_tcp(
            host,
            port,
            timeout=timeout,
            local_address=local_address,
            socket_options=socket_options,
        )
        return _SniPreservingStream(stream)

    async def connect_unix_socket(
        self,
        path: str,
        timeout: float | None = None,
        socket_options: Iterable[httpcore.SOCKET_OPTION] | None = None,
    ) -> httpcore.AsyncNetworkStream:
        stream = await self._backend.connect_unix_socket(
            path,
            timeout=timeout,
            socket_options=socket_options,
        )
        return _SniPreservingStream(stream)

    async def sleep(self, seconds: float) -> None:
        await self._backend.sleep(seconds)


class _PinnedHTTPProxyTransport(httpx.AsyncHTTPTransport):
    """Preserve logical TLS SNI while CONNECT still targets a pinned IP."""

    def __init__(
        self,
        *,
        proxy_url: str,
        verify: ssl.SSLContext | str | bool,
    ) -> None:
        super().__init__(
            verify=verify,
            trust_env=False,
            http2=False,
            proxy=proxy_url,
        )
        pool = self._pool
        backend = getattr(pool, "_network_backend", None)
        if not isinstance(pool, httpcore.AsyncHTTPProxy) or not isinstance(
            backend,
            httpcore.AsyncNetworkBackend,
        ):
            raise RuntimeError("Unsupported httpx/httpcore HTTP proxy transport")
        pool._network_backend = _SniPreservingBackend(backend)

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        hostname = request.extensions.get("sni_hostname")
        token = _REQUEST_SNI_HOSTNAME.set(
            hostname if isinstance(hostname, str) else None
        )
        try:
            return await super().handle_async_request(request)
        finally:
            _REQUEST_SNI_HOSTNAME.reset(token)


def create_podcast_http_client(
    *,
    timeout: httpx.Timeout | float,
    proxy_url: str | None,
    headers: dict[str, str] | None = None,
) -> httpx.AsyncClient:
    """Build a podcast client with the process-shared TLS configuration."""

    ssl_verify = get_podcast_ssl_verify()
    common: dict[str, Any] = {
        "timeout": timeout,
        "follow_redirects": False,
        "headers": headers,
        "trust_env": False,
        "http2": False,
    }
    if proxy_url and httpx.URL(proxy_url).scheme == "http":
        # httpcore currently ignores request.extensions["sni_hostname"] when
        # upgrading an HTTP CONNECT tunnel. Remove this adapter after
        # https://github.com/encode/httpcore/issues/934 is fixed and released.
        common["transport"] = _PinnedHTTPProxyTransport(
            proxy_url=proxy_url,
            verify=ssl_verify,
        )
    else:
        common["proxy"] = proxy_url
        common["verify"] = ssl_verify
    return httpx.AsyncClient(**common)
