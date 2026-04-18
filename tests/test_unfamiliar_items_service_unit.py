from datetime import datetime

import pytest

from app.models.learning.vocabulary_schemas import (
    UnfamiliarItem,
    UnfamiliarItemsResponse,
)
from app.services.learning import unfamiliar_items_service


@pytest.mark.asyncio
async def test_fetch_unfamiliar_items_uses_pipeline(monkeypatch):
    calls = []

    class _FakeCacheService:
        async def get_version(self, namespace, user_id):
            calls.append(("get_version", namespace, user_id))
            return 1

        def namespaced(self, *parts):
            calls.append(("namespaced", parts))
            return "cache:key"

        async def get(self, key):
            calls.append(("get", key))
            return None

        async def set(self, key, value, ttl_seconds):
            calls.append(("set", key, ttl_seconds))

    async def _collect_from_sources(**kwargs):
        calls.append(("collect", kwargs["user_id"]))
        return ({}, set())

    def _finalize_unfamiliar_items(**kwargs):
        calls.append(("finalize", kwargs["item_type"]))
        return [
            UnfamiliarItem(
                text="run",
                item_type="word",
                encounter_count=3,
                last_seen_at=datetime.utcnow(),
                source_types=["epub"],
                in_review_queue=False,
                next_review_at=None,
                review_repetition=0,
                difficulty_score=0.7,
                proficiency_status=None,
                exposure_count=2,
                huh_count=1,
                sample_contexts=[],
            )
        ]

    def _sort_unfamiliar_items(items, sort):
        calls.append(("sort", sort, len(items)))
        return items

    monkeypatch.setattr(unfamiliar_items_service, "cache_service", _FakeCacheService())
    monkeypatch.setattr(
        unfamiliar_items_service.unfamiliar_items_pipeline,
        "collect_from_sources",
        _collect_from_sources,
    )
    monkeypatch.setattr(
        unfamiliar_items_service.unfamiliar_items_pipeline,
        "finalize_unfamiliar_items",
        _finalize_unfamiliar_items,
    )
    monkeypatch.setattr(
        unfamiliar_items_service.unfamiliar_items_pipeline,
        "sort_unfamiliar_items",
        _sort_unfamiliar_items,
    )

    result = await unfamiliar_items_service.fetch_unfamiliar_items(
        db=object(),
        user_id="u1",
        limit=10,
        offset=0,
        item_type="all",
        sort="recent",
        q=None,
    )

    assert isinstance(result, UnfamiliarItemsResponse)
    assert result.total == 1
    assert result.items[0].text == "run"
    assert [entry[0] for entry in calls] == [
        "get_version",
        "namespaced",
        "get",
        "collect",
        "finalize",
        "sort",
        "set",
    ]
    assert calls[-1] == ("set", "cache:key", 300)
