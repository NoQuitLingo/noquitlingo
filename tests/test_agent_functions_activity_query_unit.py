from __future__ import annotations

from unittest.mock import AsyncMock

import pytest

from app.services.ai_tools import agent_functions


@pytest.mark.asyncio
async def test_get_user_activity_timeline_returns_factual_payload(monkeypatch):
    fake_service = AsyncMock()
    fake_service.get_timeline_summary = AsyncMock(
        return_value={
            "days": 7,
            "total_events": 3,
            "module_counts": {"reading": 2, "podcast": 1},
            "recent_events": [
                {
                    "event_name": "reading_word_click",
                    "module": "reading",
                    "action": "click",
                }
            ],
        }
    )
    monkeypatch.setattr(agent_functions, "user_activity_query_service", fake_service)

    result = await agent_functions.get_user_activity_timeline(
        {"current_user_id": "u1", "user_id": "u1", "days": 7},
        websocket=None,
    )

    assert result["status"] == "ok"
    assert "recommend" not in str(result).lower()
    assert result["timeline"]["total_events"] == 3


@pytest.mark.asyncio
async def test_lookup_word_uses_dictionary_query_service(monkeypatch):
    fake_service = AsyncMock()
    fake_service.lookup_collins = AsyncMock(
        return_value={
            "word": "mucus",
            "found": True,
            "entry": {"senses": [{"definition": "sticky liquid"}]},
        }
    )
    fake_service.lookup_ldoce = AsyncMock(
        return_value={"word": "mucus", "found": False, "entries": []}
    )
    monkeypatch.setattr(agent_functions, "dictionary_query_service", fake_service)

    result = await agent_functions.lookup_word({"word": "mucus"}, websocket=None)

    assert result["found"] is True
    assert fake_service.lookup_collins.await_count == 1
    assert fake_service.lookup_ldoce.await_count == 1
