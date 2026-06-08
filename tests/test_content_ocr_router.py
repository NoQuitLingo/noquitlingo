from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routers.content_interfaces import content_ocr
from app.models.content.content_schemas import ContentOcrTarget
from app.services.content.ocr.cache_store import InMemoryContentOcrCacheStore
from app.services.content.ocr.content_ocr_service import ContentOcrService
from app.services.content.ocr.providers import FakeContentOcrProvider


class _ComicProvider:
    def resolve_item_reference(self, item_reference: str) -> str | None:
        return "comic.cbz" if item_reference == "comic-id" else None

    def get_image(self, filename: str, image_path: str, *, item_id: str | None = None):
        assert filename == "comic.cbz"
        assert image_path == "pages/0"
        assert item_id == "comic-id"
        return b"fake-image", "image/jpeg"


def _client() -> TestClient:
    app = FastAPI()
    app.include_router(content_ocr.router)
    service = ContentOcrService(
        comic_provider_factory=_ComicProvider,
        ocr_provider=FakeContentOcrProvider(),
        cache_store=InMemoryContentOcrCacheStore(),
    )
    content_ocr.content_ocr_service = service

    app.dependency_overrides[content_ocr.get_current_user_id] = lambda: "u1"
    app.dependency_overrides[content_ocr.get_db] = lambda: object()
    return TestClient(app)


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

    app = FastAPI()
    app.include_router(content_ocr.router)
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
    assert "disabled" in response.json()["detail"]
