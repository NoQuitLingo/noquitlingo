from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.learning.sentence_study_schemas import RecordRequest
from app.models.orm import SentenceLearningRecord
from app.services.core.cache_invalidation import invalidate_vocab_review_content
from app.services.learning import review_command_service
from app.services.learning.lexical_item import canonicalize_unique_lexical_items


async def record_learning_command(
    *,
    db: AsyncSession,
    user_id: str,
    req: RecordRequest,
    diagnosis_service,
):
    clicked_identities = canonicalize_unique_lexical_items(
        [*(req.word_clicks or []), *(req.phrase_clicks or [])]
    )
    unique_word_clicks = [
        identity.canonical_text
        for identity in clicked_identities
        if identity.item_type == "word"
    ]
    unique_phrase_clicks = [
        identity.canonical_text
        for identity in clicked_identities
        if identity.item_type == "phrase"
    ]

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
        enrollment_reasons = []
        if unique_word_clicks or unique_phrase_clicks:
            enrollment_reasons.append("lookup")
        if req.initial_response == "unclear":
            enrollment_reasons.append("sentence_unclear")

        review_item = await review_command_service.upsert_review_item_command(
            db=db,
            user_id=user_id,
            source_id=req.source_id,
            sentence_index=req.sentence_index,
            sentence_text=req.sentence_text,
            highlighted_items=[*unique_word_clicks, *unique_phrase_clicks],
            difficulty_type=diagnosis_result.get("gap_type")
            or req.unclear_choice
            or "vocabulary",
            enrollment_reasons=enrollment_reasons,
            next_review_at=utc_now(),
        )
        review_item_id = review_item.id

    await db.commit()
    await invalidate_vocab_review_content(user_id)
    await db.refresh(record)

    return {
        "status": "ok",
        "record_id": record.id,
        "diagnosed_gap": diagnosis_result["gap_type"],
        "confidence": diagnosis_result["confidence"],
        "patterns": diagnosis_result["patterns"],
        "review_item_id": review_item_id,
    }
