import re
from typing import Any, Dict, List, Optional, Set, Tuple

from sqlalchemy import desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.podcast_orm import PodcastEpisode
from app.models.learning.vocabulary_schemas import VocabularyContext
from app.services.learning.lexical_item import LexicalItemType
from app.models.orm import (
    SentenceReviewItem,
    ReadingReviewTarget,
    SentenceLearningRecord,
    VocabLearningLog,
)
from app.core.datetime_utils import normalize_instant_for_ordering, utc_now
from app.services.content.subscription import source_title_service
from app.services.core.source_id import (
    derive_epub_artifact_key,
    get_source_type,
    parse_strict_source_id,
    parse_podcast_episode_source_id,
)


def extract_podcast_episode_id(source_id: Optional[str]) -> Optional[int]:
    return parse_podcast_episode_source_id(source_id)


def derive_source_title(source_type: str, source_id: Optional[str]) -> Optional[str]:
    return source_title_service.derive_source_title(source_type, source_id)


def sentence_contains_item(sentence: str, item: str) -> bool:
    normalized_sentence = (sentence or "").strip()
    normalized_item = (item or "").strip()
    if not normalized_sentence or not normalized_item:
        return False

    if " " in normalized_item:
        return normalized_item.lower() in normalized_sentence.lower()

    pattern = re.compile(rf"\b{re.escape(normalized_item)}\b", re.IGNORECASE)
    return bool(pattern.search(normalized_sentence))


def split_text_to_sentences(text: str) -> List[str]:
    normalized = re.sub(r"\s+", " ", (text or "")).strip()
    if not normalized:
        return []
    return [
        sentence.strip()
        for sentence in re.split(r"(?<=[.!?])\s+", normalized)
        if sentence.strip()
    ]


def source_id_matches_usage_scope(
    candidate_source_id: Optional[str],
    *,
    source_type: Optional[str],
    source_id: Optional[str],
    scope: str,
) -> bool:
    if scope != "current_book":
        return True
    if source_type != "epub" or not source_id or not candidate_source_id:
        return False

    return source_ids_share_epub_artifact(candidate_source_id, source_id)


def source_ids_share_epub_artifact(
    candidate_source_id: Optional[str],
    target_source_id: Optional[str],
) -> bool:
    if not candidate_source_id or not target_source_id:
        return False
    target_artifact_key = derive_epub_artifact_key(target_source_id)
    candidate_artifact_key = derive_epub_artifact_key(candidate_source_id)
    return bool(target_artifact_key and target_artifact_key == candidate_artifact_key)


def source_ids_share_epub_artifact_across_unit_models(
    candidate_source_id: Optional[str],
    target_source_id: Optional[str],
) -> bool:
    if not source_ids_share_epub_artifact(candidate_source_id, target_source_id):
        return False
    candidate = parse_strict_source_id(candidate_source_id or "")
    target = parse_strict_source_id(target_source_id or "")
    return bool(
        candidate
        and target
        and candidate.unit_model_version != target.unit_model_version
    )


def _escape_sql_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _current_epub_artifact_source_patterns(
    *,
    source_type: Optional[str],
    source_id: Optional[str],
    scope: str,
) -> Optional[Tuple[str, str]]:
    if scope != "current_book" or source_type != "epub" or not source_id:
        return None
    artifact_key = derive_epub_artifact_key(source_id)
    if artifact_key is None:
        return None
    artifact_id = _escape_sql_like(artifact_key.split(":", 1)[1])
    return (
        f"epub:{artifact_id}:%",
        f"epub:{artifact_id}@u%:%",
    )


def _apply_source_scope(stmt, column, *, source_type, source_id, scope):
    if scope != "current_book":
        return stmt
    if source_type != "epub":
        return stmt.where(column == "__no_current_book_scope_match__")

    return apply_epub_artifact_source_filter(stmt, column, source_id)


def apply_epub_artifact_source_filter(stmt, column, source_id):
    patterns = _current_epub_artifact_source_patterns(
        source_type="epub",
        source_id=source_id,
        scope="current_book",
    )

    if not patterns:
        return stmt.where(column == "__no_current_book_scope_match__")

    return stmt.where(or_(*(column.like(pattern, escape="\\") for pattern in patterns)))


async def _build_source_title_maps(
    db: AsyncSession,
    user_id: str,
    source_keys: Set[Tuple[str, str]],
) -> Tuple[
    Dict[Tuple[str, str], source_title_service.SourceTitleInfo],
    Dict[int, str],
]:
    source_title_map = await source_title_service.build_source_title_info_map(
        db,
        user_id=user_id,
        source_keys={
            (source_type, source_id)
            for source_type, source_id in source_keys
            if source_type in {"epub", "rss"} and source_id
        },
    )

    podcast_episode_ids: List[int] = []
    for source_type, source_id in source_keys:
        if source_type != "podcast":
            continue
        episode_id = extract_podcast_episode_id(source_id)
        if episode_id is not None:
            podcast_episode_ids.append(episode_id)

    podcast_title_map: Dict[int, str] = {}
    if podcast_episode_ids:
        podcast_stmt = select(PodcastEpisode.id, PodcastEpisode.title).where(
            PodcastEpisode.id.in_(set(podcast_episode_ids))
        )
        podcast_result = await db.execute(podcast_stmt)
        podcast_title_map = {
            episode_id: title for episode_id, title in podcast_result.all()
        }

    return source_title_map, podcast_title_map


async def collect_usage_rows(
    db: AsyncSession,
    user_id: str,
    word: str,
    learning_language: str,
    item_type: LexicalItemType,
    fetch_limit: int,
    excluded_context: str,
    source_type: Optional[str] = None,
    source_id: Optional[str] = None,
    scope: str = "all",
) -> List[Dict[str, Any]]:
    word_lower = word
    usage_rows: List[Dict[str, Any]] = []

    log_stmt = (
        select(
            VocabLearningLog.source_type,
            VocabLearningLog.source_id,
            VocabLearningLog.context_sentence,
            VocabLearningLog.source_title_snapshot,
            VocabLearningLog.chapter_title_snapshot,
            VocabLearningLog.last_looked_up_at.label("created_at"),
        )
        .where(
            VocabLearningLog.user_id == user_id,
            VocabLearningLog.learning_language == learning_language,
            VocabLearningLog.item_type == item_type,
            VocabLearningLog.canonical_text == word_lower,
            VocabLearningLog.context_sentence.isnot(None),
        )
        .order_by(desc(VocabLearningLog.last_looked_up_at))
    )
    log_stmt = _apply_source_scope(
        log_stmt,
        VocabLearningLog.source_id,
        source_type=source_type,
        source_id=source_id,
        scope=scope,
    )
    if scope != "current_book":
        log_stmt = log_stmt.limit(fetch_limit)
    log_result = await db.execute(log_stmt)
    matched_log_rows = 0
    for row in log_result.all():
        if not source_id_matches_usage_scope(
            row.source_id,
            source_type=source_type,
            source_id=source_id,
            scope=scope,
        ):
            continue
        sentence = (row.context_sentence or "").strip()
        if not sentence:
            continue
        if excluded_context and " ".join(sentence.split()).lower() == excluded_context:
            continue
        usage_rows.append(
            {
                "source_type": row.source_type,
                "source_id": row.source_id,
                "context_sentence": sentence,
                "created_at": row.created_at,
                "word": word_lower,
                "source_title_hint": getattr(row, "source_title_snapshot", None),
                "chapter_title_hint": getattr(row, "chapter_title_snapshot", None),
            }
        )
        matched_log_rows += 1
        if scope == "current_book" and matched_log_rows >= fetch_limit:
            break

    contains_pattern = f"%{word_lower}%"
    slr_stmt = (
        select(
            SentenceLearningRecord.source_type,
            SentenceLearningRecord.source_id,
            SentenceLearningRecord.sentence_text,
            SentenceLearningRecord.updated_at,
        )
        .where(
            SentenceLearningRecord.user_id == user_id,
            SentenceLearningRecord.learning_language == learning_language,
            SentenceLearningRecord.sentence_text.isnot(None),
            func.lower(SentenceLearningRecord.sentence_text).like(contains_pattern),
        )
        .order_by(desc(SentenceLearningRecord.updated_at))
    )
    slr_stmt = _apply_source_scope(
        slr_stmt,
        SentenceLearningRecord.source_id,
        source_type=source_type,
        source_id=source_id,
        scope=scope,
    )
    sentence_fetch_limit = fetch_limit * 2
    if scope != "current_book":
        slr_stmt = slr_stmt.limit(sentence_fetch_limit)
    slr_result = await db.execute(slr_stmt)
    matched_sentence_rows = 0
    for row in slr_result.all():
        if not source_id_matches_usage_scope(
            row.source_id,
            source_type=source_type,
            source_id=source_id,
            scope=scope,
        ):
            continue
        sentence = (row.sentence_text or "").strip()
        if not sentence:
            continue
        if not sentence_contains_item(sentence, word_lower):
            continue
        if excluded_context and " ".join(sentence.split()).lower() == excluded_context:
            continue
        usage_rows.append(
            {
                "source_type": row.source_type,
                "source_id": row.source_id,
                "context_sentence": sentence,
                "created_at": row.updated_at,
                "word": word_lower,
            }
        )
        matched_sentence_rows += 1
        if scope == "current_book" and matched_sentence_rows >= sentence_fetch_limit:
            break

    # Keep original history and target-only enrollment in one bounded read.
    review_statements = []
    for review_model in (SentenceReviewItem, ReadingReviewTarget):
        statement = select(
            review_model.source_id,
            review_model.sentence_text,
            review_model.enrolled_at,
        ).where(
            review_model.user_id == user_id,
            review_model.learning_language == learning_language,
            review_model.sentence_text.isnot(None),
            func.lower(review_model.sentence_text).like(contains_pattern),
        )
        review_statements.append(
            _apply_source_scope(
                statement,
                review_model.source_id,
                source_type=source_type,
                source_id=source_id,
                scope=scope,
            )
        )
    review_result = await db.execute(
        review_statements[0]
        .union(review_statements[1])
        .order_by(desc("enrolled_at"))
        .limit(fetch_limit)
    )
    for row in review_result.all():
        if not source_id_matches_usage_scope(
            row.source_id,
            source_type=source_type,
            source_id=source_id,
            scope=scope,
        ):
            continue
        sentence = (row.sentence_text or "").strip()
        if not sentence or not sentence_contains_item(sentence, word_lower):
            continue
        if excluded_context and " ".join(sentence.split()).lower() == excluded_context:
            continue
        usage_rows.append(
            {
                "source_type": get_source_type(row.source_id, default="unknown")
                or "unknown",
                "source_id": row.source_id,
                "context_sentence": sentence,
                "created_at": row.enrolled_at,
                "word": word_lower,
            }
        )

    return usage_rows


def dedupe_and_rank_usage_rows(
    usage_rows: List[Dict[str, Any]],
    exclude_sentence: Optional[str],
) -> List[Dict[str, Any]]:
    excluded_context = " ".join((exclude_sentence or "").split()).lower()

    usage_rows.sort(
        key=lambda row: normalize_instant_for_ordering(row.get("created_at")),
        reverse=True,
    )

    seen_contexts = set()
    ranked_rows: List[Dict[str, Any]] = []

    for row in usage_rows:
        source_type = row.get("source_type") or "unknown"
        source_id = row.get("source_id")
        sentence = row.get("context_sentence")
        if not sentence:
            continue

        normalized_sentence = " ".join(sentence.split()).lower()
        if excluded_context and normalized_sentence == excluded_context:
            continue

        normalized_key = (
            source_type.lower(),
            (source_id or "").strip(),
            normalized_sentence,
        )
        if normalized_key in seen_contexts:
            continue
        seen_contexts.add(normalized_key)
        ranked_rows.append(row)

    return ranked_rows


async def enrich_source_titles(
    db: AsyncSession,
    user_id: str,
    usage_rows: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    source_keys = {
        (row.get("source_type") or "unknown", row.get("source_id"))
        for row in usage_rows
        if row.get("source_id")
        and (
            not source_title_service.normalize_source_title_hint(
                row.get("source_type") or "unknown",
                row.get("source_title_hint"),
            )
            or (
                (row.get("source_type") or "unknown") == "epub"
                and not (row.get("chapter_title_hint") or "").strip()
            )
        )
    }
    if source_keys:
        source_title_map, podcast_title_map = await _build_source_title_maps(
            db=db,
            user_id=user_id,
            source_keys=source_keys,
        )
    else:
        source_title_map, podcast_title_map = {}, {}

    enriched_rows: List[Dict[str, Any]] = []
    for row in usage_rows:
        source_type = row.get("source_type") or "unknown"
        source_id = row.get("source_id")

        source_title = source_title_service.normalize_source_title_hint(
            source_type,
            row.get("source_title_hint"),
        )
        chapter_title = (row.get("chapter_title_hint") or "").strip() or None
        indexed_info = (
            source_title_map.get((source_type, source_id)) if source_id else None
        )
        if indexed_info:
            source_title = source_title or indexed_info.source_title
            chapter_title = chapter_title or indexed_info.chapter_title

        if source_type == "podcast":
            episode_id = extract_podcast_episode_id(source_id)
            if episode_id is not None:
                source_title = source_title or podcast_title_map.get(episode_id)

        source_title = source_title or (
            derive_source_title(source_type, source_id) if not chapter_title else None
        )
        source_label = chapter_title or source_title or source_id or source_type

        enriched = dict(row)
        enriched["source_title"] = source_title
        enriched["chapter_title"] = chapter_title
        enriched["source_label"] = source_label
        enriched_rows.append(enriched)

    return enriched_rows


def map_usage_rows_to_schema(
    usage_rows: List[Dict[str, Any]],
    word_lower: str,
    learning_language: str,
    item_type: LexicalItemType,
    limit: int,
) -> List[VocabularyContext]:
    usage_contexts: List[VocabularyContext] = []
    for row in usage_rows:
        sentence = row.get("context_sentence")
        if not sentence:
            continue

        usage_contexts.append(
            VocabularyContext(
                learning_language=learning_language,
                item_type=item_type,
                canonical_text=word_lower,
                source_type=row.get("source_type") or "unknown",
                source_id=row.get("source_id"),
                source_title=row.get("source_title"),
                chapter_title=row.get("chapter_title"),
                source_label=row.get("source_label")
                or row.get("source_id")
                or row.get("source_type")
                or "unknown",
                context_sentence=sentence,
                created_at=row.get("created_at") or utc_now(),
                word=row.get("word") or word_lower,
            )
        )
        if len(usage_contexts) >= limit:
            break

    return usage_contexts
