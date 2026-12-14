"""One progress/highlight projection for online reads and retained learning.

Observations remain append-only. Completion counts distinct sentence indexes and
uses each sentence's latest observation; lookup highlights retain all observations.
"""

from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.models.core.language_schemas import LearningLanguage
from app.models.orm import SentenceLearningRecord


def latest_study_observation_clause():
    """Keep one response per sentence while preserving the selected ORM identity.

    The same predicate works for aggregate catalogs and bounded reader spools;
    historical click queries intentionally do not apply it.
    """
    newer = aliased(SentenceLearningRecord)
    return ~exists(
        select(newer.id)
        .where(
            newer.user_id == SentenceLearningRecord.user_id,
            newer.learning_language == SentenceLearningRecord.learning_language,
            newer.source_id == SentenceLearningRecord.source_id,
            newer.sentence_index == SentenceLearningRecord.sentence_index,
            newer.id > SentenceLearningRecord.id,
        )
        .correlate(SentenceLearningRecord)
    )


async def study_projection(
    db: AsyncSession,
    user_id: str,
    source_id: str,
    learning_language: LearningLanguage,
):
    rows = list(
        (
            await db.scalars(
                select(SentenceLearningRecord)
                .where(
                    SentenceLearningRecord.user_id == user_id,
                    SentenceLearningRecord.learning_language == learning_language,
                    SentenceLearningRecord.source_id == source_id,
                )
                .order_by(
                    SentenceLearningRecord.sentence_index, SentenceLearningRecord.id
                )
            )
        ).all()
    )
    latest = {row.sentence_index: row for row in rows}
    indexes = sorted(latest)
    responses = {str(index): latest[index].initial_response for index in indexes}
    clear = sum(value == "clear" for value in responses.values())
    progress = {
        "learning_language": learning_language,
        "source_id": source_id,
        "studied_count": len(indexes),
        "clear_count": clear,
        "unclear_count": len(indexes) - clear,
        "current_index": max(indexes, default=-1) + 1,
    }
    highlights = {
        "learning_language": learning_language,
        "source_id": source_id,
        "studied_count": len(indexes),
        "clear_count": clear,
        "word_clicks": sorted({word for row in rows for word in row.word_clicks or []}),
        "phrase_clicks": sorted(
            {word for row in rows for word in row.phrase_clicks or []}
        ),
        "unclear_sentences": [
            {
                "sentence_index": row.sentence_index,
                "unclear_choice": row.unclear_choice,
                "max_simplify_stage": max(
                    (
                        event["stage"]
                        for event in row.interaction_log or []
                        if isinstance(event, dict)
                        and event.get("action") == "simplify_stage"
                        and isinstance(event.get("stage"), int)
                    ),
                    default=0,
                ),
            }
            for row in latest.values()
            if row.initial_response == "unclear"
        ],
    }
    return progress, indexes, highlights, responses
