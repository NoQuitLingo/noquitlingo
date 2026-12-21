from fastapi import FastAPI
from types import SimpleNamespace
from fastapi.testclient import TestClient
import pytest
from sqlalchemy import select

from app.api.routers.content_interfaces import content_ocr
from app.api.routers.core.client_capabilities import router as capabilities_router
from app.api.security.auth_deps import AuthenticatedPrincipal, get_current_user
from app.app_factory import register_exception_handlers
from app.config import settings
from app.models.content.content_schemas import (
    ContentOcrJobCreateRequest,
    ContentOcrJobResponse,
)
from app.models.core.local_sync_orm import DesktopLocalMutation
from app.services.content.ocr.cache_store import InMemoryContentOcrCacheStore
from app.services.content.ocr.content_ocr_service import (
    ContentOcrOverloaded,
    ContentOcrRevisionChanged,
    ContentOcrService,
)
from app.services.content.ocr.providers import FakeContentOcrProvider
from app.services.core import feature_access
from app.services import desktop_local_mutation_service


@pytest.fixture(autouse=True)
def admitted_route_fixture(monkeypatch):
    from app.services.content.ocr import content_ocr_service as service_module

    monkeypatch.setattr(settings, "CONTENT_OCR_PROVIDER", "fake")

    async def resolve(db, *, item_id, user_id):
        assert type(db) is object
        assert item_id == "comic-id" and user_id == "u1"
        return "comic.cbz"

    async def lock(db, **kwargs):
        assert type(db) is object
        assert kwargs["item_id"] == "comic-id" and kwargs["user_id"] == "u1"

    # These are HTTP/schema tests with an explicit fake database, not permission
    # acceptance. Real SQL/withdrawal tests cover admission separately.
    monkeypatch.setattr(service_module, "resolve_indexed_comic_filename", resolve)
    monkeypatch.setattr(service_module, "lock_indexed_comic_publication", lock)
    monkeypatch.setattr(
        content_ocr, "content_ocr_service", content_ocr.content_ocr_service
    )
    monkeypatch.setattr(
        content_ocr, "content_ocr_job_service", content_ocr.content_ocr_job_service
    )


class _ComicProvider:
    def get_manifest(self, filename, *, item_id=None):
        return SimpleNamespace(
            page_count=1,
            fingerprint=SimpleNamespace(
                document_revision="sha256:" + "c" * 64,
                size_bytes=1024,
                modified_ns=123,
            ),
        )

    def resolve_item_reference(self, item_reference: str) -> str | None:
        return "comic.cbz" if item_reference == "comic-id" else None

    def get_image(
        self,
        filename: str,
        image_path: str,
        *,
        item_id: str | None = None,
        expected_document_revision=None,
    ):
        assert filename == "comic.cbz"
        assert image_path == "pages/0"
        assert item_id == "comic-id"
        assert expected_document_revision == "sha256:" + "c" * 64
        return b"fake-image", "image/jpeg"


class _MemoryResultStore:
    def __init__(self):
        self.results = {}

    async def get_latest(self, _db, *, user_id, resolved):
        return self.results.get(
            (user_id, resolved.source_id, resolved.target.kind, resolved.target.id)
        )

    async def save(self, _db, *, user_id, result):
        self.results[
            (user_id, result.source_id, result.target.kind, result.target.id)
        ] = result
        return result


def _create_app() -> FastAPI:
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(content_ocr.router)
    return app


def _client() -> TestClient:
    app = _create_app()
    service = ContentOcrService(
        comic_provider_factory=_ComicProvider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
    )
    content_ocr.content_ocr_service = service
    content_ocr.content_ocr_job_service = _FakeOcrJobService()

    app.dependency_overrides[content_ocr.get_current_user_id] = lambda: "u1"
    app.dependency_overrides[content_ocr.get_db] = lambda: object()
    return TestClient(app)


@pytest.mark.parametrize(
    ("provider", "available"), [("fake", True), ("disabled", False)]
)
def test_content_ocr_capability_only_advertises_configured_providers(
    monkeypatch, provider, available
):
    monkeypatch.setattr(settings, "CONTENT_OCR_PROVIDER", provider)
    app = FastAPI()
    app.include_router(capabilities_router)
    app.dependency_overrides[get_current_user] = lambda: AuthenticatedPrincipal(
        user_id=42, is_verified=True
    )
    with TestClient(app) as client:
        response = client.get("/api/client-capabilities")
    assert response.status_code == 200
    offer = response.json()["features"].get("ocr")
    if available:
        assert offer == {"state": "available", "comic_item_jobs": True}
    else:
        assert offer is None


def test_content_ocr_job_service_uses_route_status_service_cache():
    assert (
        content_ocr.content_ocr_job_service._ocr_service
        is content_ocr.content_ocr_service
    )


def test_content_ocr_error_mapper_emits_only_stable_safe_contract_data():
    revision = "sha256:" + "b" * 64
    revision_error = content_ocr._map_ocr_error(ContentOcrRevisionChanged(revision))

    assert revision_error.code == "pdf.revision.changed"
    assert revision_error.safe_params == {"current_document_revision": revision}
    assert revision_error.retryable is False
    comic_error = content_ocr._map_ocr_error(
        ContentOcrRevisionChanged(revision, source_type="comic")
    )
    assert comic_error.code == "comic.revision.changed"
    assert comic_error.safe_params == {"current_document_revision": revision}
    assert comic_error.retryable is False

    overloaded = content_ocr._map_ocr_error(
        ContentOcrOverloaded("private provider path C:/secret/model.bin")
    )
    assert overloaded.code == "content.ocr.overloaded"
    assert overloaded.safe_message == "OCR processing is busy. Try again shortly."
    assert overloaded.retryable is True
    assert overloaded.safe_params["retry_after_seconds"] >= 1
    assert overloaded.headers["Retry-After"] == str(
        overloaded.safe_params["retry_after_seconds"]
    )
    assert "secret" not in overloaded.safe_message.lower()


class _FakeOcrJobService:
    def __init__(self):
        self.started: list[tuple[str, str, bool]] = []

    async def start_item_job(
        self,
        db,
        *,
        user_id: str,
        source_id: str,
        force: bool = False,
    ):
        assert db is not None
        self.started.append((user_id, source_id, force))
        return ContentOcrJobResponse(
            job_id=11,
            source_id=source_id,
            status="queued",
        )

    async def get_latest_item_job(self, db, *, user_id: str, source_id: str):
        from app.models.content.content_schemas import ContentOcrJobStatusResponse

        assert db is not None
        assert user_id == "u1"
        return ContentOcrJobStatusResponse(
            job=ContentOcrJobResponse(
                job_id=11,
                source_id=source_id,
                status="processing",
                total_targets=10,
                processed_targets=4,
            )
        )


def test_get_content_ocr_route_returns_missing_for_uncached_page():
    response = _client().get(
        "/api/content/ocr",
        params={
            "source_id": "comic:comic-id:0",
            "target_kind": "page",
            "target_id": "0",
        },
    )

    assert response.status_code == 200, response.text
    assert response.json()["status"] == "missing"


def test_scan_content_ocr_route_returns_fake_ready_result():
    response = _client().post(
        "/api/content/ocr/scan",
        json={
            "source_id": "comic:comic-id:0",
            "target": {"kind": "page", "id": "0"},
            "trigger": "manual_current_target",
        },
    )

    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["status"] == "ready"
    assert payload["result"]["schema_version"] == "content-ocr-v1"
    assert payload["result"]["regions"][0]["text"] == "Hello from OCR."


def test_content_ocr_route_reads_result_after_service_recreation(monkeypatch):
    app = _create_app()
    result_store = _MemoryResultStore()
    content_ocr.content_ocr_service = ContentOcrService(
        comic_provider_factory=_ComicProvider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
        result_store=result_store,
    )
    content_ocr.content_ocr_job_service = _FakeOcrJobService()
    app.dependency_overrides[content_ocr.get_current_user_id] = lambda: "u1"
    app.dependency_overrides[content_ocr.get_db] = lambda: object()
    client = TestClient(app)

    scan_response = client.post(
        "/api/content/ocr/scan",
        json={
            "source_id": "comic:comic-id:0",
            "target": {"kind": "page", "id": "0"},
            "trigger": "manual_current_target",
        },
    )
    assert scan_response.status_code == 200, scan_response.text

    monkeypatch.setattr(settings, "CONTENT_OCR_PROVIDER", "disabled")
    content_ocr.content_ocr_service = ContentOcrService(
        comic_provider_factory=_ComicProvider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
        result_store=result_store,
    )
    status_response = client.get(
        "/api/content/ocr",
        params={
            "source_id": "comic:comic-id:0",
            "target_kind": "page",
            "target_id": "0",
        },
    )

    assert status_response.status_code == 200, status_response.text
    payload = status_response.json()
    assert payload["status"] == "ready"
    assert payload["result"]["regions"][0]["text"] == "Hello from OCR."


@pytest.mark.parametrize(
    ("action", "params"),
    [("jobs", {"scope": "item"}), ("scan", {"target": {"kind": "page", "id": "0"}})],
)
def test_disabled_ocr_rejects_new_work_before_dispatch(monkeypatch, action, params):
    monkeypatch.setattr(settings, "CONTENT_OCR_PROVIDER", "disabled")
    response = _client().post(
        f"/api/content/ocr/{action}", json={"source_id": "comic:comic-id:0", **params}
    )

    assert response.status_code == 503, response.text
    assert response.json()["error"] == "content.ocr.unavailable"
    assert "disabled" not in response.text.lower()
    assert content_ocr.content_ocr_job_service.started == []


def test_content_ocr_job_rechecks_account_access_before_availability(monkeypatch):
    monkeypatch.setattr(settings, "CONTENT_OCR_PROVIDER", "disabled")
    monkeypatch.setattr(
        feature_access,
        "feature_allowed",
        lambda subject, feature: (subject, feature) != ("u1", "ocr"),
    )
    response = _client().post(
        "/api/content/ocr/jobs", json={"source_id": "comic:comic-id:0", "scope": "item"}
    )
    assert response.status_code == 403, response.text
    assert response.json()["error"] == "feature.unavailable"


def test_start_content_ocr_job_route_returns_queued_job():
    response = _client().post(
        "/api/content/ocr/jobs",
        json={"source_id": "comic:comic-id:0", "scope": "item"},
    )

    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["job_id"] == 11
    assert payload["source_id"] == "comic:comic-id:0"
    assert payload["status"] == "queued"


@pytest.mark.asyncio
async def test_start_content_ocr_job_records_provider_job_for_local_outbox(
    db_session,
    monkeypatch,
):
    monkeypatch.setattr(
        desktop_local_mutation_service.settings,
        "LUMORALINGO_LOCAL_DATABASE_PATH",
        "local-test.sqlite",
    )
    content_ocr.content_ocr_job_service = _FakeOcrJobService()

    response = await content_ocr.start_content_ocr_job(
        ContentOcrJobCreateRequest(source_id="comic:comic-id:0", force=True),
        user_id="u1",
        db=db_session,
    )

    assert response.job_id == 11
    result = await db_session.execute(select(DesktopLocalMutation))
    rows = result.scalars().all()
    assert len(rows) == 1
    row = rows[0]
    assert row.mutation_class == "provider_job"
    assert row.domain == "content_ocr"
    assert row.entity_type == "item_job"
    assert row.entity_id == "11"
    assert row.operation == "start"
    assert row.payload_json == {
        "job_id": 11,
        "source_id": "comic:comic-id:0",
        "source_type": "comic",
        "scope": "item",
        "trigger": "manual_item_batch",
        "status": "queued",
        "force": True,
        "provider_upload_policy": "requires_configured_provider",
    }


def test_start_content_ocr_job_route_passes_force_rescan():
    app = _create_app()
    fake_job_service = _FakeOcrJobService()
    content_ocr.content_ocr_service = ContentOcrService(
        comic_provider_factory=_ComicProvider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
    )
    content_ocr.content_ocr_job_service = fake_job_service
    app.dependency_overrides[content_ocr.get_current_user_id] = lambda: "u1"
    app.dependency_overrides[content_ocr.get_db] = lambda: object()

    response = TestClient(app).post(
        "/api/content/ocr/jobs",
        json={
            "source_id": "comic:comic-id:0",
            "scope": "item",
            "trigger": "manual_item_batch",
            "force": True,
        },
    )

    assert response.status_code == 200, response.text
    assert fake_job_service.started == [("u1", "comic:comic-id:0", True)]


def test_get_content_ocr_job_route_returns_latest_job(monkeypatch):
    monkeypatch.setattr(settings, "CONTENT_OCR_PROVIDER", "disabled")
    response = _client().get(
        "/api/content/ocr/jobs",
        params={"source_id": "comic:comic-id:0", "scope": "item"},
    )

    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["job"]["job_id"] == 11
    assert payload["job"]["status"] == "processing"
    assert payload["job"]["progress_percent"] == 40.0


def test_content_ocr_route_rejects_unsupported_v1_target():
    response = _client().get(
        "/api/content/ocr",
        params={
            "source_id": "comic:comic-id:0",
            "target_kind": "image_block",
            "target_id": "block-1",
        },
    )

    assert response.status_code == 400


def test_content_ocr_route_maps_invalid_target_kind_to_client_error():
    response = _client().get(
        "/api/content/ocr",
        params={
            "source_id": "comic:comic-id:0",
            "target_kind": "bogus",
            "target_id": "0",
        },
    )

    assert response.status_code == 400


def test_scan_content_ocr_route_returns_503_when_provider_unavailable():
    from app.services.content.ocr.providers import DisabledContentOcrProvider

    app = _create_app()
    content_ocr.content_ocr_service = ContentOcrService(
        comic_provider_factory=_ComicProvider,
        ocr_provider=DisabledContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
    )
    app.dependency_overrides[content_ocr.get_current_user_id] = lambda: "u1"
    app.dependency_overrides[content_ocr.get_db] = lambda: object()

    response = TestClient(app).post(
        "/api/content/ocr/scan",
        json={"source_id": "comic:comic-id:0", "target": {"kind": "page", "id": "0"}},
    )

    assert response.status_code == 503
    payload = response.json()
    assert payload["error"] == "content.ocr.unavailable"
    assert payload["message"] == "OCR is temporarily unavailable."
    assert payload["retryable"] is True
    assert "disabled" not in response.text.lower()
