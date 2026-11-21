import asyncio
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.routers.core import ai_consent as ai_consent_router
from app.api.routers.core import auth as auth_router
from app.api.routers.learning import sentence_study as sentence_router
from app.api.security import auth_deps
from app.config import settings
from app.core.db import get_async_session_factory, get_db
from app.models.auth.auth_schemas import TokenData
from app.models.core.preferences_orm import UserPreference
from app.services.core import ai_consent
from app.models.orm import ContextExplanationCache, User
from app.services.learning import sentence_study_service as sentence_service_module


@pytest.mark.integration
@pytest.mark.asyncio
async def test_blocked_authenticated_explanation_does_not_starve_profile_request(
    monkeypatch,
    tmp_path,
):
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / 'api-lifecycle.db'}",
        pool_size=1,
        max_overflow=0,
        pool_timeout=0.25,
    )
    session_factory = async_sessionmaker(
        engine,
        expire_on_commit=False,
        autoflush=False,
    )
    async with engine.begin() as connection:
        await connection.run_sync(User.__table__.create)
        await connection.run_sync(UserPreference.__table__.create)
        await connection.run_sync(ContextExplanationCache.__table__.create)
    async with session_factory() as db:
        db.add(
            User(
                id=1,
                email="api-lifecycle@example.com",
                hashed_password="not-used",
                username="Lifecycle User",
                is_active=True,
            )
        )
        await db.commit()

    provider_started = asyncio.Event()
    release_provider = asyncio.Event()
    sentence_service_module._explain_cache.clear()
    monkeypatch.setattr(settings, "ENABLE_IMAGE_GENERATION", False)
    disclosure = ai_consent.Disclosure("lifecycle-fixture", ("Fixture provider",), ())
    monkeypatch.setattr(
        ai_consent, "current_disclosures", lambda: {"phrase": disclosure}
    )
    monkeypatch.setattr(
        auth_deps,
        "verify_token",
        lambda *_args, **_kwargs: TokenData(user_id=1),
    )

    async def upstream():
        provider_started.set()
        await release_provider.wait()
        yield SimpleNamespace(
            choices=[SimpleNamespace(delta=SimpleNamespace(content="explanation"))]
        )

    async def create_completion(**_kwargs):
        return upstream()

    previous_llm = sentence_router.sentence_study_service.llm
    sentence_router.sentence_study_service.llm = SimpleNamespace(
        model_name="api-lifecycle-model",
        create_primary_chat_completion=create_completion,
    )

    app = FastAPI()
    app.include_router(auth_router.router)
    app.include_router(ai_consent_router.router)
    app.include_router(sentence_router.router)

    async def request_session():
        async with session_factory() as session:
            yield session

    app.dependency_overrides[get_async_session_factory] = lambda: session_factory
    app.dependency_overrides[get_db] = request_session
    headers = {"Authorization": "Bearer valid-token"}

    try:
        async with AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://test",
        ) as client:
            saved = await client.patch(
                "/api/settings/ai-consent",
                headers=headers,
                json={
                    "feature": "phrase",
                    "enabled": True,
                    "disclosure_version": disclosure.version,
                },
            )
            assert saved.status_code == 200, saved.text
            slow_request = asyncio.create_task(
                client.post(
                    "/api/sentence-study/explain-word",
                    headers=headers,
                    json={
                        "word": "take off",
                        "sentence": "They take off at noon.",
                        "style": "default",
                        "learning_language": "en",
                        "explanation_locale": "en-US",
                    },
                )
            )
            await asyncio.wait_for(provider_started.wait(), timeout=1)
            assert engine.pool.checkedout() == 0

            profile = await asyncio.wait_for(
                client.get("/api/auth/me", headers=headers),
                timeout=0.5,
            )
            assert profile.status_code == 200
            assert profile.json()["id"] == 1

            release_provider.set()
            explanation = await asyncio.wait_for(slow_request, timeout=1)
            assert explanation.status_code == 200
            assert '"type": "done"' in explanation.text
    finally:
        release_provider.set()
        sentence_router.sentence_study_service.llm = previous_llm
        await engine.dispose()
