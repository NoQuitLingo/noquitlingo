from collections.abc import Mapping
from typing import Any, Dict
from app.language_core import (
    DEFAULT_LEARNING_LANGUAGE,
    LANGUAGE_NAMES,
    resolve_language_context,
)

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.content_schemas import SourceType
from app.models.orm import (
    ContentProgress,
    ContentSource,
    SentenceLearningRecord,
    SourceItem,
    SourceItemUnit,
    VocabLearningLog,
)
from app.services.content.core.library_entries import accessible_indexed_item_clause
from app.services.content.reading.epub_alias_projection import (
    HasLookupAlias,
    LookupAliasControls,
)
from app.services.content.reading.epub_lookup_selection import PackedLookupSources
from app.services.content.reading.epub_study_controls import StudyInteractionControls
from app.services.content.reading.epub_unit_migration import (
    EPUB_UNIT_ALIAS_DETAIL_KEY,
    resolve_epub_unit_alias,
)
from app.services.learning.lexical_item import (
    canonicalize_unique_lexical_items,
    try_canonicalize_lexical_item,
)
from app.services.learning.lexical_mastery_service import (
    get_mastered_lexical_item_keys,
)
from app.services.core.source_id import parse_strict_source_id
from app.services.learning.sentence_study_projection import (
    latest_study_observation_clause,
)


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


def project_lookup_source_ids(rows, source_id: str) -> set[str]:
    payload = rows[0][0] if rows else None
    return _equivalent_epub_unit_source_ids(payload, source_id)


def _lookup_alias_owner_statement(
    source_id: str, *, user_id: str, item_id: int | None = None
):
    """Select only resolver controls from the accessible indexed unit's owner.

    The book identity inside a source ID is not the canonical artifact digest.
    Managed readers also pin their already admitted item; a colliding source ID
    must not select another item's alias history.
    """
    parsed = parse_strict_source_id(source_id)
    if parsed is None or parsed.source_type != "epub" or parsed.unit_index < 0:
        return None
    statement = (
        select(SourceItem.detail_json[EPUB_UNIT_ALIAS_DETAIL_KEY])
        .select_from(SourceItem)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .join(SourceItemUnit, SourceItemUnit.source_item_id == SourceItem.id)
        .where(
            SourceItemUnit.source_id == source_id,
            SourceItemUnit.source_type == "epub",
            SourceItemUnit.status == "active",
            SourceItem.status == "active",
            ContentSource.status == "active",
            accessible_indexed_item_clause(user_id),
        )
        .order_by(SourceItem.id, SourceItemUnit.id)
        .limit(1)
    )
    return (
        statement.where(SourceItem.id == item_id) if item_id is not None else statement
    )


def lookup_alias_statement(
    source_id: str,
    *,
    user_id: str,
    item_id: int | None = None,
    selected_ids: tuple[str, ...] = (),
):
    statement = _lookup_alias_owner_statement(
        source_id, user_id=user_id, item_id=item_id
    )
    if statement is None:
        return None
    return statement.with_only_columns(
        LookupAliasControls(
            SourceItem.detail_json[EPUB_UNIT_ALIAS_DETAIL_KEY], *selected_ids
        )
    )


def lookup_alias_candidates_statement(
    source_id, *, user_id, item_id, direct_ids, after=None, maximum=64
):
    """Page stable history source IDs before resolving their exact paths.

    Only this item's possible alias keys or directly equivalent IDs enter the
    candidate list. The latest matching *rows* are still selected by the ordinary
    study statement; the candidate page limit is never a lookup-history limit.
    """
    owner = _lookup_alias_owner_statement(source_id, user_id=user_id, item_id=item_id)
    if owner is None:
        return None
    candidates = (
        select(VocabLearningLog.source_id.label("source_id"))
        .where(
            VocabLearningLog.user_id == user_id,
            or_(
                VocabLearningLog.source_id.in_(direct_ids),
                HasLookupAlias(owner.scalar_subquery(), VocabLearningLog.source_id),
            ),
        )
        .distinct()
        .subquery()
    )
    statement = select(
        candidates.c.source_id,
        func.row_number().over(order_by=candidates.c.source_id).label("ordinal"),
    )
    if after is not None:
        statement = statement.where(candidates.c.source_id > after)
    return statement.order_by(candidates.c.source_id).limit(maximum)


async def _lookup_source_ids_for_unit(
    db: AsyncSession,
    source_id: str,
    *,
    user_id: str,
) -> set[str]:
    statement = lookup_alias_statement(source_id, user_id=user_id)
    payload = await db.scalar(statement) if statement is not None else None
    return _equivalent_epub_unit_source_ids(payload, source_id)


async def overlay_language(
    db, user_id: str, content_language: str | None
) -> str | None:
    context = resolve_language_context(content_language)
    if context.content_language == "und" and len(LANGUAGE_NAMES) > 1:
        from app.services.learning.source_admission import prepare_study_language

        return await prepare_study_language(db, user_id, content_language)
    return context.learning_language


def study_overlay_statements(
    user_id,
    source_id,
    lookup_source_ids,
    max_scan_rows=3000,
    *,
    learning_language=DEFAULT_LEARNING_LANGUAGE,
):
    """The row-selection policy shared by ordinary and byte-admitted readers."""
    return (
        select(
            SentenceLearningRecord.word_clicks,
            SentenceLearningRecord.phrase_clicks,
        )
        .where(
            SentenceLearningRecord.user_id == user_id,
            SentenceLearningRecord.learning_language == learning_language,
        )
        .order_by(SentenceLearningRecord.updated_at.desc())
        .limit(max_scan_rows),
        select(VocabLearningLog.word, VocabLearningLog.source_id)
        .where(
            VocabLearningLog.user_id == user_id,
            VocabLearningLog.learning_language == learning_language,
            lookup_source_ids.contains(VocabLearningLog.source_id)
            if isinstance(lookup_source_ids, PackedLookupSources)
            else VocabLearningLog.source_id.in_(lookup_source_ids),
        )
        .order_by(VocabLearningLog.last_looked_up_at.desc())
        .limit(max_scan_rows),
        select(
            SentenceLearningRecord.sentence_index,
            SentenceLearningRecord.initial_response,
            SentenceLearningRecord.unclear_choice,
            StudyInteractionControls(SentenceLearningRecord.interaction_log),
        ).where(
            SentenceLearningRecord.user_id == user_id,
            SentenceLearningRecord.source_id == source_id,
            SentenceLearningRecord.learning_language == learning_language,
            SentenceLearningRecord.initial_response == "unclear",
            latest_study_observation_clause(),
        ),
    )


def study_click_lexical_items(
    word_clicks, phrase_clicks, learning_language=DEFAULT_LEARNING_LANGUAGE
):
    """Normalize one selected record; both memory and scratch reducers reuse it."""
    return canonicalize_unique_lexical_items(
        [*(word_clicks or []), *(phrase_clicks or [])], learning_language
    )


def project_lookup_word(word, learning_language=DEFAULT_LEARNING_LANGUAGE):
    identity = try_canonicalize_lexical_item(word, learning_language)
    return identity.canonical_text if identity is not None else None


def project_unclear_record(row):
    sentence_index, _, unclear_choice, interaction_log = row
    max_stage = 0
    if interaction_log:
        for event in interaction_log:
            if event.get("action") == "simplify_stage":
                stage = event.get("stage", 0)
                if stage > max_stage:
                    max_stage = stage
    return {
        "sentence_index": sentence_index,
        "unclear_choice": unclear_choice,
        "max_simplify_stage": max_stage,
    }


def project_study_overlay(
    global_records,
    lookup_rows,
    unclear_records,
    max_scan_rows=3000,
    *,
    learning_language=DEFAULT_LEARNING_LANGUAGE,
):
    """Blocking normalization; callers own the snapshot's memory and SQL lifetime."""
    all_words: set[str] = set()
    all_phrases: set[str] = set()
    for word_clicks, phrase_clicks in global_records:
        for identity in study_click_lexical_items(
            word_clicks, phrase_clicks, learning_language
        ):
            target = all_phrases if identity.item_type == "phrase" else all_words
            target.add(identity.canonical_text)
    all_lookup_words = {
        word
        for row in lookup_rows
        if (word := project_lookup_word(row[0], learning_language)) is not None
    }
    unclear_sentences = [project_unclear_record(row) for row in unclear_records]

    return {
        "study_highlights": sorted(all_words | all_phrases | all_lookup_words),
        "lookup_terms": all_lookup_words,
        "unclear_sentences": unclear_sentences,
        "lookup_count": len(all_lookup_words),
        "lookup_count_capped": len(lookup_rows) >= max_scan_rows,
    }


def study_highlight_lexical_keys(overlay, learning_language=DEFAULT_LEARNING_LANGUAGE):
    """The exact second-pass normalization used by mastery exclusion."""
    return tuple(
        identity.key
        for identity in canonicalize_unique_lexical_items(
            overlay["study_highlights"], learning_language
        )
    )


def exclude_mastered_study_highlights(
    overlay,
    mastered_keys,
    *,
    candidate_keys=None,
    learning_language=DEFAULT_LEARNING_LANGUAGE,
):
    """Project active highlights and lookup provenance, retaining historical counts."""
    if candidate_keys is None:
        candidate_keys = study_highlight_lexical_keys(overlay, learning_language)
    lookup_terms = {
        project_lookup_word(text, learning_language)
        for text in overlay.pop("lookup_terms")
    }
    highlights = sorted(
        {
            text
            for item_type, text in candidate_keys
            if (item_type, text) not in mastered_keys
        }
    )
    overlay["study_highlights"] = highlights
    overlay["lookup_highlight_indices"] = [
        index for index, text in enumerate(highlights) if text in lookup_terms
    ]
    return overlay


async def build_study_overlay_for_source(
    db: AsyncSession,
    user_id: str,
    source_id: str,
    *,
    max_scan_rows: int = 3000,
    learning_language: str | None = DEFAULT_LEARNING_LANGUAGE,
) -> Dict[str, Any]:
    if learning_language is None:
        return exclude_mastered_study_highlights(
            project_study_overlay([], [], []), set()
        )
    lookup_source_ids = await _lookup_source_ids_for_unit(
        db, source_id, user_id=user_id
    )
    rows = []
    for statement in study_overlay_statements(
        user_id,
        source_id,
        lookup_source_ids,
        max_scan_rows,
        learning_language=learning_language,
    ):
        rows.append((await db.execute(statement)).all())
    overlay = project_study_overlay(
        *rows, max_scan_rows=max_scan_rows, learning_language=learning_language
    )
    mastered_keys = (
        await get_mastered_lexical_item_keys(db, user_id, learning_language)
        if overlay["study_highlights"]
        else set()
    )
    return exclude_mastered_study_highlights(
        overlay, mastered_keys, learning_language=learning_language
    )


def resume_overlay_statement(user_id, source_id, source_type=SourceType.EPUB.value):
    return select(ContentProgress.anchor_kind, ContentProgress.anchor_index).where(
        ContentProgress.user_id == user_id,
        ContentProgress.source_type == source_type,
        ContentProgress.source_id == source_id,
    )


def project_resume_overlay_metadata(progress_row, progress_total=None):
    if not progress_row:
        return {}
    anchor_index = max(int(progress_row[1] or 0), 0)
    total = max(int(progress_total or 0), 0)
    current = min(anchor_index + 1, total) if total > 0 else anchor_index + 1
    return {
        "resume_anchor": {
            "kind": progress_row[0],
            "index": anchor_index,
        },
        "resume_progress_current": current,
        "resume_progress_total": total,
    }


async def fetch_resume_overlay_metadata(
    db: AsyncSession,
    user_id: str,
    source_id: str,
    progress_total: int | None = None,
    source_type: str = SourceType.EPUB.value,
) -> Dict[str, Any]:
    result = await db.execute(resume_overlay_statement(user_id, source_id, source_type))
    row = result.first()
    return project_resume_overlay_metadata(
        (row.anchor_kind, row.anchor_index) if row is not None else None, progress_total
    )
