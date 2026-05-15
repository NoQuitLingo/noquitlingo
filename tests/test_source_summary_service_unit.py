import pytest

from app.models.content.source_subscription_schemas import (
    ContentSourceSummaryResponse,
    SourceCollectionSummary,
)
from app.services.content import source_summary_service


@pytest.mark.asyncio
async def test_content_source_summary_uses_short_ttl_cache(monkeypatch):
    build_calls = []

    class FakeCacheService:
        def __init__(self):
            self.store = {}
            self.set_calls = []

        async def get_version(self, domain, user_id):
            return 7

        def namespaced(self, *parts):
            return ":".join(parts)

        async def get(self, key):
            return self.store.get(key)

        async def set(self, key, value, ttl_seconds):
            self.set_calls.append((key, ttl_seconds))
            self.store[key] = value

    fake_cache = FakeCacheService()

    async def fake_build(db, *, user_id, preview_limit=3):
        build_calls.append((db, user_id, preview_limit))
        return ContentSourceSummaryResponse(
            collections={
                "reading": SourceCollectionSummary(count=len(build_calls)),
            }
        )

    monkeypatch.setattr(source_summary_service, "cache_service", fake_cache)
    monkeypatch.setattr(
        source_summary_service,
        "_build_content_source_summary",
        fake_build,
    )

    first = await source_summary_service.get_content_source_summary(
        object(), user_id="u1"
    )
    second = await source_summary_service.get_content_source_summary(
        object(), user_id="u1"
    )

    assert first.collections["reading"].count == 1
    assert second.collections["reading"].count == 1
    assert len(build_calls) == 1
    assert fake_cache.set_calls == [
        ("content:source-summary:u:u1:ver:7:preview:3", 30)
    ]
