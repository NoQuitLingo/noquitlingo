from datetime import datetime
import re
from typing import Any, Dict, List, Optional, Set, Tuple

from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.content_schemas import SourceType
from app.models.orm import (
    ReadingSession,
    ReviewItem,
    SentenceLearningRecord,
    VocabLearningLog,
)
from app.models.content.podcast_orm import PodcastEpisode
from app.models.learning.vocabulary_schemas import VocabularyContext
from app.services.content.content_service import content_service
from app.services.core.source_id import parse_epub_source_id


def _extract_podcast_episode_id(source_id: Optional[str]) -> Optional[int]:
    if not source_id:
        return None
    candidate = source_id.strip()
    if not candidate:
        return None

    if candidate.startswith("podcast:"):
        candidate = candidate.split(":", 1)[1]

    if candidate.isdigit():
        return int(candidate)
    return None


def _derive_source_title(source_type: str, source_id: Optional[str]) -> Optional[str]:
    if not source_id:
        return None

    parts = source_id.split(":")
    if source_type == "epub" and len(parts) >= 3:
        return parts[1].replace("_", " ").replace("-", " ")
    if source_type == "audiobook" and len(parts) >= 3:
        return f"{parts[1].replace('_', ' ')} (Track {parts[2]})"
    if source_type == "podcast" and len(parts) >= 2:
        return f"Episode {parts[-1]}"

    return source_id


def _sentence_contains_item(sentence: str, item: str) -> bool:
    normalized_sentence = (sentence or "").strip()
    normalized_item = (item or "").strip()
    if not normalized_sentence or not normalized_item:
        return False

    if " " in normalized_item:
        return normalized_item.lower() in normalized_sentence.lower()

    pattern = re.compile(rf"\b{re.escape(normalized_item)}\b", re.IGNORECASE)
    return bool(pattern.search(normalized_sentence))


def _split_text_to_sentences(text: str) -> List[str]:
    normalized = re.sub(r"\s+", " ", (text or "")).strip()
    if not normalized:
        return []
    return [
        sentence.strip()
        for sentence in re.split(r"(?<=[.!?])\s+", normalized)
        if sentence.strip()
    ]


async def _build_source_title_maps(
    db: AsyncSession,
    user_id: str,
    source_keys: Set[Tuple[str, str]],
) -> Tuple[Dict[Tuple[str, str], str], Dict[int, str]]:
    source_title_map: Dict[Tuple[str, str], str] = {}

    reading_source_types = {
        source_type for source_type, _ in source_keys if source_type in {"epub", "rss"}
    }
    reading_source_ids = [
        source_id
        for source_type, source_id in source_keys
        if source_type in {"epub", "rss"} and source_id
    ]

    if reading_source_types and reading_source_ids:
        reading_stmt = (
            select(
                ReadingSession.source_type,
                ReadingSession.source_id,
                ReadingSession.article_title,
                ReadingSession.started_at,
            )
            .where(
                ReadingSession.user_id == user_id,
                ReadingSession.source_type.in_(reading_source_types),
                ReadingSession.source_id.in_(reading_source_ids),
                ReadingSession.article_title.isnot(None),
                ReadingSession.article_title != "",
            )
            .order_by(desc(ReadingSession.started_at))
        )
        reading_result = await db.execute(reading_stmt)
        for row in reading_result.all():
            key = (row.source_type, row.source_id)
            if key not in source_title_map:
                source_title_map[key] = row.article_title

    podcast_episode_ids: List[int] = []
    for source_type, source_id in source_keys:
        if source_type != "podcast":
            continue
        episode_id = _extract_podcast_episode_id(source_id)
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


async def fetch_word_contexts(
    db: AsyncSession,
    user_id: str,
    word: str,
    limit: int = 50,
) -> List[VocabularyContext]:
    if not word:
        return []

    word_lower = word.lower().strip()
    fetch_limit = max(limit * 4, 80)

    stmt = (
        select(VocabLearningLog)
        .where(
            VocabLearningLog.user_id == user_id,
            func.lower(VocabLearningLog.word) == word_lower,
        )
        .order_by(desc(VocabLearningLog.created_at))
        .limit(fetch_limit)
    )
    result = await db.execute(stmt)
    logs = result.scalars().all()

    source_keys = {(log.source_type, log.source_id) for log in logs if log.source_id}
    source_title_map, podcast_title_map = await _build_source_title_maps(
        db=db,
        user_id=user_id,
        source_keys=source_keys,
    )

    seen_contexts = set()
    unique_contexts: List[VocabularyContext] = []

    for log in logs:
        source_type = log.source_type or "unknown"
        source_id = log.source_id
        context_sentence = (log.context_sentence or "").strip()
        if not context_sentence:
            continue

        normalized_context = " ".join(context_sentence.split()).lower()
        normalized_key = (
            source_type.lower(),
            (source_id or "").strip(),
            normalized_context,
        )
        if normalized_key in seen_contexts:
            continue
        seen_contexts.add(normalized_key)

        source_title: Optional[str] = None
        if source_id:
            source_title = source_title_map.get((source_type, source_id))

        if source_type == "podcast":
            episode_id = _extract_podcast_episode_id(source_id)
            if episode_id is not None:
                source_title = source_title or podcast_title_map.get(episode_id)

        if not source_title:
            source_title = _derive_source_title(source_type, source_id)

        source_label = source_title or source_id or source_type

        unique_contexts.append(
            VocabularyContext(
                id=log.id,
                source_type=source_type,
                source_id=source_id,
                source_title=source_title,
                source_label=source_label,
                context_sentence=context_sentence,
                created_at=log.created_at or datetime.utcnow(),
                word=log.word or word_lower,
            )
        )

        if len(unique_contexts) >= limit:
            break

    return unique_contexts


async def fetch_word_usages(
    db: AsyncSession,
    user_id: str,
    word: str,
    limit: int = 10,
    exclude_sentence: Optional[str] = None,
) -> List[VocabularyContext]:
    if not word:
        return []

    word_lower = word.lower().strip()
    fetch_limit = max(limit * 10, 200)
    excluded_context = " ".join((exclude_sentence or "").split()).lower()

    usage_rows: List[Dict[str, Any]] = []

    log_stmt = (
        select(
            VocabLearningLog.source_type,
            VocabLearningLog.source_id,
            VocabLearningLog.context_sentence,
            VocabLearningLog.created_at,
        )
        .where(
            VocabLearningLog.user_id == user_id,
            func.lower(VocabLearningLog.word) == word_lower,
            VocabLearningLog.context_sentence.isnot(None),
        )
        .order_by(desc(VocabLearningLog.created_at))
        .limit(fetch_limit)
    )
    log_result = await db.execute(log_stmt)
    for row in log_result.all():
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
            }
        )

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
            SentenceLearningRecord.sentence_text.isnot(None),
            func.lower(SentenceLearningRecord.sentence_text).like(contains_pattern),
        )
        .order_by(desc(SentenceLearningRecord.updated_at))
        .limit(fetch_limit * 2)
    )
    slr_result = await db.execute(slr_stmt)
    for row in slr_result.all():
        sentence = (row.sentence_text or "").strip()
        if not sentence:
            continue
        if not _sentence_contains_item(sentence, word_lower):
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

    review_stmt = (
        select(
            ReviewItem.source_id,
            ReviewItem.sentence_text,
            ReviewItem.created_at,
        )
        .where(
            ReviewItem.user_id == user_id,
            ReviewItem.sentence_text.isnot(None),
            func.lower(ReviewItem.sentence_text).like(contains_pattern),
        )
        .order_by(desc(ReviewItem.created_at))
        .limit(fetch_limit)
    )
    review_result = await db.execute(review_stmt)
    for row in review_result.all():
        sentence = (row.sentence_text or "").strip()
        if not sentence:
            continue
        if not _sentence_contains_item(sentence, word_lower):
            continue
        if excluded_context and " ".join(sentence.split()).lower() == excluded_context:
            continue
        source_type = "unknown"
        if row.source_id and ":" in row.source_id:
            source_type = row.source_id.split(":", 1)[0]
        usage_rows.append(
            {
                "source_type": source_type,
                "source_id": row.source_id,
                "context_sentence": sentence,
                "created_at": row.created_at,
                "word": word_lower,
            }
        )

    recent_sources_stmt = (
        select(
            ReadingSession.source_type,
            ReadingSession.source_id,
            ReadingSession.started_at,
            ReadingSession.article_title,
        )
        .where(
            ReadingSession.user_id == user_id,
            ReadingSession.source_type == "epub",
        )
        .order_by(desc(ReadingSession.started_at))
        .limit(180)
    )
    recent_sources_result = await db.execute(recent_sources_stmt)

    recent_epub_sources: List[tuple[str, Optional[datetime], Optional[str]]] = []
    seen_source_ids: Set[str] = set()
    for row in recent_sources_result.all():
        source_id = row.source_id
        if not source_id or source_id in seen_source_ids:
            continue
        seen_source_ids.add(source_id)
        recent_epub_sources.append((source_id, row.started_at, row.article_title))

    for source_id, started_at, article_title in recent_epub_sources:
        parsed = parse_epub_source_id(source_id)
        if not parsed:
            continue
        filename, chapter_index = parsed
        try:
            bundle = await content_service.get_content(
                SourceType.EPUB,
                filename=filename,
                chapter_index=chapter_index,
            )
        except Exception:
            continue

        for sentence in _split_text_to_sentences(bundle.full_text or ""):
            if not _sentence_contains_item(sentence, word_lower):
                continue
            normalized_sentence = " ".join(sentence.split()).lower()
            if excluded_context and normalized_sentence == excluded_context:
                continue
            usage_rows.append(
                {
                    "source_type": "epub",
                    "source_id": source_id,
                    "context_sentence": sentence,
                    "created_at": started_at,
                    "word": word_lower,
                    "source_title_hint": article_title or bundle.title,
                }
            )
            if len(usage_rows) >= fetch_limit * 3:
                break
        if len(usage_rows) >= fetch_limit * 3:
            break

    usage_rows.sort(
        key=lambda row: row.get("created_at") or datetime.min,
        reverse=True,
    )

    source_keys = {
        (row["source_type"], row["source_id"])
        for row in usage_rows
        if row.get("source_id")
    }
    source_title_map, podcast_title_map = await _build_source_title_maps(
        db=db,
        user_id=user_id,
        source_keys=source_keys,
    )

    seen_contexts = set()
    usage_contexts: List[VocabularyContext] = []

    for row in usage_rows:
        source_type = row.get("source_type") or "unknown"
        source_id = row.get("source_id")
        sentence = row.get("context_sentence")
        if not sentence:
            continue

        normalized_key = (
            source_type.lower(),
            (source_id or "").strip(),
            " ".join(sentence.split()).lower(),
        )
        if normalized_key in seen_contexts:
            continue
        seen_contexts.add(normalized_key)

        source_title = None
        if source_id:
            source_title = source_title_map.get((source_type, source_id))

        if source_type == "podcast":
            episode_id = _extract_podcast_episode_id(source_id)
            if episode_id is not None:
                source_title = source_title or podcast_title_map.get(episode_id)

        source_title = (
            source_title
            or row.get("source_title_hint")
            or _derive_source_title(source_type, source_id)
        )
        source_label = source_title or source_id or source_type

        usage_contexts.append(
            VocabularyContext(
                source_type=source_type,
                source_id=source_id,
                source_title=source_title,
                source_label=source_label,
                context_sentence=sentence,
                created_at=row.get("created_at") or datetime.utcnow(),
                word=row.get("word") or word_lower,
            )
        )

        if len(usage_contexts) >= limit:
            break

    return usage_contexts
