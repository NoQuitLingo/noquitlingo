from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import func, select

from app.models.orm import (
    ReviewSchedule,
    SentenceReviewItem,
    UserMasteredLexicalItem,
)
from app.services.learning.review_command_service import (
    SentenceReviewHelpGateError,
    complete_sentence_review_command,
    correct_sentence_review_command,
    enroll_sentence_review_item,
    map_sentence_action_to_rating,
)
from app.services.learning.review_scheduling_service import TransitionNotLatestError
from tests.review_test_factory import readable_review_source, sentence_review_item


@pytest.mark.parametrize(
    ("action", "rating"),
    [
        ("forgot", "Again"),
        ("remembered", "Good"),
        ("easy", "Easy"),
    ],
)
def test_sentence_review_maps_product_actions_to_semantic_ratings(
    action: str,
    rating: str,
):
    assert map_sentence_action_to_rating(action) == rating


def test_sentence_review_rejects_actions_outside_its_public_contract():
    with pytest.raises(ValueError, match="Unsupported Sentence Review action"):
        map_sentence_action_to_rating("hard")


@pytest.mark.asyncio
async def test_sentence_enrollment_owns_a_schedule_per_distinct_target(db_session):
    enrolled_at = datetime(2026, 8, 10, 12, 30, tzinfo=UTC)
    await readable_review_source(db_session, source_id="epub:book:1", user_id="u1")

    first = await enroll_sentence_review_item(
        learning_language="en",
        db=db_session,
        user_id="u1",
        source_id="epub:book:1",
        sentence_index=4,
        sentence_text="A sentence to review.",
        highlighted_items=["sentence"],
        difficulty_type="vocabulary",
        enrollment_reasons=["lookup"],
        enrolled_at=enrolled_at,
    )
    first_due_at = first.schedule.due_at
    second = await enroll_sentence_review_item(
        learning_language="en",
        db=db_session,
        user_id="u1",
        source_id="epub:book:1",
        sentence_index=4,
        sentence_text="A sentence to review.",
        highlighted_items=["review", "Sentence"],
        difficulty_type="meaning",
        enrollment_reasons=["sentence_unclear"],
        enrolled_at=enrolled_at + timedelta(days=5),
    )

    schedule_count = await db_session.scalar(
        select(func.count()).select_from(ReviewSchedule)
    )

    targets = {(target.kind, target.lexical_key): target for target in second.targets}
    assert set(targets) == {("word", "sentence"), ("word", "review"), ("sentence", "")}
    assert targets[("word", "sentence")].id == first.id
    assert first.schedule.due_at == first_due_at == enrolled_at + timedelta(hours=24)
    assert (
        len({target.schedule_id for target in targets.values()}) == schedule_count == 3
    )
    assert (
        await db_session.scalar(select(func.count()).select_from(SentenceReviewItem))
        == 0
    )


@pytest.mark.asyncio
async def test_sentence_enrollment_keeps_mastered_lexical_target_paused(db_session):
    await readable_review_source(
        db_session, source_id="epub:book:mastery", user_id="u1"
    )
    db_session.add(
        UserMasteredLexicalItem(
            user_id="u1",
            item_type="word",
            canonical_text="known",
        )
    )
    await db_session.flush()

    item = await enroll_sentence_review_item(
        learning_language="en",
        db=db_session,
        user_id="u1",
        source_id="epub:book:mastery",
        sentence_index=2,
        sentence_text="Known and fresh.",
        highlighted_items=["KNOWN", "fresh"],
        difficulty_type="vocabulary",
        enrollment_reasons=["lookup"],
        enrolled_at=datetime(2026, 8, 10, 12, 30, tzinfo=UTC),
    )

    schedules = {
        target.lexical_key: await db_session.get(ReviewSchedule, target.schedule_id)
        for target in item.targets
    }
    assert {key: schedule.status for key, schedule in schedules.items()} == {
        "fresh": "active",
        "known": "paused",
    }


@pytest.mark.asyncio
async def test_sentence_enrollment_rejects_synthetic_negative_locator(db_session):
    with pytest.raises(ValueError, match="sentence_index must be non-negative"):
        await enroll_sentence_review_item(
            learning_language="en",
            db=db_session,
            user_id="u1",
            source_id="manual:synthetic",
            sentence_index=-1,
            sentence_text="A word lookup is not a sentence locator.",
            highlighted_items=["lookup"],
            difficulty_type="vocabulary",
            enrollment_reasons=["lookup"],
            enrolled_at=datetime(2026, 8, 10, 12, 30, tzinfo=UTC),
        )


@pytest.mark.asyncio
async def test_formal_sentence_answer_and_immediate_correction_share_one_transition(
    db_session,
):
    enrolled_at = datetime(2026, 8, 10, 12, 30, tzinfo=UTC)
    # Completion/correction commands for retained legacy items are no
    # longer public routes. Ordinary enrollment creates UUID targets.
    item = sentence_review_item(
        user_id="u1",
        source_id="epub:book:2",
        sentence_index=8,
        sentence_text="Another sentence.",
        enrolled_at=enrolled_at,
    )
    db_session.add(item)
    await db_session.commit()

    answered = await complete_sentence_review_command(
        db=db_session,
        user_id="u1",
        item_id=item.id,
        action="remembered",
        answered_at=enrolled_at + timedelta(hours=24),
    )
    corrected = await correct_sentence_review_command(
        db=db_session,
        user_id="u1",
        item_id=item.id,
        transition_id=answered.transition.id,
        action="easy",
        corrected_at=enrolled_at + timedelta(hours=24, seconds=5),
    )

    transition_count = await db_session.scalar(
        select(func.count()).select_from(type(answered.transition))
    )
    assert answered.transition.id == corrected.transition.id
    assert corrected.transition.rating == "Easy"
    assert transition_count == 1


@pytest.mark.asyncio
async def test_forgotten_answer_cannot_be_upgraded_by_immediate_correction(db_session):
    enrolled_at = datetime(2026, 8, 10, 12, 30, tzinfo=UTC)
    item = sentence_review_item(
        user_id="u1",
        source_id="epub:book:help-gate",
        sentence_index=3,
        sentence_text="The answer has been revealed.",
        enrolled_at=enrolled_at,
    )
    db_session.add(item)
    await db_session.commit()
    answered = await complete_sentence_review_command(
        db=db_session,
        user_id="u1",
        item_id=item.id,
        action="forgot",
        answered_at=enrolled_at + timedelta(hours=24),
    )

    with pytest.raises(SentenceReviewHelpGateError):
        await correct_sentence_review_command(
            db=db_session,
            user_id="u1",
            item_id=item.id,
            transition_id=answered.transition.id,
            action="remembered",
            corrected_at=enrolled_at + timedelta(hours=24, seconds=5),
        )


@pytest.mark.asyncio
async def test_only_latest_sentence_answer_can_be_corrected(db_session):
    enrolled_at = datetime(2026, 8, 10, 12, 30, tzinfo=UTC)
    item = sentence_review_item(
        user_id="u1",
        source_id="epub:book:stale-correction",
        sentence_index=6,
        sentence_text="Only the current card answer is editable.",
        enrolled_at=enrolled_at,
    )
    db_session.add(item)
    await db_session.commit()
    first = await complete_sentence_review_command(
        db=db_session,
        user_id="u1",
        item_id=item.id,
        action="remembered",
        answered_at=enrolled_at + timedelta(hours=24),
    )
    await complete_sentence_review_command(
        db=db_session,
        user_id="u1",
        item_id=item.id,
        action="remembered",
        answered_at=first.schedule.due_at,
    )

    with pytest.raises(TransitionNotLatestError):
        await correct_sentence_review_command(
            db=db_session,
            user_id="u1",
            item_id=item.id,
            transition_id=first.transition.id,
            action="easy",
            corrected_at=first.schedule.due_at + timedelta(seconds=5),
        )
