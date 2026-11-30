import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.deps.auth import get_current_user_id
from app.api.routers.core import client_policy
from app.config import settings


@pytest.fixture
def policy_app():
    app = FastAPI()
    app.include_router(client_policy.router)
    return app


def test_policy_requires_authentication(policy_app):
    with TestClient(policy_app) as client:
        assert client.get("/api/client-policy").status_code == 401


@pytest.mark.parametrize("relay_allowed,beta_available", [(False, True), (True, False)])
def test_policy_reports_independent_operator_flags_without_caching(
    policy_app, monkeypatch, relay_allowed, beta_available
):
    policy_app.dependency_overrides[get_current_user_id] = lambda: "7"
    monkeypatch.setattr(settings, "PODCAST_AUDIO_RELAY_ALLOWED", relay_allowed)
    monkeypatch.setattr(settings, "BETA_OPT_IN_AVAILABLE", beta_available)

    with TestClient(policy_app) as client:
        response = client.get("/api/client-policy")

    assert response.status_code == 200
    assert response.headers["cache-control"] == "private, no-store"
    assert response.json() == {
        "podcast_audio": {"relay_allowed": relay_allowed},
        "podcast_rss": {"fetch_mode": "server"},
        "beta": {"opt_in_available": beta_available},
    }
