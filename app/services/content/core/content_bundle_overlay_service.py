from typing import Dict, Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.content_schemas import SourceType
from app.models.orm import (
    ContentProgress,
    SentenceLearningRecord,
    VocabLearningLog,
    WordProficiency,
)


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

    lookup_stmt = (
        select(VocabLearningLog.word)
        .where(VocabLearningLog.user_id == user_id)
        .where(VocabLearningLog.source_id == source_id)
        .order_by(VocabLearningLog.last_looked_up_at.desc())
        .limit(max_scan_rows)
    )
    lookup_result = await db.execute(lookup_stmt)
    all_lookup_words = {
        (row[0] or "").strip()
        for row in lookup_result.fetchall()
        if (row[0] or "").strip()
    }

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

    all_study_words = all_words | all_phrases | all_lookup_words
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
    progress_total: int | None = None,
) -> Dict[str, Any]:
    progress_result = await db.execute(
        select(
            ContentProgress.anchor_kind,
            ContentProgress.anchor_index,
        ).where(
            ContentProgress.user_id == user_id,
            ContentProgress.source_type == SourceType.EPUB.value,
            ContentProgress.source_id == source_id,
        )
    )
    progress_row = progress_result.first()
    if not progress_row:
        return {}

    anchor_index = max(int(progress_row.anchor_index or 0), 0)
    total = max(int(progress_total or 0), 0)
    current = min(anchor_index + 1, total) if total > 0 else anchor_index + 1
    return {
        "resume_anchor": {
            "kind": progress_row.anchor_kind,
            "index": anchor_index,
        },
        "resume_progress_current": current,
        "resume_progress_total": total,
    }
