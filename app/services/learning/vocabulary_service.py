from typing import List, Optional, Tuple

from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.orm import VocabLearningLog
from app.models.learning.vocabulary_schemas import VocabularyContext
from app.services.learning import vocabulary_usage_pipeline
from app.services.learning.lexical_item import try_canonicalize_lexical_item


async def fetch_word_contexts(
    db: AsyncSession,
    user_id: str,
    word: str,
    learning_language: str,
    limit: int = 50,
) -> List[VocabularyContext]:
    if not word or limit <= 0:
        return []

    identity = try_canonicalize_lexical_item(word, learning_language)
    if identity is None:
        return []
    word_lower = identity.canonical_text
    fetch_limit = max(limit * 4, 80)

    stmt = (
        select(VocabLearningLog)
        .where(
            VocabLearningLog.user_id == user_id,
            VocabLearningLog.learning_language == identity.learning_language,
            VocabLearningLog.item_type == identity.item_type,
            VocabLearningLog.canonical_text == word_lower,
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
        context_sentence = log.context_sentence or ""
        if not context_sentence.strip():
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

    enriched_title_rows = await vocabulary_usage_pipeline.enrich_source_titles(
        db=db,
        user_id=user_id,
        usage_rows=[
            {
                "log_id": log.id,
                "source_type": source_type,
                "source_id": source_id,
                "source_title_hint": getattr(
                    log,
                    "source_title_snapshot",
                    None,
                ),
                "chapter_title_hint": getattr(
                    log,
                    "chapter_title_snapshot",
                    None,
                ),
            }
            for log, source_type, source_id, _ in context_rows
        ],
    )
    titles_by_log_id = {
        title_row["log_id"]: title_row for title_row in enriched_title_rows
    }

    unique_contexts: List[VocabularyContext] = []
    for log, source_type, source_id, context_sentence in context_rows:
        titles = titles_by_log_id.get(log.id, {})
        source_title = titles.get("source_title")
        chapter_title = titles.get("chapter_title")
        source_label = titles.get("source_label") or source_id or source_type

        unique_contexts.append(
            VocabularyContext(
                id=log.id,
                learning_language=identity.learning_language,
                item_type=identity.item_type,
                canonical_text=word_lower,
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
    learning_language: str,
    limit: int = 10,
    exclude_sentence: Optional[str] = None,
    source_type: Optional[str] = None,
    source_id: Optional[str] = None,
    scope: str = "all",
) -> List[VocabularyContext]:
    if not word:
        return []

    identity = try_canonicalize_lexical_item(word, learning_language)
    if identity is None:
        return []
    word_lower = identity.canonical_text
    fetch_limit = max(limit * 10, 200)
    excluded_context = " ".join((exclude_sentence or "").split()).lower()
    usage_rows = await vocabulary_usage_pipeline.collect_usage_rows(
        db=db,
        user_id=user_id,
        word=word_lower,
        learning_language=identity.learning_language,
        item_type=identity.item_type,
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
        learning_language=identity.learning_language,
        item_type=identity.item_type,
        limit=limit,
    )
