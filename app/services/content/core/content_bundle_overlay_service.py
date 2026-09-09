from collections.abc import Mapping
from typing import Any, Dict

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.content_schemas import SourceType
from app.models.orm import (
    ContentProgress,
    SentenceLearningRecord,
    SourceItem,
    VocabLearningLog,
)
from app.services.content.reading.epub_unit_migration import (
    EPUB_UNIT_ALIAS_DETAIL_KEY,
    resolve_epub_unit_alias,
)
from app.services.learning.lexical_item import canonicalize_unique_lexical_items
from app.services.learning.lexical_mastery_service import (
    get_mastered_lexical_item_keys,
)
from app.services.core.source_id import derive_epub_artifact_key


def _equivalent_epub_unit_source_ids(
    alias_payload: Mapping[str, Any] | None,
    source_id: str,
) -> set[str]:
    """Return legacy IDs whose persisted alias resolves to this exact unit."""

    normalized_source_id = str(source_id or "").strip()
    if not normalized_source_id:
        return set()
    if not isinstance(alias_payload, Mapping):
        return {normalized_source_id}

    canonical = resolve_epub_unit_alias(alias_payload, normalized_source_id)
    canonical_source_id = (
        canonical.source_id if canonical is not None else normalized_source_id
    )
    equivalent = {normalized_source_id, canonical_source_id}
    aliases = alias_payload.get("aliases")
    if not isinstance(aliases, Mapping):
        return equivalent

    for candidate in aliases:
        candidate_source_id = str(candidate or "").strip()
        if not candidate_source_id:
            continue
        resolved = resolve_epub_unit_alias(alias_payload, candidate_source_id)
        if resolved is not None and resolved.source_id == canonical_source_id:
            equivalent.add(candidate_source_id)
    return equivalent


async def _lookup_source_ids_for_unit(
    db: AsyncSession,
    source_id: str,
) -> set[str]:
    artifact_key = derive_epub_artifact_key(source_id)
    if artifact_key is None:
        return {source_id}
    artifact_hash = artifact_key.split(":", 1)[1]
    detail = await db.scalar(
        select(SourceItem.detail_json)
        .where(
            SourceItem.active_epub_artifact_key == artifact_hash,
            SourceItem.status == "active",
        )
        .limit(1)
    )
    alias_payload = (
        detail.get(EPUB_UNIT_ALIAS_DETAIL_KEY) if isinstance(detail, Mapping) else None
    )
    return _equivalent_epub_unit_source_ids(alias_payload, source_id)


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
        select(VocabLearningLog.word, VocabLearningLog.source_id)
        .where(VocabLearningLog.user_id == user_id)
        .order_by(VocabLearningLog.last_looked_up_at.desc())
    )
    lookup_source_ids = await _lookup_source_ids_for_unit(db, source_id)
    lookup_stmt = lookup_stmt.where(VocabLearningLog.source_id.in_(lookup_source_ids))
    lookup_stmt = lookup_stmt.limit(max_scan_rows)
    lookup_result = await db.execute(lookup_stmt)
    lookup_rows = lookup_result.fetchall()
    all_lookup_words = {
        identity.canonical_text
        for identity in canonicalize_unique_lexical_items(row[0] for row in lookup_rows)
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
        "lookup_count": len(all_lookup_words),
        "lookup_count_capped": len(lookup_rows) >= max_scan_rows,
    }


async def fetch_resume_overlay_metadata(
    db: AsyncSession,
    user_id: str,
    source_id: str,
    progress_total: int | None = None,
    source_type: str = SourceType.EPUB.value,
) -> Dict[str, Any]:
    progress_result = await db.execute(
        select(
            ContentProgress.anchor_kind,
            ContentProgress.anchor_index,
        ).where(
            ContentProgress.user_id == user_id,
            ContentProgress.source_type == source_type,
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
