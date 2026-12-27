"""Delivery APIRoutes preserve only the content owner's final retention grant."""

from types import SimpleNamespace
from urllib.parse import urlencode

import pytest
from fastapi import FastAPI, HTTPException, Response
from httpx import ASGITransport, AsyncClient
from starlette.responses import JSONResponse

from app.api.routers.content_interfaces import content_delivery as routes
from app.api.security.auth_deps import (
    AuthenticatedAssetPrincipal,
    AuthenticatedPrincipal,
)
from app.services.content.core.local_retention import (
    LOCAL_RETENTION_HEADERS,
    chapter_content_key,
    local_retention_headers,
    selection_content_key,
)
from app.services.content.core.managed_byte_response import ManagedStreamingResponse

pytestmark = pytest.mark.integration

PREFIX = "/api/content/delivery"
ACCEPT = "X-NoQuitLingo-Accept-Delivery"
REVISION = "sha256:" + "a" * 64
VALIDATOR = "b" * 64
ETAG = '"' + VALIDATOR + '"'
CHAPTER_REVISION = "c" * 64
BINDING = "d" * 64
SOURCE = "epub:retention-book:0"
REQUESTED_SOURCE = "epub:retention-alias:0"
CHAPTER_QUERY = {
    "source_id": SOURCE,
    "requested_source_id": REQUESTED_SOURCE,
    "revision": CHAPTER_REVISION,
    "binding": BINDING,
}
PAYLOAD = b"content"
BYTE_ROUTES = [
    ("cover", "book-cover", "cover-thumb"),
    ("image", "original-image", "pages/0"),
    ("pdf", "pdf-document", "document"),
    ("read-cover", "book-cover", "cover-large"),
    ("read-image", "original-image", "images/" + "e" * 64),
    ("read-pdf", "pdf-document", "document"),
]


def byte_url(case):
    route, kind, variant = case
    query = {"revision": REVISION, "validator": VALIDATOR}
    if route.startswith("read-"):
        path = f"/read/{kind}/7/{variant}"
    elif route == "pdf":
        path = "/pdf/7"
    else:
        path = f"/{route}/7/{variant}"
    return PREFIX + path + "?" + urlencode(query)


def chapter_url(variant):
    return PREFIX + f"/chapter/7/{variant}?" + urlencode(CHAPTER_QUERY)


def retained_headers(key, revision=REVISION):
    return {**local_retention_headers(key=key, revision=revision), "ETag": ETAG}


def assert_retained(response, key, revision=REVISION):
    expected = retained_headers(key, revision)
    assert {name: response.headers[name] for name in expected} == expected
    vary = [part.strip().lower() for part in response.headers["vary"].split(",")]
    assert vary.count(ACCEPT.lower()) == 1
    assert vary.count("x-noquitlingo-local-profile-id") == 1
    assert len(vary) == len(set(vary))


def assert_private(response):
    assert response.headers["cache-control"] == "private, no-store"
    assert all(name not in response.headers for name in LOCAL_RETENTION_HEADERS)
    vary = [part.strip().lower() for part in response.headers["vary"].split(",")]
    assert vary.count(ACCEPT.lower()) == 1


class _LazyChapterBody:
    """Bounded body with the same first-read header timing as EPUB _CoreBody."""

    def __init__(self, selection, outcome):
        self.selection = selection
        self.outcome = outcome
        self.response = None
        self.started = False
        self.closed = False
        self.iterator = self._bytes()

    def __aiter__(self):
        return self

    async def __anext__(self):
        return await anext(self.iterator)

    async def aclose(self):
        await self.iterator.aclose()
        self.closed = True

    async def _bytes(self):
        self.started = True
        headers = retained_headers(
            chapter_content_key(
                self.selection.requested_source_id,
                self.selection.variant == "core-sentences",
            ),
            self.selection.revision,
        )
        if self.outcome == "open-error":
            raise HTTPException(502, detail="Synthetic open failure", headers=headers)
        self.response.headers.update(headers)
        self.response.status_code = self.outcome
        if self.outcome == 304:
            del self.response.headers["Content-Type"]
            return
        self.response.headers["Content-Length"] = str(len(PAYLOAD))
        yield PAYLOAD[:3]
        yield PAYLOAD[3:]


class _Owner:
    """Fake admission owner; no storage, provider, or session is constructed."""

    def __init__(self):
        self.mode = "bytes"
        self.error_status = 502
        self.lazy_outcome = 200
        self.calls = []
        self.body = None
        self.initial_headers = None

    async def _response(self, operation, actor, selection, **controls):
        self.calls.append((operation, actor, selection, controls))
        headers = retained_headers(selection_content_key(selection), selection.revision)
        if self.mode == "exception":
            raise HTTPException(
                self.error_status, detail="Synthetic denial", headers=headers
            )
        if self.mode == "error-response":
            return Response(b"error", status_code=self.error_status, headers=headers)
        if self.mode == "descriptor":
            assert controls["negotiate"] is True
            return JSONResponse(
                {"version": 1, "validator": VALIDATOR},
                media_type="application/vnd.noquitlingo.delivery+json",
                headers={"Cache-Control": "public, max-age=600"},
            )
        status = 200
        payload = PAYLOAD
        if controls["if_none_match"] == ETAG:
            status, payload = 304, b""
        elif controls["range_header"] == "bytes=1-3":
            status, payload = 206, PAYLOAD[1:4]
            headers["Content-Range"] = f"bytes 1-3/{len(PAYLOAD)}"
        if status != 304:
            headers["Content-Length"] = str(len(payload))
        if controls["method"] == "HEAD":
            payload = b""
        return Response(payload, status_code=status, headers=headers)

    async def cover_response(self, actor, selection, **controls):
        return await self._response("cover", actor, selection, **controls)

    async def image_response(self, actor, selection, **controls):
        return await self._response("image", actor, selection, **controls)

    async def pdf_response(self, actor, selection, **controls):
        return await self._response("pdf", actor, selection, **controls)

    async def server_response(self, actor, selection, **controls):
        return await self._response("read", actor, selection, **controls)

    async def chapter_server_response(self, actor, selection, **controls):
        self.calls.append(("chapter", actor, selection, controls))
        body = _LazyChapterBody(selection, self.lazy_outcome)
        response = ManagedStreamingResponse(
            body,
            headers={"Cache-Control": "private, no-store", "Vary": "Authorization"},
            media_type="application/json",
        )
        body.response = response
        self.body = body
        self.initial_headers = dict(response.headers)
        return response

    async def resolve(self, actor, payload):
        self.calls.append(("resolve", actor, payload.selection, {}))
        server = {"url": byte_url(BYTE_ROUTES[0]), "authorization": "session"}
        return {
            "version": 1,
            "selection": payload.selection.model_dump(),
            "validator": VALIDATOR,
            "read": server,
            "server": server,
        }


@pytest.fixture
async def retention_runtime():
    owner = _Owner()
    app = FastAPI()
    app.include_router(routes.router)
    app.dependency_overrides[routes.get_content_delivery] = lambda: owner
    app.dependency_overrides[routes.get_current_asset_principal] = lambda: (
        AuthenticatedAssetPrincipal("11", 3, 2_000_000_000)
    )
    app.dependency_overrides[routes.get_current_user_id] = lambda: "11"
    app.dependency_overrides[routes.get_current_user] = lambda: AuthenticatedPrincipal(
        11, 3, 2_000_000_000
    )
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        yield SimpleNamespace(app=app, owner=owner, client=client)


@pytest.mark.asyncio
@pytest.mark.parametrize("case", BYTE_ROUTES, ids=[case[0] for case in BYTE_ROUTES])
@pytest.mark.parametrize("method", ["GET", "HEAD"])
@pytest.mark.parametrize("status", [200, 206, 304])
async def test_admitted_byte_routes_preserve_owner_retention(
    retention_runtime, case, method, status
):
    rt = retention_runtime
    headers = {ACCEPT: "v3"}
    if status == 206:
        headers.update({"Range": "bytes=1-3", "If-Range": ETAG})
    elif status == 304:
        headers["If-None-Match"] = ETAG
    response = await rt.client.request(method, byte_url(case), headers=headers)
    assert response.status_code == status
    assert_retained(response, f"{case[1]}/7/{case[2]}")
    expected_payload = PAYLOAD[1:4] if status == 206 else PAYLOAD
    if method == "HEAD" or status == 304:
        expected_payload = b""
    assert response.content == expected_payload
    operation, actor, selection, controls = rt.owner.calls[0]
    assert operation == ("read" if case[0].startswith("read-") else case[0])
    assert (actor.user_id, actor.token_version, actor.token_expires_at) == (
        "11",
        3,
        2_000_000_000,
    )
    assert selection.model_dump() == {
        "kind": case[1],
        "item_id": 7,
        "variant": case[2],
        "revision": REVISION,
    }
    assert controls["validator"] == VALIDATOR
    assert controls["method"] == method
    assert controls["range_header"] == headers.get("Range")
    assert controls["if_none_match"] == headers.get("If-None-Match")
    assert controls["if_range"] == headers.get("If-Range")
    if operation != "read":
        assert controls["negotiate"] is True
    assert len(rt.owner.calls) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("case", BYTE_ROUTES[:3], ids=["cover", "image", "pdf"])
async def test_negotiated_control_descriptor_has_no_retention(retention_runtime, case):
    rt = retention_runtime
    rt.owner.mode = "descriptor"
    response = await rt.client.get(byte_url(case), headers={ACCEPT: "v3"})
    assert response.status_code == 200
    assert (
        response.headers["content-type"] == "application/vnd.noquitlingo.delivery+json"
    )
    assert response.json()["validator"] == VALIDATOR
    assert_private(response)


@pytest.mark.asyncio
async def test_resolve_control_is_private(retention_runtime):
    response = await retention_runtime.client.post(
        PREFIX + "/resolve",
        json={
            "selection": {
                "kind": "book-cover",
                "item_id": 7,
                "variant": "cover-thumb",
                "revision": REVISION,
            }
        },
    )
    assert response.status_code == 200
    assert response.json()["validator"] == VALIDATOR
    assert response.headers["content-encoding"] == "identity"
    assert_private(response)


@pytest.mark.asyncio
@pytest.mark.parametrize("case", BYTE_ROUTES, ids=[case[0] for case in BYTE_ROUTES])
@pytest.mark.parametrize(
    "mode,status",
    [("exception", 409), ("error-response", 416), ("error-response", 502)],
)
async def test_error_status_strips_seeded_retention(
    retention_runtime, case, mode, status
):
    rt = retention_runtime
    rt.owner.mode, rt.owner.error_status = mode, status
    response = await rt.client.get(byte_url(case))
    assert response.status_code == status
    assert_private(response)
    assert response.headers["etag"] == ETAG


@pytest.mark.asyncio
@pytest.mark.parametrize("case", BYTE_ROUTES, ids=[case[0] for case in BYTE_ROUTES])
async def test_auth_exception_strips_seeded_retention(retention_runtime, case):
    rt = retention_runtime

    async def denied():
        raise HTTPException(
            401,
            detail="Sign-in required",
            headers=retained_headers("book-cover/7/cover-thumb"),
        )

    rt.app.dependency_overrides[routes.get_current_asset_principal] = denied
    rt.app.dependency_overrides[routes.get_current_user_id] = denied
    response = await rt.client.get(byte_url(case))
    assert response.status_code == 401
    assert_private(response)
    assert not rt.owner.calls


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "path,query,headers",
    [
        ("/cover/7/cover-thumb", {"revision": REVISION}, {ACCEPT: "v2"}),
        ("/image/7/pages/0", {"revision": REVISION}, {ACCEPT: "v2"}),
        ("/pdf/7", {"revision": REVISION}, {ACCEPT: "v2"}),
        ("/cover/7/cover-thumb", [("v", REVISION), ("v", REVISION)], {}),
        ("/image/7/pages/0", {}, {}),
        ("/pdf/7", {"revision": "invalid/revision"}, {}),
        ("/read/book-cover/7/cover-thumb", {"revision": REVISION}, {}),
        (
            "/read/pdf-document/7/cover-thumb",
            {"revision": REVISION, "validator": VALIDATOR},
            {},
        ),
        (
            "/read/original-image/7/pages/0",
            {"revision": REVISION, "validator": "bad"},
            {},
        ),
        (
            "/read/book-cover/7/cover-thumb",
            [("revision", REVISION), ("revision", REVISION), ("validator", VALIDATOR)],
            {},
        ),
        ("/chapter/7/core", {"revision": CHAPTER_REVISION, "binding": BINDING}, {}),
        ("/chapter/7/core", CHAPTER_QUERY, {ACCEPT: "v2"}),
        ("/chapter/7/core", {**CHAPTER_QUERY, "binding": "bad"}, {}),
    ],
)
async def test_invalid_opt_in_or_query_never_grants_retention(
    retention_runtime, path, query, headers
):
    rt = retention_runtime
    response = await rt.client.get(PREFIX + path, params=query, headers=headers)
    assert response.status_code == 422
    assert_private(response)
    assert not rt.owner.calls


@pytest.mark.asyncio
@pytest.mark.parametrize("variant", ["core", "core-sentences"])
@pytest.mark.parametrize("outcome", [200, 304, 502, "open-error"])
async def test_chapter_policy_uses_headers_and_status_from_first_iteration(
    retention_runtime, variant, outcome
):
    rt = retention_runtime
    rt.owner.lazy_outcome = outcome
    headers = {ACCEPT: "v3"}
    if outcome == 304:
        headers["If-None-Match"] = ETAG
    response = await rt.client.get(chapter_url(variant), headers=headers)
    assert rt.owner.initial_headers["cache-control"] == "private, no-store"
    assert "x-noquitlingo-local-retention" not in rt.owner.initial_headers
    assert rt.owner.body.started and rt.owner.body.closed
    assert response.status_code == (502 if outcome == "open-error" else outcome)
    if outcome in (200, 304):
        assert_retained(
            response,
            chapter_content_key(REQUESTED_SOURCE, variant == "core-sentences"),
            CHAPTER_REVISION,
        )
        assert response.content == (PAYLOAD if outcome == 200 else b"")
        if outcome == 304:
            assert "content-type" not in response.headers
    else:
        assert_private(response)
    operation, actor, selection, controls = rt.owner.calls[0]
    assert operation == "chapter" and actor.user_id == "11"
    assert selection.model_dump() == {
        "kind": "chapter-core",
        "item_id": 7,
        "variant": variant,
        "revision": CHAPTER_REVISION,
        "source_id": SOURCE,
        "requested_source_id": REQUESTED_SOURCE,
    }
    assert controls == {
        "binding": BINDING,
        "if_none_match": headers.get("If-None-Match"),
        "negotiate": True,
    }
    assert len(rt.owner.calls) == 1
