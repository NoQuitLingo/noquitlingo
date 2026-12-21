from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.db.upsert import with_for_update_if_supported
from app.language_core import count_words
from app.models.learning.sentence_study_schemas import (
    RecordRequest,
    SentenceReviewEvidenceRequest,
)
from app.models.orm import (
    ContentSource,
    SentenceLearningRecord,
    SourceItem,
    SourceItemUnit,
)
from app.services.core.cache_invalidation import invalidate_vocab_review_content
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)
from app.services.learning import review_command_service
from app.services.learning.lexical_item import canonicalize_unique_lexical_items
from app.services.learning.sentence_study_projection import study_projection
from app.services.learning.source_admission import (
    accessible_learning_source_clauses,
    check_source_language,
    learning_source_language,
)


async def record_review_evidence_command(
    *,
    db: AsyncSession,
    user_id: str,
    req: SentenceReviewEvidenceRequest,
    enrolled_at: datetime | None = None,
    commit: bool = True,
):
    """Persist a qualifying Sentence Study event before later UI work continues."""
    try:
        item = await review_command_service.enroll_sentence_review_item(
            db=db,
            user_id=user_id,
            learning_language=req.learning_language,
            source_id=req.source_id,
            sentence_index=req.sentence_index,
            sentence_text=req.sentence_text,
            highlighted_items=req.highlighted_items,
            difficulty_type=req.difficulty_type,
            enrollment_reasons=[req.reason],
            enrolled_at=enrolled_at or utc_now(),
        )
        response = {
            "id": item.id,
            "due_at": item.schedule.due_at,
            "learning_language": req.learning_language,
        }
        await record_desktop_local_mutation_if_enabled(
            db,
            user_id=user_id,
            mutation_class="append_only_event",
            domain="learning",
            entity_type="reading_review_target",
            entity_id=str(item.id),
            operation="enroll_evidence",
            payload={
                "request": req.model_dump(mode="json"),
                "response": response,
            },
            commit=False,
        )
        if commit:
            await db.commit()
        else:
            await db.flush()
    except Exception:
        if commit:
            await db.rollback()
        raise

    if commit:
        await invalidate_vocab_review_content(user_id)
    return response


async def record_learning_command(
    *,
    db: AsyncSession,
    user_id: str,
    req: RecordRequest,
    diagnosis_service,
    commit: bool = True,
):
    try:
        # Retained commands already checked and locked their source at admission.
        # Direct records without review enrollment still need the same language fence.
        if commit:
            source = (
                select(learning_source_language())
                .select_from(SourceItemUnit)
                .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
                .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
                .where(
                    SourceItemUnit.source_id == req.source_id,
                    *accessible_learning_source_clauses(user_id),
                )
            )
            content_language = await db.scalar(
                with_for_update_if_supported(source, db, of=SourceItem)
            )
            check_source_language(content_language, req.learning_language)
        word_count = (
            count_words(req.sentence_text, req.learning_language)
            if req.sentence_text
            else req.word_count
        )
        clicked_identities = canonicalize_unique_lexical_items(
            [*(req.word_clicks or []), *(req.phrase_clicks or [])],
            req.learning_language,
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
            learning_language=req.learning_language,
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
            word_count=word_count,
            interaction_log=req.interaction_events or [],
        )

        diagnosis_result = await diagnosis_service.perform_deep_diagnosis(
            db=db,
            user_id=user_id,
            learning_language=req.learning_language,
            initial=req.initial_response,
            choice=req.unclear_choice,
            simplified=req.simplified_response,
            word_clicks=unique_word_clicks,
            phrase_clicks=unique_phrase_clicks,
            interactions=req.interaction_events or [],
            dwell_ms=req.dwell_time_ms,
            word_count=word_count,
            max_simplify_stage=req.max_simplify_stage,
        )

        record.diagnosed_gap_type = diagnosis_result["gap_type"]
        record.diagnosed_patterns = diagnosis_result["patterns"]
        record.confidence = diagnosis_result["confidence"]
        db.add(record)

        await diagnosis_service.update_user_profile_deep(
            db,
            user_id,
            diagnosis_result,
            unique_word_clicks,
            learning_language=req.learning_language,
        )

        should_create_review = req.initial_response == "unclear" or (
            req.initial_response == "clear"
            and (unique_word_clicks or unique_phrase_clicks)
        )

        review_item_id = None
        if should_create_review and req.sentence_text:
            enrollment_reasons = []
            if unique_word_clicks or unique_phrase_clicks:
                enrollment_reasons.append("lookup")
            if req.initial_response == "unclear":
                enrollment_reasons.append("sentence_unclear")

            review_item = await review_command_service.enroll_sentence_review_item(
                db=db,
                user_id=user_id,
                learning_language=req.learning_language,
                source_id=req.source_id,
                sentence_index=req.sentence_index,
                sentence_text=req.sentence_text,
                highlighted_items=[*unique_word_clicks, *unique_phrase_clicks],
                difficulty_type=diagnosis_result.get("gap_type")
                or req.unclear_choice
                or "vocabulary",
                enrollment_reasons=enrollment_reasons,
                enrolled_at=utc_now(),
            )
            review_item_id = review_item.id

        await db.flush()
        progress, _, _, _ = await study_projection(
            db, user_id, req.source_id, req.learning_language
        )
        result = {
            "status": "ok",
            "learning_language": req.learning_language,
            "progress": progress,
            "record_id": record.id,
            "diagnosed_gap": diagnosis_result["gap_type"],
            "confidence": diagnosis_result["confidence"],
            "patterns": diagnosis_result["patterns"],
            "review_item_id": review_item_id,
        }
        await record_desktop_local_mutation_if_enabled(
            db,
            user_id=user_id,
            mutation_class="append_only_event",
            domain="learning",
            entity_type="sentence_study_record",
            entity_id=f"{req.learning_language}:{req.source_id}:{req.sentence_index}",
            operation="record",
            payload={
                "request": req.model_dump(mode="json"),
                "response": result,
            },
            commit=False,
        )
        if commit:
            await db.commit()
        else:
            await db.flush()
    except Exception:
        if commit:
            await db.rollback()
        raise

    if commit:
        await invalidate_vocab_review_content(user_id)
        await db.refresh(record)
    return result
