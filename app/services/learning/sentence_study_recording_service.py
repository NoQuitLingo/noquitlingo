from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.learning.sentence_study_schemas import RecordRequest
from app.models.orm import ReviewItem, SentenceLearningRecord
from app.services.core.cache_service import cache_service
from app.services.learning.progress_cursor_service import (
    build_sentence_progress_locator,
    upsert_progress_cursor,
)


async def record_learning_command(
    *,
    db: AsyncSession,
    user_id: str,
    req: RecordRequest,
    diagnosis_service,
):
    unique_word_clicks = list(dict.fromkeys(req.word_clicks))
    unique_phrase_clicks = list(dict.fromkeys(req.phrase_clicks))

    record = SentenceLearningRecord(
        user_id=user_id,
        source_type=req.source_type,
        source_id=req.source_id,
        sentence_index=req.sentence_index,
        sentence_text=req.sentence_text,
        initial_response=req.initial_response,
        unclear_choice=req.unclear_choice,
        simplified_response=req.simplified_response,
        word_clicks=unique_word_clicks,
        phrase_clicks=unique_phrase_clicks,
        dwell_time_ms=req.dwell_time_ms,
        word_count=req.word_count,
        interaction_log=req.interaction_events or [],
    )

    diagnosis_result = await diagnosis_service.perform_deep_diagnosis(
        db=db,
        user_id=user_id,
        initial=req.initial_response,
        choice=req.unclear_choice,
        simplified=req.simplified_response,
        word_clicks=unique_word_clicks,
        phrase_clicks=unique_phrase_clicks,
        interactions=req.interaction_events or [],
        dwell_ms=req.dwell_time_ms,
        word_count=req.word_count,
        max_simplify_stage=req.max_simplify_stage,
    )

    record.diagnosed_gap_type = diagnosis_result["gap_type"]
    record.diagnosed_patterns = diagnosis_result["patterns"]
    record.confidence = diagnosis_result["confidence"]

    if diagnosis_result["gap_type"] is not None:
        record.scheduled_review = (
            utc_now()
            + diagnosis_service.calculate_review_interval(
                0, diagnosis_result["gap_type"]
            )
        )
        record.review_count = 0

    db.add(record)

    await diagnosis_service.update_user_profile_deep(
        db,
        user_id,
        diagnosis_result,
        unique_word_clicks,
    )

    should_create_review = req.initial_response == "unclear" or (
        req.initial_response == "clear" and (unique_word_clicks or unique_phrase_clicks)
    )

    review_item_id = None
    if should_create_review and req.sentence_text:
        existing_review = await db.execute(
            select(ReviewItem)
            .where(ReviewItem.user_id == user_id)
            .where(ReviewItem.source_id == req.source_id)
            .where(ReviewItem.sentence_index == req.sentence_index)
        )
        existing = existing_review.scalar_one_or_none()

        if existing:
            current_items = set(existing.highlighted_items or [])
            current_items.update(unique_word_clicks)
            current_items.update(unique_phrase_clicks)
            existing.highlighted_items = list(current_items)
            review_item_id = existing.id
        else:
            highlighted = list(set(unique_word_clicks + unique_phrase_clicks))
            review_item = ReviewItem(
                user_id=user_id,
                source_id=req.source_id,
                sentence_index=req.sentence_index,
                sentence_text=req.sentence_text,
                highlighted_items=highlighted,
                difficulty_type=diagnosis_result.get("gap_type")
                or req.unclear_choice
                or "vocabulary",
                easiness_factor=2.5,
                interval_days=1.0,
                repetition=0,
                next_review_at=utc_now(),
            )
            db.add(review_item)
            await db.flush()
            review_item_id = review_item.id

    if req.source_type == "epub":
        await upsert_progress_cursor(
            db,
            user_id=user_id,
            source_type="epub",
            content_id=req.source_id,
            track_index=0,
            position_seconds=float(max(req.sentence_index + 1, 0)),
            duration_seconds=None,
            is_finished=None,
            last_mode="sentence_study",
            locator=build_sentence_progress_locator(req.source_id, req.sentence_index),
            keep_max_position=True,
        )

    await db.commit()
    await cache_service.bump_version("vocab", user_id)
    await cache_service.bump_version("review", user_id)
    await cache_service.bump_version("content", user_id)
    await db.refresh(record)

    return {
        "status": "ok",
        "record_id": record.id,
        "diagnosed_gap": diagnosis_result["gap_type"],
        "confidence": diagnosis_result["confidence"],
        "patterns": diagnosis_result["patterns"],
        "review_item_id": review_item_id,
    }
