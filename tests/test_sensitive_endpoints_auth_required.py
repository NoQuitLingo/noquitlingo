from collections.abc import AsyncGenerator

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routers.ai_tools import context_router, images, voice_practice
from app.api.routers.learning import dictionary, sentence_study
from app.api.routers.voice_interfaces import tts, voice_lab
from app.core.db import get_db


async def _fake_db() -> AsyncGenerator[None, None]:
    yield None


@pytest.fixture
def client() -> TestClient:
    app = FastAPI()
    app.include_router(voice_lab.router)
    app.include_router(tts.router)
    app.include_router(voice_practice.router)
    app.include_router(sentence_study.router)
    app.include_router(dictionary.router)
    app.include_router(images.router)
    app.include_router(context_router.router)
    app.dependency_overrides[get_db] = _fake_db

    with TestClient(app) as test_client:
        yield test_client


def test_voice_lab_tts_requires_auth(client: TestClient):
    response = client.post(
        "/api/voice-lab/tts",
        data={
            "provider": "mock",
            "text": "hello",
            "voice_id": "voice-1",
            "model": "default",
        },
    )
    assert response.status_code == 401


def test_tts_route_requires_auth(client: TestClient):
    response = client.get("/api/tts", params={"text": "hello"})
    assert response.status_code == 401


def test_voice_practice_word_examples_requires_auth(client: TestClient):
    response = client.get("/api/voice-practice/word-examples", params={"word": "test"})
    assert response.status_code == 401


def test_sentence_simplify_requires_auth(client: TestClient):
    response = client.post(
        "/api/sentence-study/simplify",
        json={
            "sentence": "This is a test sentence.",
            "simplify_type": "both",
            "stage": 1,
        },
    )
    assert response.status_code == 401


def test_dictionary_context_requires_auth(client: TestClient):
    response = client.post(
        "/api/dictionary/context",
        json={"word": "test", "sentence": "This is a test sentence."},
    )
    assert response.status_code == 401


def test_generated_image_generate_requires_auth(client: TestClient):
    response = client.post(
        "/api/generated-images/generate",
        json={
            "word": "volcano",
            "sentence": "The volcano erupted suddenly.",
            "image_prompt": "A dramatic volcano eruption at dusk.",
        },
    )
    assert response.status_code == 401


def test_context_extract_requires_auth(client: TestClient):
    response = client.post("/api/context/test/extract", params={"save": "false"})
    assert response.status_code == 401


def test_context_learning_status_ignores_client_user_id_without_auth(
    client: TestClient,
):
    response = client.post(
        "/api/context/1/learn",
        json={"status": "learning", "user_id": "spoofed-user"},
    )
    assert response.status_code == 401
