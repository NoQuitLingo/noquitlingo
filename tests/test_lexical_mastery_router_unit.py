from datetime import timedelta

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select

from app.api.routers.learning import lexical_mastery as router
from app.core.datetime_utils import utc_now
from app.models.learning.lexical_mastery_schemas import LexicalMasteryRequest
from app.models.orm import SentenceReviewItem, UserMasteredLexicalItem
from app.services.learning.lexical_mastery_service import (
    get_mastered_lexical_item_keys,
)
from app.services.learning.review_projection_service import project_review_item
from tests.review_test_factory import sentence_review_item


@pytest.fixture(autouse=True)
def _disable_desktop_mutation(monkeypatch):
    async def _noop(*_args, **_kwargs):
        return None

    monkeypatch.setattr(router, "record_desktop_local_mutation_if_enabled", _noop)


@pytest.mark.asyncio
async def test_mastery_put_canonicalizes_and_is_idempotent(db_session):
    payload = LexicalMasteryRequest(
        learning_language="en",
        item_type="phrase",
        text="  FIGURE\u00a0OUT  ",
        mastered=True,
    )

    first = await router.update_lexical_mastery(payload, "u1", db_session)
    second = await router.update_lexical_mastery(payload, "u1", db_session)

    assert first.model_dump() == {
        "operation_id": None,
        "learning_language": "en",
        "canonical_text": "figure out",
        "item_type": "phrase",
        "mastered": True,
    }
    assert second == first
    row_count = await db_session.scalar(
        select(func.count())
        .select_from(UserMasteredLexicalItem)
        .where(UserMasteredLexicalItem.user_id == "u1")
    )
    assert row_count == 1

    removed = await router.update_lexical_mastery(
        LexicalMasteryRequest(
            learning_language="en",
            item_type="phrase",
            text="figure out",
            mastered=False,
        ),
        "u1",
        db_session,
    )
    assert removed.mastered is False
    assert await get_mastered_lexical_item_keys(db_session, "u1") == set()


@pytest.mark.asyncio
async def test_mastery_is_scoped_per_user(db_session):
    payload = LexicalMasteryRequest(
        learning_language="en", item_type="word", text="Shared", mastered=True
    )

    await router.update_lexical_mastery(payload, "u1", db_session)
    await router.update_lexical_mastery(payload, "u2", db_session)
    await router.update_lexical_mastery(
        LexicalMasteryRequest(
            learning_language="en", item_type="word", text="shared", mastered=False
        ),
        "u1",
        db_session,
    )

    assert await get_mastered_lexical_item_keys(db_session, "u1") == set()
    assert await get_mastered_lexical_item_keys(db_session, "u2") == {
        ("word", "shared")
    }


@pytest.mark.asyncio
async def test_mastery_put_rejects_empty_canonical_text(db_session):
    with pytest.raises(HTTPException) as exc_info:
        await router.update_lexical_mastery(
            LexicalMasteryRequest(
                learning_language="en", item_type="word", text=" \u2003 ", mastered=True
            ),
            "u1",
            db_session,
        )

    assert exc_info.value.status_code == 422


@pytest.mark.asyncio
async def test_mark_known_projects_review_without_deleting_history(db_session):
    review_item = sentence_review_item(
        user_id="u1",
        source_id="epub:book:0",
        sentence_index=3,
        sentence_text="I figured it out.",
        highlighted_items=["Figure Out"],
        enrollment_reasons=["lookup"],
        due_at=utc_now() - timedelta(days=1),
    )
    db_session.add(review_item)
    await db_session.commit()
    review_id = review_item.id

    await router.update_lexical_mastery(
        LexicalMasteryRequest(
            learning_language="en",
            item_type="phrase",
            text="figure\u00a0out",
            mastered=True,
        ),
        "u1",
        db_session,
    )

    persisted = await db_session.get(SentenceReviewItem, review_id)
    assert persisted is not None
    assert persisted.highlighted_items == ["Figure Out"]
    mastered_keys = await get_mastered_lexical_item_keys(db_session, "u1")
    hidden = project_review_item(persisted, mastered_keys)
    assert hidden.highlighted_items == []
    assert hidden.queue_eligible is False

    await router.update_lexical_mastery(
        LexicalMasteryRequest(
            learning_language="en",
            item_type="phrase",
            text="FIGURE OUT",
            mastered=False,
        ),
        "u1",
        db_session,
    )
    visible = project_review_item(
        persisted,
        await get_mastered_lexical_item_keys(db_session, "u1"),
    )
    assert visible.highlighted_items == ["figure out"]
    assert visible.queue_eligible is True
