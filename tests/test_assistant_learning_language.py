"""The model may request an action, but may not choose another learning identity."""

from unittest.mock import AsyncMock

import pytest
from pydantic import ValidationError

from app.models import assistant as m
from app.services.assistant.provider import Requested
from app.services.assistant.session import Conversation, confirms


@pytest.mark.asyncio
async def test_word_actions_require_a_current_eligible_snapshot():
    start = m.Start(
        type="session.start",
        protocol_version=2,
        generation=1,
        session_id="s",
        event_id="start",
        provider="gemini",
        model_id="gemini-4-live",
        platform="web",
        capabilities=[m.Capability(name="save_word", version=1)],
        permission="allow_google_live_for_session",
        resume=False,
    )
    provider = AsyncMock()
    session = Conversation("u", start, provider, server_executor=AsyncMock())
    session.socket = AsyncMock()
    session.attached.set()
    snapshot = m.Snapshot(
        revision=1,
        observed_ms=1,
        scene="listening",
        sentence="Don't stop.",
        selection=None,
        player=None,
        source_id="lesson",
        timezone="UTC",
        actions=["save_word"],
        learning_language="en",
    )
    assert "save_word" not in session.tools
    await session.receive(
        m.Context(**session.envelope(), type="context.update", snapshot=snapshot)
    )
    assert "save_word" in session.tools
    shared = provider.append_context.await_args.args[0]
    assert shared.learning_language == "en" and shared.sentence is None
    await session.request(
        Requested(
            "stale",
            "save_word",
            {
                "learning_language": "en",
                "source_id": "old",
                "word": "stop",
            },
        )
    )
    await session.by_provider["stale"].task
    assert provider.submit.await_args.args[1].code == "target_changed"
    await session.request(
        Requested(
            "phrase",
            "save_word",
            {
                "learning_language": "en",
                "source_id": "lesson",
                "word": "don't stop",
            },
        )
    )
    assert provider.submit.await_args.args[1].code == "invalid_arguments"
    session.socket.send_json.assert_not_awaited()

    unsupported = snapshot.model_copy(update={"revision": 2, "learning_language": None})
    await session.receive(
        m.Context(**session.envelope(), type="context.update", snapshot=unsupported)
    )
    assert "save_word" not in session.tools


def test_word_receipt_matches_normalized_text_and_requires_a_language():
    action = m.WordCommand(
        name="save_word", source_id="lesson", word="Don’t", learning_language="en"
    )
    receipt = dict(name="save_word", source_id="lesson", word="don't", sentence_index=0)
    with pytest.raises(ValidationError):
        m.SavedWord(**receipt)
    result = m.Success(
        status="succeeded", data=m.SavedWord(**receipt, learning_language="en")
    )
    assert confirms(action, result)
