from __future__ import annotations

from datetime import UTC, datetime

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.api.routers.content_interfaces import content_uploads as router
from app.api.security.auth_deps import UserAccessContext
from app.app_factory import register_exception_handlers
from app.models.content.content_upload_schemas import (
    ContentUploadChunkResponse,
    ContentUploadListResponse,
    ContentUploadRemovalResponse,
    ContentUploadResponse,
    ContentUploadSessionFileResponse,
    ContentUploadSessionListResponse,
    ContentUploadSessionResponse,
)
from app.services.content.upload.module import ContentUploadModuleError


def _session_result(*, status: str = "receiving") -> ContentUploadSessionResponse:
    now = datetime.now(UTC)
    return ContentUploadSessionResponse(
        session_id="session-1",
        content_kind="audiobook",
        input_kind="file",
        name="fixture.mp3",
        status=status,
        total_size_bytes=12,
        received_size_bytes=0,
        file_count=1,
        files=[
            ContentUploadSessionFileResponse(
                file_id="file-1",
                ordinal=0,
                relative_path="fixture.mp3",
                size_bytes=12,
                received_size_bytes=0,
            )
        ],
        max_chunk_bytes=4 * 1024 * 1024,
        expires_at=now,
        created_at=now,
        updated_at=now,
    )


def _result(
    *,
    status: str = "queued",
    reused: bool = False,
    upload_id: str = "claim-1",
) -> ContentUploadResponse:
    now = datetime.now(UTC)
    return ContentUploadResponse(
        upload_id=upload_id,
        asset_id="asset-1",
        status=status,
        reused=reused,
        format="epub",
        size_bytes=12,
        original_filename="private.epub",
        created_at=now,
        updated_at=now,
    )


class _FakeModule:
    def __init__(self, result: ContentUploadResponse | None = None):
        self.result = result or _result()
        self.accepted_bytes: bytes | None = None
        self.accepted_user_id: str | None = None
        self.upload = None
        self.get_call = None
        self.list_call = None
        self.removed_asset_id = None
        self.session = _session_result()
        self.session_call = None
        self.chunk_call = None
        self.error: ContentUploadModuleError | None = None

    async def accept(self, *, user_id, upload):
        if self.error:
            raise self.error
        self.accepted_user_id = user_id
        self.accepted_bytes = upload.file.read()
        self.upload = upload
        return self.result

    async def get(self, **kwargs):
        if self.error:
            raise self.error
        self.get_call = kwargs
        return self.result

    async def list_for_user(self, **kwargs):
        if self.error:
            raise self.error
        self.list_call = kwargs
        return ContentUploadListResponse(items=[self.result])

    async def remove_asset(self, *, asset_id):
        if self.error:
            raise self.error
        self.removed_asset_id = asset_id
        return ContentUploadRemovalResponse(
            asset_id=asset_id,
            status="removed",
            retained_claims=2,
        )

    async def create_session(self, **kwargs):
        if self.error:
            raise self.error
        self.session_call = ("create", kwargs)
        return self.session

    async def list_active_sessions(self, **kwargs):
        if self.error:
            raise self.error
        self.session_call = ("list", kwargs)
        return ContentUploadSessionListResponse(items=[self.session])

    async def get_session(self, **kwargs):
        if self.error:
            raise self.error
        self.session_call = ("get", kwargs)
        return self.session

    async def append_session_chunk(self, **kwargs):
        if self.error:
            raise self.error
        self.chunk_call = kwargs
        return ContentUploadChunkResponse(
            file_id=kwargs["file_id"],
            received_size_bytes=kwargs["offset"] + len(kwargs["payload"]),
            session_received_size_bytes=len(kwargs["payload"]),
            session_total_size_bytes=12,
        )

    async def complete_session(self, **kwargs):
        if self.error:
            raise self.error
        self.session_call = ("complete", kwargs)
        return self.session.model_copy(update={"status": "finalizing"})

    async def cancel_session(self, **kwargs):
        if self.error:
            raise self.error
        self.session_call = ("cancel", kwargs)
        return self.session.model_copy(update={"status": "canceled"})


def _client(
    module: _FakeModule,
    *,
    user_id: str = "user-1",
    is_admin_or_local: bool = False,
):
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(router.router)
    app.dependency_overrides[router.get_current_user_id] = lambda: user_id
    app.dependency_overrides[router.get_current_user_access] = lambda: (
        UserAccessContext(
            user_id=user_id,
            is_admin_or_local=is_admin_or_local,
        )
    )
    app.dependency_overrides[router.get_content_upload_module] = lambda: module
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


@pytest.mark.asyncio
async def test_create_requires_authentication_before_reading_multipart():
    module = _FakeModule()
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(router.router)
    app.dependency_overrides[router.get_content_upload_module] = lambda: module

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        response = await client.post(
            "/api/content/uploads",
            files={"file": ("private.epub", b"fixture-book")},
        )

    assert response.status_code == 401
    assert response.json()["error"] == "auth.authentication_required"
    assert module.accepted_bytes is None


@pytest.mark.asyncio
async def test_create_accepts_exactly_one_file_and_closes_it():
    module = _FakeModule()
    async with _client(module) as client:
        response = await client.post(
            "/api/content/uploads",
            files={"file": ("private.epub", b"fixture-book", "application/epub+zip")},
        )

    assert response.status_code == 202
    assert response.json()["status"] == "queued"
    assert module.accepted_user_id == "user-1"
    assert module.accepted_bytes == b"fixture-book"
    assert module.upload is not None
    assert module.upload.file.closed


@pytest.mark.asyncio
async def test_create_returns_200_for_ready_duplicate():
    module = _FakeModule(_result(status="ready", reused=True))
    async with _client(module) as client:
        response = await client.post(
            "/api/content/uploads",
            files={"file": ("book.epub", b"fixture-book")},
        )

    assert response.status_code == 200
    assert response.json()["reused"] is True


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "files",
    [
        {"wrong": ("book.epub", b"one")},
        [
            ("file", ("book.epub", b"one")),
            ("second", ("other.epub", b"two")),
        ],
    ],
)
async def test_create_rejects_wrong_or_extra_multipart_fields(files):
    module = _FakeModule()
    async with _client(module) as client:
        response = await client.post("/api/content/uploads", files=files)

    assert response.status_code == 422
    assert response.json()["error"] == "content.upload.invalid.request"
    assert module.accepted_bytes is None


@pytest.mark.asyncio
async def test_create_rejects_declared_oversize_before_parsing(monkeypatch):
    module = _FakeModule()
    monkeypatch.setattr(router.settings, "CONTENT_UPLOAD_MAX_BYTES", 8)
    async with _client(module) as client:
        response = await client.post(
            "/api/content/uploads",
            content=b"body-is-not-multipart",
            headers={
                "Content-Type": "multipart/form-data; boundary=unused",
                "Content-Length": str(router._MULTIPART_OVERHEAD_BYTES + 9),
            },
        )

    assert response.status_code == 413
    assert response.json()["error"] == "content.upload.too.large"
    assert module.accepted_bytes is None


@pytest.mark.asyncio
async def test_create_maps_safe_retryable_module_error():
    module = _FakeModule()
    module.error = ContentUploadModuleError(
        code="content_upload.busy",
        status_code=429,
        safe_message="Another content upload is already in progress.",
        retryable=True,
        retry_after=7,
    )
    async with _client(module) as client:
        response = await client.post(
            "/api/content/uploads",
            files={"file": ("private.epub", b"secret-content")},
        )

    assert response.status_code == 429
    assert response.headers["retry-after"] == "7"
    assert response.json() == {
        "error": "content.upload.busy",
        "message": "Another content upload is already in progress.",
        "params": {},
        "retryable": True,
        "request_id": response.json()["request_id"],
    }
    assert "secret-content" not in response.text


@pytest.mark.asyncio
async def test_resumable_session_routes_are_registered_before_dynamic_upload_route():
    module = _FakeModule()
    async with _client(module) as client:
        created = await client.post(
            "/api/content/uploads/sessions",
            json={
                "content_kind": "audiobook",
                "input_kind": "file",
                "name": "fixture.mp3",
                "files": [{"relative_path": "fixture.mp3", "size_bytes": 12}],
            },
        )
        listed = await client.get("/api/content/uploads/sessions?active=true&limit=5")
        fetched = await client.get("/api/content/uploads/sessions/session-1")
        chunked = await client.patch(
            "/api/content/uploads/sessions/session-1/files/file-1",
            content=b"abc",
            headers={
                "Content-Type": "application/offset+octet-stream",
                "Content-Length": "3",
                "Upload-Offset": "0",
            },
        )
        completed = await client.post(
            "/api/content/uploads/sessions/session-1/complete"
        )
        canceled = await client.delete("/api/content/uploads/sessions/session-1")

    assert created.status_code == 201
    assert listed.status_code == 200
    assert fetched.status_code == 200
    assert chunked.status_code == 200
    assert chunked.headers["upload-offset"] == "3"
    assert module.chunk_call == {
        "user_id": "user-1",
        "session_id": "session-1",
        "file_id": "file-1",
        "offset": 0,
        "payload": b"abc",
    }
    assert completed.status_code == 202
    assert completed.json()["status"] == "finalizing"
    assert canceled.status_code == 200
    assert canceled.json()["status"] == "canceled"


@pytest.mark.asyncio
async def test_chunk_route_rejects_wrong_media_type_before_module_call():
    module = _FakeModule()
    async with _client(module) as client:
        response = await client.patch(
            "/api/content/uploads/sessions/session-1/files/file-1",
            content=b"abc",
            headers={"Content-Type": "application/json", "Upload-Offset": "0"},
        )

    assert response.status_code == 415
    assert response.json()["error"] == "content.upload.invalid.request"
    assert module.chunk_call is None


@pytest.mark.asyncio
async def test_chunk_offset_error_exposes_only_expected_offset():
    module = _FakeModule()
    module.error = ContentUploadModuleError(
        code="content_upload.offset_mismatch",
        status_code=409,
        safe_message="Resume the upload from the server offset.",
        safe_params={"expected_offset": 7},
    )
    async with _client(module) as client:
        response = await client.patch(
            "/api/content/uploads/sessions/session-1/files/file-1",
            content=b"abc",
            headers={
                "Content-Type": "application/offset+octet-stream",
                "Content-Length": "3",
                "Upload-Offset": "0",
            },
        )

    assert response.status_code == 409
    assert response.json()["params"] == {"expected_offset": 7}


@pytest.mark.asyncio
async def test_status_passes_admin_capability_and_non_owner_error_is_opaque():
    module = _FakeModule()
    async with _client(module, user_id="admin", is_admin_or_local=True) as client:
        response = await client.get("/api/content/uploads/claim-1")

    assert response.status_code == 200
    assert module.get_call == {
        "user_id": "admin",
        "upload_id": "claim-1",
        "allow_any_claim": True,
    }

    module.error = ContentUploadModuleError(
        code="content_upload.not_found",
        status_code=404,
        safe_message="Content upload not found.",
    )
    async with _client(module, user_id="other") as client:
        denied = await client.get("/api/content/uploads/claim-1")
    assert denied.status_code == 404
    assert denied.json()["error"] == "content.upload.not.found"
    assert "owner" not in denied.text


@pytest.mark.asyncio
async def test_removal_requires_admin_or_local_operator():
    module = _FakeModule()
    async with _client(module, user_id="user-1") as client:
        denied = await client.delete("/api/content/uploads/assets/asset-1")

    assert denied.status_code == 403
    assert denied.json()["error"] == "content.upload.admin.required"
    assert module.removed_asset_id is None

    async with _client(module, user_id="admin", is_admin_or_local=True) as client:
        removed = await client.delete("/api/content/uploads/assets/asset-1")

    assert removed.status_code == 200
    assert removed.json() == {
        "asset_id": "asset-1",
        "status": "removed",
        "retained_claims": 2,
        "learning_data_retained": True,
    }
    assert module.removed_asset_id == "asset-1"


@pytest.mark.asyncio
async def test_history_forwards_bounded_cursor_parameters():
    module = _FakeModule()
    async with _client(module) as client:
        response = await client.get(
            "/api/content/uploads",
            params={"limit": 5, "cursor": "opaque-cursor"},
        )

    assert response.status_code == 200
    assert len(response.json()["items"]) == 1
    assert module.list_call == {
        "user_id": "user-1",
        "limit": 5,
        "cursor": "opaque-cursor",
    }


@pytest.mark.asyncio
async def test_upload_openapi_declares_single_binary_file_field():
    app = FastAPI()
    app.include_router(router.router)

    schema = app.openapi()
    operation = schema["paths"]["/api/content/uploads"]["post"]
    request_schema = operation["requestBody"]["content"]["multipart/form-data"][
        "schema"
    ]

    assert request_schema["required"] == ["file"]
    assert request_schema["additionalProperties"] is False
    assert request_schema["properties"]["file"] == {
        "type": "string",
        "format": "binary",
    }
    assert operation["responses"]["200"]["description"] == (
        "An identical canonical asset was already ready."
    )
    assert "202" in operation["responses"]
