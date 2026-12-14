from datetime import datetime, timezone

import pytest

from app.models.learning.highlight_state_schemas import HighlightEntries
from app.models.orm import (
    SentenceLearningRecord,
    UserMasteredLexicalItem,
    VocabLearningLog,
)
from app.services.learning import highlight_state_service as module
from tests.review_test_factory import sentence_review_item


@pytest.mark.asyncio
async def test_highlight_snapshot_is_cached_by_highlight_version(monkeypatch):
    calls = []

    class FakeCache:
        async def get_version(self, domain, user_id):
            calls.append(("version", domain, user_id))
            return 3

        def namespaced(self, *parts):
            return ":".join(parts)

        async def get(self, key):
            calls.append(("get", key))
            return None

        async def set(self, key, value, ttl_seconds):
            calls.append(("set", key, ttl_seconds, value["revision"]))

    async def active_entries(_db, _user_id, _learning_language):
        calls.append(("wordbook",))
        return ["book"], ["take care"]

    async def collect(_db, _user_id, _learning_language):
        calls.append(("collect",))
        return {"learn"}, {"figure out"}, {"known"}, set()

    monkeypatch.setattr(module, "cache_service", FakeCache())
    monkeypatch.setattr(
        module.wordbook_settings_service, "get_active_entries", active_entries
    )
    monkeypatch.setattr(module, "_collect_unfamiliar_and_mastered", collect)
    monkeypatch.setattr(
        module, "utc_now", lambda: datetime(2026, 7, 14, tzinfo=timezone.utc)
    )

    snapshot = await module.HighlightStateService().get_snapshot(object(), "u1", "en")

    assert snapshot.schema_version == 3
    assert snapshot.learning_language == "en"
    assert snapshot.revision.startswith("v3:sha256:")
    assert snapshot.wordbook == HighlightEntries(words=["book"], phrases=["take care"])
    assert snapshot.unfamiliar == HighlightEntries(
        words=["learn"], phrases=["figure out"]
    )
    assert snapshot.mastered == HighlightEntries(words=["known"], phrases=[])
    assert calls[-1][0] == "set"
    assert calls[-1][2] == 300


@pytest.mark.asyncio
async def test_highlight_snapshot_projects_mastered_and_unfamiliar_out_of_wordbook(
    monkeypatch,
):
    class FakeCache:
        async def get_version(self, _domain, _user_id):
            return 0

        def namespaced(self, *parts):
            return ":".join(parts)

        async def get(self, _key):
            return None

        async def set(self, _key, _value, ttl_seconds):
            _ = ttl_seconds
            return None

    async def active_entries(_db, _user_id, _learning_language):
        return (
            ["BookOnly", "MasteredWord", "UnfamiliarWord"],
            ["Book Phrase", "Mastered Phrase", "Unfamiliar Phrase"],
        )

    async def collect(_db, _user_id, _learning_language):
        return (
            {"unfamiliarword"},
            {"unfamiliar phrase"},
            {"masteredword"},
            {"mastered phrase"},
        )

    monkeypatch.setattr(module, "cache_service", FakeCache())
    monkeypatch.setattr(
        module.wordbook_settings_service, "get_active_entries", active_entries
    )
    monkeypatch.setattr(module, "_collect_unfamiliar_and_mastered", collect)

    snapshot = await module.HighlightStateService().get_snapshot(object(), "u1", "en")

    assert snapshot.wordbook == HighlightEntries(
        words=["bookonly"],
        phrases=["book phrase"],
    )
    assert snapshot.unfamiliar == HighlightEntries(
        words=["unfamiliarword"],
        phrases=["unfamiliar phrase"],
    )
    assert snapshot.mastered == HighlightEntries(
        words=["masteredword"],
        phrases=["mastered phrase"],
    )


def test_empty_highlight_revisions_are_language_scoped():
    empty = HighlightEntries(words=[], phrases=[])
    groups = dict(wordbook=empty, unfamiliar=empty, mastered=empty)
    assert module._revision_payload(
        learning_language="es", **groups
    ) != module._revision_payload(learning_language="en", **groups)


def test_highlight_state_etag_uses_v3_namespace():
    assert module.highlight_state_etag("v3:sha256:abc") == 'W/"highlight-state-v3-abc"'


@pytest.mark.asyncio
async def test_highlight_collector_reads_all_batches_and_isolates_user(
    db_session, monkeypatch
):
    monkeypatch.setattr(module, "HIGHLIGHT_STATE_BATCH_SIZE", 1)
    db_session.add_all(
        [
            SentenceLearningRecord(
                user_id="u1",
                source_type="podcast",
                source_id="podcast:1",
                sentence_index=0,
                initial_response="clear",
                word_clicks=["Apple"],
                phrase_clicks=["Take  Care"],
            ),
            SentenceLearningRecord(
                user_id="u1",
                source_type="podcast",
                source_id="podcast:1",
                sentence_index=1,
                initial_response="clear",
                word_clicks=["Second"],
                phrase_clicks=[],
            ),
            SentenceLearningRecord(
                user_id="u2",
                source_type="podcast",
                source_id="podcast:2",
                sentence_index=0,
                initial_response="clear",
                word_clicks=["private"],
                phrase_clicks=[],
            ),
            VocabLearningLog(
                user_id="u1",
                learning_language="es",
                word="otro",
                item_type="word",
                canonical_text="otro",
                lookup_key="otra",
                source_type="podcast",
            ),
            VocabLearningLog(
                user_id="u1",
                word="Lookup",
                lookup_key="highlight-lookup",
                source_type="podcast",
            ),
            sentence_review_item(
                user_id="u1",
                source_id="podcast:1",
                sentence_index=3,
                sentence_text="Review phrase",
                highlighted_items=["Figure Out"],
                enrollment_reasons=["lookup"],
            ),
            UserMasteredLexicalItem(
                user_id="u1",
                item_type="word",
                canonical_text="known",
            ),
        ]
    )
    await db_session.commit()

    (
        words,
        phrases,
        mastered_words,
        mastered_phrases,
    ) = await module._collect_unfamiliar_and_mastered(db_session, "u1", "en")

    assert words == {"apple", "second", "lookup"}
    assert phrases == {"take care", "figure out"}
    assert mastered_words == {"known"}
    assert mastered_phrases == set()
