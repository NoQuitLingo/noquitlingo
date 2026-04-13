from typing import Any, Dict, List, Optional, Set, Tuple

from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.orm import (
    ReadingSession,
    VocabLearningLog,
)
from app.models.content.podcast_orm import PodcastEpisode
from app.models.learning.vocabulary_schemas import VocabularyContext
from app.services.learning import vocabulary_usage_pipeline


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
                created_at=log.created_at or utc_now(),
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
    usage_rows = await vocabulary_usage_pipeline.collect_usage_rows(
        db=db,
        user_id=user_id,
        word=word_lower,
        fetch_limit=fetch_limit,
        excluded_context=excluded_context,
    )
    ranked_rows = vocabulary_usage_pipeline.dedupe_and_rank_usage_rows(
        usage_rows,
        exclude_sentence=exclude_sentence,
    )
    enriched_rows = await vocabulary_usage_pipeline.enrich_source_titles(
        db=db,
        user_id=user_id,
        usage_rows=ranked_rows,
    )
    return vocabulary_usage_pipeline.map_usage_rows_to_schema(
        usage_rows=enriched_rows,
        word_lower=word_lower,
        limit=limit,
    )
