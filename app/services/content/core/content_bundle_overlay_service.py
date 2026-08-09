from typing import Dict, Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.content_schemas import SourceType
from app.models.orm import ContentProgress, SentenceLearningRecord, VocabLearningLog
from app.services.learning.lexical_item import canonicalize_unique_lexical_items
from app.services.learning.lexical_mastery_service import (
    get_mastered_lexical_item_keys,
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

    all_words: set[str] = set()
    all_phrases: set[str] = set()
    for row in global_records.fetchall():
        word_clicks, phrase_clicks = row
        for identity in canonicalize_unique_lexical_items(
            [*(word_clicks or []), *(phrase_clicks or [])]
        ):
            target = all_phrases if identity.item_type == "phrase" else all_words
            target.add(identity.canonical_text)

    lookup_stmt = (
        select(VocabLearningLog.word)
        .where(VocabLearningLog.user_id == user_id)
        .where(VocabLearningLog.source_id == source_id)
        .order_by(VocabLearningLog.last_looked_up_at.desc())
        .limit(max_scan_rows)
    )
    lookup_result = await db.execute(lookup_stmt)
    all_lookup_words = {
        identity.canonical_text
        for identity in canonicalize_unique_lexical_items(
            row[0] for row in lookup_result.fetchall()
        )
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
        mastered_keys = await get_mastered_lexical_item_keys(db, user_id)
        all_study_words = {
            identity.canonical_text
            for identity in canonicalize_unique_lexical_items(all_study_words)
            if identity.key not in mastered_keys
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
