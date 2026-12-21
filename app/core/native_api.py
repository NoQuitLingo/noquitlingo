"""Keep the opted-in native authority separate from the website surface."""

from urllib.parse import urlsplit

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send


NATIVE_API_SCOPE = "lumora.native_api"
_WEB_ONLY_API = ("/api/auth/extension", "/api/desktop-local")
_HEALTH_PATHS = frozenset({"/health", "/readyz"})
_LOCAL_AUTHORITIES = frozenset({b"localhost:8000", b"127.0.0.1:8000", b"[::1]:8000"})


def _authorities(origin: str, *, secure: bool) -> frozenset[bytes]:
    if not origin:
        return frozenset()
    try:
        parts = urlsplit(origin)
        default_port = {"https": 443, "http": 80}[parts.scheme]
        port = parts.port
        if (
            (secure and parts.scheme != "https")
            or not parts.hostname
            or parts.username is not None
            or parts.path not in ("", "/")
            or parts.query
            or parts.fragment
            or any(c.isspace() or c in "\\,?#" for c in origin)
        ):
            raise ValueError
        authority = parts.netloc.lower().encode("ascii")
    except (ValueError, KeyError, UnicodeError):
        raise ValueError(
            "Native API requires valid configured HTTP(S) origins"
        ) from None
    if port is not None and port != default_port:
        return frozenset({authority})
    host = authority.removesuffix(f":{default_port}".encode()) if port else authority
    return frozenset({host, host + f":{default_port}".encode()})


class NativeApiMiddleware:
    """Use the authority admitted and forwarded by the trusted TLS gateway.

    The configured origins, not Forwarded, X-Forwarded-Host, or any public
    request parameter, determine the surface. The public API router and all
    its existing authentication, CORS and admission checks remain in place.
    """

    def __init__(self, app: ASGIApp, *, native_origin: str, web_origin: str = ""):
        self.app = app
        self.native = _authorities(native_origin, secure=True)
        self.web = _authorities(web_origin, secure=False)
        if self.native & self.web:
            raise ValueError("Native API and website must use different authorities")

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        protocol = scope["type"]
        if protocol not in ("http", "websocket") or not self.native:
            await self.app(scope, receive, send)
            return

        hosts = [value.lower() for name, value in scope["headers"] if name == b"host"]
        host = hosts[0] if len(hosts) == 1 else None
        path = scope["path"]
        if host in self.native:
            readiness = protocol == "http" and path in _HEALTH_PATHS
            # Keep the same authenticated API (ranges, uploads, SSE and
            # WebSockets), plus resources referenced by dictionary entries.
            public_api = path.startswith("/api/") and not any(
                path == prefix or path.startswith(prefix + "/")
                for prefix in _WEB_ONLY_API
            )
            dictionary_asset = protocol == "http" and path.startswith("/dict-assets/")
            if readiness or public_api or dictionary_asset:

                async def send_private(message: Message) -> None:
                    if message["type"] == "http.response.start":
                        headers = [
                            (k, v)
                            for k, v in message["headers"]
                            if k != b"cache-control"
                        ]
                        message = {
                            **message,
                            "headers": [
                                *headers,
                                (b"cache-control", b"private, no-store"),
                            ],
                        }
                    await send(message)

                await self.app(
                    {**scope, NATIVE_API_SCOPE: True},
                    receive,
                    send_private if path.startswith("/api/auth/") else send,
                )
                return
            status, detail = 404, "Not found"
        elif (
            host in self.web
            or (
                protocol == "http"
                and path == "/readyz"
                and host in _LOCAL_AUTHORITIES | {b"gateway", b"127.0.0.1"}
            )
            or (
                protocol == "http"
                and host in _LOCAL_AUTHORITIES
                and path.startswith("/_deployment/")
                and (scope.get("client") or (None, 0))[0] in {"127.0.0.1", "::1"}
            )
        ):
            await self.app(scope, receive, send)
            return
        else:
            status, detail = 421, "Unrecognized authority"

        if protocol == "websocket":
            await send({"type": "websocket.close", "code": 1008})
        else:
            await JSONResponse(
                {"detail": detail},
                status_code=status,
                headers={"Cache-Control": "no-store"},
            )(scope, receive, send)
