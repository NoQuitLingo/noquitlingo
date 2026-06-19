from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.api.routers.content_interfaces import source_shelf
from app.models.content.source_subscription_schemas import (
    LearningMode,
    OpenItemRequest,
    PrepareModeRequest,
)
from app.services.content.podcast import podcast_transcription_service


@pytest.mark.asyncio
async def test_prepare_mode_maps_transcription_capacity_to_429(monkeypatch):
    async def fake_get_item(*args, **kwargs):
        _ = (args, kwargs)
        return SimpleNamespace(id=1)

    async def fake_prepare_mode(*args, **kwargs):
        _ = (args, kwargs)
        raise podcast_transcription_service.TranscriptionCapacityExceededError(
            "Transcription capacity is full"
        )

    monkeypatch.setattr(
        source_shelf.source_subscription_service,
        "get_source_item_for_user_or_raise",
        fake_get_item,
    )
    monkeypatch.setattr(
        source_shelf.source_subscription_service,
        "prepare_mode_for_item",
        fake_prepare_mode,
    )

    with pytest.raises(HTTPException) as exc:
        await source_shelf.prepare_mode(
            1,
            PrepareModeRequest(mode=LearningMode.PODCAST_INTENSIVE),
            user_id="u1",
            db=object(),
        )

    assert exc.value.status_code == 429
    assert "capacity" in str(exc.value.detail).lower()


@pytest.mark.asyncio
async def test_open_item_maps_transcription_capacity_to_429(monkeypatch):
    item = SimpleNamespace(id=1, item_type="podcast", capabilities_json={})

    async def fake_get_item(*args, **kwargs):
        _ = (args, kwargs)
        return item

    def fake_parse_capabilities(_capabilities):
        return {
            LearningMode.PODCAST_INTENSIVE: source_shelf.source_subscription_service.ModeCapabilityState.DERIVABLE,
        }

    async def fake_prepare_mode(*args, **kwargs):
        _ = (args, kwargs)
        raise podcast_transcription_service.TranscriptionCapacityExceededError(
            "Transcription capacity is full"
        )

    monkeypatch.setattr(
        source_shelf.source_subscription_service,
        "get_source_item_for_user_or_raise",
        fake_get_item,
    )
    monkeypatch.setattr(
        source_shelf.source_subscription_service,
        "parse_mode_capabilities",
        fake_parse_capabilities,
    )
    monkeypatch.setattr(
        source_shelf.source_subscription_service,
        "prepare_mode_for_item",
        fake_prepare_mode,
    )

    with pytest.raises(HTTPException) as exc:
        await source_shelf.open_item(
            1,
            OpenItemRequest(mode=LearningMode.PODCAST_INTENSIVE),
            user_id="u1",
            db=object(),
        )

    assert exc.value.status_code == 429
    assert "capacity" in str(exc.value.detail).lower()
