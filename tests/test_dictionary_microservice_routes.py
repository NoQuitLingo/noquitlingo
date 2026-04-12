from pathlib import Path
import sys

from fastapi.testclient import TestClient
import pytest

from packages.python.lumoralingo_dictionary.schemas.collins import CollinsWord
from packages.python.lumoralingo_dictionary.schemas.ldoce import LDOCEWord


SERVICE_ROOT = (
    Path(__file__).resolve().parents[1] / "apps" / "services" / "dictionary-service"
)
if str(SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVICE_ROOT))


@pytest.fixture
def dictionary_microservice_client():
    from dictionary_service.app_factory import create_app

    with TestClient(create_app()) as client:
        yield client


def test_dictionary_microservice_collins_route_returns_schema(
    dictionary_microservice_client, monkeypatch
):
    from dictionary_service.api.routers import dictionary as router

    class _Service:
        async def lookup_collins(self, word, include_raw_html=False):
            assert word == "mucus"
            assert include_raw_html is False
            return CollinsWord(word=word, found=True)

        async def lookup_ldoce(self, word, include_raw_html=False):
            return LDOCEWord(word=word, found=False)

    monkeypatch.setattr(router, "dictionary_query_service", _Service())

    response = dictionary_microservice_client.get("/api/dictionary/collins/mucus")
    assert response.status_code == 200
    assert response.json()["found"] is True


def test_dictionary_microservice_healthz_succeeds(dictionary_microservice_client):
    response = dictionary_microservice_client.get("/healthz")

    assert response.status_code == 200
    assert response.json()["status"] == "ok"


def test_dictionary_microservice_route_rejects_missing_api_key(
    dictionary_microservice_client, monkeypatch
):
    from dictionary_service.api.routers import dictionary as router

    monkeypatch.setattr(router.settings, "DICTIONARY_SERVICE_API_KEY", "secret")

    response = dictionary_microservice_client.get("/api/dictionary/collins/mucus")

    assert response.status_code == 401


def test_dictionary_microservice_route_allows_correct_api_key(
    dictionary_microservice_client, monkeypatch
):
    from dictionary_service.api.routers import dictionary as router

    class _Service:
        async def lookup_collins(self, word, include_raw_html=False):
            assert include_raw_html is True
            return CollinsWord(word=word, found=True, raw_html="<p>ok</p>")

        async def lookup_ldoce(self, word, include_raw_html=False):
            return LDOCEWord(word=word, found=False)

    monkeypatch.setattr(router, "dictionary_query_service", _Service())
    monkeypatch.setattr(router.settings, "DICTIONARY_SERVICE_API_KEY", "secret")

    response = dictionary_microservice_client.get(
        "/api/dictionary/collins/mucus?include_raw_html=true",
        headers={"X-Dictionary-Service-Key": "secret"},
    )

    assert response.status_code == 200
    assert response.json()["raw_html"] == "<p>ok</p>"
