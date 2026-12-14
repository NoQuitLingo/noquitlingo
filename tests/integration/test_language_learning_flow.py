"""Run against both the release and scripts/check-learning-languages.py's isolated build."""

from uuid import uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.language_core import LANGUAGE_NAMES
from app.models.orm import ReadingReviewTarget, VocabLearningLog
from tests.review_test_factory import readable_review_source


@pytest.fixture
async def db_session(db_session):
    # Duplicate and rejected HTTP commands roll back their request transaction.
    # Keep the parent fixture's isolation transaction outside that boundary.
    async with AsyncSession(
        bind=db_session.bind,
        join_transaction_mode="create_savepoint",
        expire_on_commit=False,
        autoflush=False,
    ) as requests:
        yield requests


@pytest.mark.integration
@pytest.mark.asyncio
async def test_material_to_offline_lookup_mastery_and_highlights(client, db_session):
    samples = {
        "en": ("pan", "The pan is hot."),
        "es": ("pan", "El pan está caliente."),
        "fr": ("café", "Voici un café."),
        "ja": ("東京", "今日東京に行く。"),
    }
    for language, (word, sentence) in samples.items():
        target = f"epub:book-{language}:0"
        _, item, _ = await readable_review_source(db_session, source_id=target)
        item.detail_json = {**item.detail_json, "content_language": language}
        await db_session.commit()
        value = {
            "source_type": "epub",
            "source_id": target,
            "sentence_index": 0,
            "context_sentence": sentence,
            "learning_language": language,
            "content_language": language,
            "item_type": "word",
            "word": word,
        }
        prepared = await client.get(f"/api/learning/local/prepare/study/{target}")
        if language not in LANGUAGE_NAMES:
            assert prepared.status_code == 422
            # Neither an explicit disabled language nor a forged English default
            # may create a fact for this indexed publication.
            direct = {
                **value,
                "operation_id": str(uuid4()),
                "content_revision": "a" * 64,
            }
            assert (
                await client.post("/api/vocabulary/log", json=direct)
            ).status_code == 422
            forged = {**direct, "learning_language": "en", "content_language": "und"}
            assert (
                await client.post("/api/vocabulary/log", json=forged)
            ).status_code == 409
            continue

        assert prepared.status_code == 200, prepared.text
        snapshot = prepared.json()
        assert snapshot["learning_language"] == language
        payload = {
            "operation_id": str(uuid4()),
            **{
                key: snapshot[key]
                for key in (
                    "protocol_version",
                    "learning_language",
                    "domain",
                    "target",
                    "content_revision",
                    "basis",
                )
            },
            "command": {"type": "reading.lookup", "value": value},
        }
        route = "/api/learning/local/evidence"
        accepted = await client.post(route, json=payload)
        assert accepted.status_code == 200, accepted.text
        assert (await client.post(route, json=payload)).json() == accepted.json()
        altered = {**value, "word": word + "s"}
        conflict = await client.post(
            route,
            json={**payload, "command": {"type": "reading.lookup", "value": altered}},
        )
        assert conflict.status_code == 409

    logs = (await db_session.scalars(select(VocabLearningLog))).all()
    assert sorted(
        (row.learning_language, row.word, row.lookup_count) for row in logs
    ) == sorted((lang, samples[lang][0], 1) for lang in LANGUAGE_NAMES)
    targets = (await db_session.scalars(select(ReadingReviewTarget))).all()
    assert {row.learning_language for row in targets} == set(LANGUAGE_NAMES)
    assert len({row.schedule_id for row in targets}) == len(LANGUAGE_NAMES)
    mastery = await client.put(
        "/api/vocabulary/mastery",
        json={
            "learning_language": "en",
            "item_type": "word",
            "text": "Pan",
            "mastered": True,
        },
    )
    assert mastery.status_code == 200, mastery.text
    for language in LANGUAGE_NAMES:
        params = {"learning_language": language}
        response = await client.get("/api/learning/highlight-state", params=params)
        assert response.status_code == 200, response.text
        state = response.json()
        assert state["learning_language"] == language
        assert state["mastered"]["words"] == (["pan"] if language == "en" else [])
        word, sentence = samples[language]
        if language != "en":
            assert word in state["unfamiliar"]["words"]
        contexts = await client.get(
            "/api/vocabulary/contexts",
            params={**params, "item_type": "word", "word": word},
        )
        assert contexts.status_code == 200, contexts.text
        assert [row["context_sentence"] for row in contexts.json()] == [sentence]
