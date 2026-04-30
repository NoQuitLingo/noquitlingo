from typing import Dict, Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.content_schemas import SourceType
from app.models.orm import (
    ContentProgressCursor,
    SentenceLearningRecord,
    WordProficiency,
)
from app.services.learning.progress_cursor_service import build_sentence_progress_locator


async def build_study_overlay_for_source(
    db: AsyncSession,
    user_id: str,
    source_id: str,
    *,
    max_scan_rows: int = 3000,
) -> Dict[str, Any]:
    global_words_stmt = select(
        SentenceLearningRecord.word_clicks,
        SentenceLearningRecord.phrase_clicks,
    ).where(SentenceLearningRecord.user_id == user_id)
    global_words_stmt = global_words_stmt.order_by(
        SentenceLearningRecord.updated_at.desc()
    ).limit(max_scan_rows)
    global_records = await db.execute(global_words_stmt)

    all_words = set()
    all_phrases = set()
    for row in global_records.fetchall():
        word_clicks, phrase_clicks = row
        if word_clicks:
            all_words.update(word_clicks)
        if phrase_clicks:
            all_phrases.update(phrase_clicks)

    unclear_stmt = (
        select(
            SentenceLearningRecord.sentence_index,
            SentenceLearningRecord.initial_response,
            SentenceLearningRecord.unclear_choice,
            SentenceLearningRecord.interaction_log,
        )
        .where(SentenceLearningRecord.user_id == user_id)
        .where(SentenceLearningRecord.source_id == source_id)
        .where(SentenceLearningRecord.initial_response == "unclear")
    )
    unclear_records = await db.execute(unclear_stmt)

    unclear_sentences = []
    for row in unclear_records.fetchall():
        sentence_index, _, unclear_choice, interaction_log = row
        max_stage = 0
        if interaction_log:
            for event in interaction_log:
                if event.get("action") == "simplify_stage":
                    stage = event.get("stage", 0)
                    if stage > max_stage:
                        max_stage = stage
        unclear_sentences.append(
            {
                "sentence_index": sentence_index,
                "unclear_choice": unclear_choice,
                "max_simplify_stage": max_stage,
            }
        )

    all_study_words = all_words | all_phrases
    if all_study_words:
        mastered_stmt = (
            select(WordProficiency.word)
            .where(WordProficiency.user_id == user_id)
            .where(WordProficiency.status == "mastered")
        )
        mastered_result = await db.execute(mastered_stmt)
        mastered_words = {row[0].lower() for row in mastered_result.fetchall()}
        all_study_words = {
            word for word in all_study_words if word.lower() not in mastered_words
        }

    return {
        "study_highlights": list(all_study_words),
        "unclear_sentences": unclear_sentences,
    }


async def fetch_resume_overlay_metadata(
    db: AsyncSession,
    user_id: str,
    source_id: str,
) -> Dict[str, Any]:
    cursor_result = await db.execute(
        select(
            ContentProgressCursor.position_seconds,
            ContentProgressCursor.locator,
        ).where(
            ContentProgressCursor.user_id == user_id,
            ContentProgressCursor.source_type == SourceType.EPUB.value,
            ContentProgressCursor.content_id == source_id,
        )
    )
    cursor_row = cursor_result.first()
    if not cursor_row:
        return {}

    resume_count = max(int(float(cursor_row.position_seconds or 0.0)), 0)
    resume_sentence_index = max(resume_count - 1, 0)
    resume_locator = cursor_row.locator or build_sentence_progress_locator(
        source_id, resume_count - 1
    )
    return {
        "resume_sentence_index": resume_sentence_index,
        "resume_progress_count": resume_count,
        "resume_locator": resume_locator,
    }
