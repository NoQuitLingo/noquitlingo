from typing import Dict, List, Optional, Set, Tuple

from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.orm import VocabLearningLog
from app.models.content.podcast_orm import PodcastEpisode
from app.models.learning.vocabulary_schemas import VocabularyContext
from app.services.content.subscription import source_title_service
from app.services.core.source_id import parse_podcast_episode_source_id
from app.services.learning import vocabulary_usage_pipeline
from app.services.learning.lexical_item import try_canonicalize_lexical_item


def _extract_podcast_episode_id(source_id: Optional[str]) -> Optional[int]:
    return parse_podcast_episode_source_id(source_id)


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
    if not word or limit <= 0:
        return []

    identity = try_canonicalize_lexical_item(word)
    if identity is None:
        return []
    word_lower = identity.canonical_text
    fetch_limit = max(limit * 4, 80)

    stmt = (
        select(VocabLearningLog)
        .where(
            VocabLearningLog.user_id == user_id,
            VocabLearningLog.word == word_lower,
        )
        .order_by(desc(VocabLearningLog.last_looked_up_at))
        .limit(fetch_limit)
    )
    result = await db.execute(stmt)
    logs = result.scalars().all()

    seen_contexts = set()
    context_rows: List[Tuple[VocabLearningLog, str, Optional[str], str]] = []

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
        context_rows.append((log, source_type, source_id, context_sentence))
        if len(context_rows) >= limit:
            break

    source_keys = {
        (source_type, source_id)
        for log, source_type, source_id, _ in context_rows
        if source_id
        and (
            not (getattr(log, "source_title_snapshot", None) or "").strip()
            or (
                source_type == "epub"
                and not (getattr(log, "chapter_title_snapshot", None) or "").strip()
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

    unique_contexts: List[VocabularyContext] = []
    for log, source_type, source_id, context_sentence in context_rows:
        source_title = (
            getattr(log, "source_title_snapshot", None) or ""
        ).strip() or None
        chapter_title = (
            getattr(log, "chapter_title_snapshot", None) or ""
        ).strip() or None
        if source_id and (not source_title or not chapter_title):
            title_info = source_title_map.get((source_type, source_id))
            if title_info:
                source_title = source_title or title_info.source_title
                chapter_title = chapter_title or title_info.chapter_title

        if source_type == "podcast":
            episode_id = _extract_podcast_episode_id(source_id)
            if episode_id is not None:
                source_title = source_title or podcast_title_map.get(episode_id)

        if not source_title and not chapter_title:
            source_title = source_title_service.derive_source_title(
                source_type,
                source_id,
            )

        source_label = chapter_title or source_title or source_id or source_type

        unique_contexts.append(
            VocabularyContext(
                id=log.id,
                source_type=source_type,
                source_id=source_id,
                source_title=source_title,
                chapter_title=chapter_title,
                source_label=source_label,
                context_sentence=context_sentence,
                created_at=(
                    getattr(log, "last_looked_up_at", None)
                    or log.created_at
                    or utc_now()
                ),
                word=log.word or word_lower,
            )
        )

    return unique_contexts


async def fetch_word_usages(
    db: AsyncSession,
    user_id: str,
    word: str,
    limit: int = 10,
    exclude_sentence: Optional[str] = None,
    source_type: Optional[str] = None,
    source_id: Optional[str] = None,
    scope: str = "all",
) -> List[VocabularyContext]:
    if not word:
        return []

    identity = try_canonicalize_lexical_item(word)
    if identity is None:
        return []
    word_lower = identity.canonical_text
    fetch_limit = max(limit * 10, 200)
    excluded_context = " ".join((exclude_sentence or "").split()).lower()
    usage_rows = await vocabulary_usage_pipeline.collect_usage_rows(
        db=db,
        user_id=user_id,
        word=word_lower,
        fetch_limit=fetch_limit,
        excluded_context=excluded_context,
        source_type=source_type,
        source_id=source_id,
        scope=scope,
    )
    ranked_rows = vocabulary_usage_pipeline.dedupe_and_rank_usage_rows(
        usage_rows,
        exclude_sentence=exclude_sentence,
    )
    enriched_rows = await vocabulary_usage_pipeline.enrich_source_titles(
        db=db,
        user_id=user_id,
        usage_rows=ranked_rows[: max(0, limit)],
    )
    return vocabulary_usage_pipeline.map_usage_rows_to_schema(
        usage_rows=enriched_rows,
        word_lower=word_lower,
        limit=limit,
    )
