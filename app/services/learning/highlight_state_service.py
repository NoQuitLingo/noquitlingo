import asyncio
import hashlib
import json
from collections.abc import Iterable
from weakref import WeakValueDictionary

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.language_core import canonicalize_text
from app.models.learning.highlight_state_schemas import (
    HighlightEntries,
    HighlightStateResponse,
)
from app.models.orm import (
    SentenceReviewItem,
    ReadingReviewTarget,
    SentenceLearningRecord,
    UserMasteredLexicalItem,
    VocabLearningLog,
)
from app.services.core.cache_service import cache_service
from app.services.learning.lexical_item import (
    try_canonicalize_lexical_item,
)
from app.services.learning.wordbook_settings_service import wordbook_settings_service

HIGHLIGHT_STATE_CACHE_TTL_SECONDS = 300
HIGHLIGHT_STATE_BATCH_SIZE = 500
HIGHLIGHT_STATE_SCHEMA_VERSION = 3


async def _batches(db: AsyncSession, statement, key, cursor=0):
    while True:
        rows = (
            await db.execute(
                statement.where(key > cursor)
                .order_by(key)
                .limit(HIGHLIGHT_STATE_BATCH_SIZE)
            )
        ).all()
        if not rows:
            return
        yield rows
        cursor = rows[-1].id


async def _collect_unfamiliar_and_mastered(
    db: AsyncSession, user_id: str, learning_language: str
) -> tuple[set[str], set[str], set[str], set[str]]:
    unfamiliar = {"word": set(), "phrase": set()}
    mastered = {"word": set(), "phrase": set()}

    # These three sources already store the exact canonical key and kind. A
    # second classification could change identity after a processor update.
    for model, kind, key, dest in (
        (
            UserMasteredLexicalItem,
            UserMasteredLexicalItem.item_type,
            UserMasteredLexicalItem.canonical_text,
            mastered,
        ),
        (
            VocabLearningLog,
            VocabLearningLog.item_type,
            VocabLearningLog.canonical_text,
            unfamiliar,
        ),
        (
            ReadingReviewTarget,
            ReadingReviewTarget.kind,
            ReadingReviewTarget.lexical_key,
            unfamiliar,
        ),
    ):
        statement = select(model.id, kind, key).where(
            model.user_id == user_id,
            model.learning_language == learning_language,
            kind.in_(("word", "phrase")),
        )
        cursor = "" if model is ReadingReviewTarget else 0
        async for rows in _batches(db, statement, model.id, cursor):
            for _, item_type, canonical_text in rows:
                if canonical_text:
                    dest[item_type].add(canonical_text)

    clicks = select(
        SentenceLearningRecord.id,
        SentenceLearningRecord.word_clicks,
        SentenceLearningRecord.phrase_clicks,
    ).where(
        SentenceLearningRecord.user_id == user_id,
        SentenceLearningRecord.learning_language == learning_language,
    )
    historical = select(
        SentenceReviewItem.id, SentenceReviewItem.highlighted_items
    ).where(
        SentenceReviewItem.user_id == user_id,
        SentenceReviewItem.learning_language == learning_language,
    )
    observations = [
        (clicks, SentenceLearningRecord.id),
        (historical, SentenceReviewItem.id),
    ]
    for statement, id_column in observations:
        async for rows in _batches(db, statement, id_column):
            for _, *groups in rows:
                for values in groups:
                    for value in values or ():
                        identity = try_canonicalize_lexical_item(
                            value, learning_language
                        )
                        if identity is not None:
                            unfamiliar[identity.item_type].add(identity.canonical_text)
    return (
        unfamiliar["word"] - mastered["word"],
        unfamiliar["phrase"] - mastered["phrase"],
        mastered["word"],
        mastered["phrase"],
    )


def _canonical_entries(
    words: Iterable[str], phrases: Iterable[str]
) -> HighlightEntries:
    return HighlightEntries(words=sorted(words), phrases=sorted(phrases))


def _project_wordbook_entries(
    wordbook: HighlightEntries,
    unfamiliar: HighlightEntries,
    mastered: HighlightEntries,
) -> HighlightEntries:
    return HighlightEntries(
        words=sorted(set(wordbook.words) - set(unfamiliar.words) - set(mastered.words)),
        phrases=sorted(
            set(wordbook.phrases) - set(unfamiliar.phrases) - set(mastered.phrases)
        ),
    )


def _revision_payload(
    *,
    learning_language: str,
    wordbook: HighlightEntries,
    unfamiliar: HighlightEntries,
    mastered: HighlightEntries,
) -> str:
    canonical = json.dumps(
        {
            "schema_version": HIGHLIGHT_STATE_SCHEMA_VERSION,
            "learning_language": learning_language,
            "wordbook": wordbook.model_dump(mode="json"),
            "unfamiliar": unfamiliar.model_dump(mode="json"),
            "mastered": mastered.model_dump(mode="json"),
        },
        ensure_ascii=False,
        separators=(",", ":"),
        sort_keys=True,
    )
    digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    return f"v3:sha256:{digest}"


def highlight_state_etag(revision: str) -> str:
    digest = revision.removeprefix("v3:sha256:")
    return f'W/"highlight-state-v3-{digest}"'


class HighlightStateService:
    def __init__(self) -> None:
        self._locks: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()
        self._locks_guard = asyncio.Lock()

    async def _lock_for(self, key: str) -> asyncio.Lock:
        async with self._locks_guard:
            return self._locks.setdefault(key, asyncio.Lock())

    async def get_snapshot(
        self,
        db: AsyncSession,
        user_id: str,
        learning_language: str,
    ) -> HighlightStateResponse:
        version = await cache_service.get_version("highlight", user_id)
        key = cache_service.namespaced(
            "learning",
            "highlight-state-v3",
            "u",
            user_id,
            learning_language,
            "ver",
            str(version),
        )
        cached = await cache_service.get(key)
        if cached is not None:
            return HighlightStateResponse.model_validate(cached)

        lock = await self._lock_for(key)
        async with lock:
            cached = await cache_service.get(key)
            if cached is not None:
                return HighlightStateResponse.model_validate(cached)

            (
                wordbook_words,
                wordbook_phrases,
            ) = await wordbook_settings_service.get_active_entries(
                db, user_id, learning_language
            )
            (
                unfamiliar_words,
                unfamiliar_phrases,
                mastered_words,
                mastered_phrases,
            ) = await _collect_unfamiliar_and_mastered(db, user_id, learning_language)

            wordbook_candidates = _canonical_entries(
                {canonicalize_text(word, learning_language) for word in wordbook_words},
                {
                    canonicalize_text(phrase, learning_language)
                    for phrase in wordbook_phrases
                },
            )
            unfamiliar = _canonical_entries(unfamiliar_words, unfamiliar_phrases)
            mastered = _canonical_entries(mastered_words, mastered_phrases)
            wordbook = _project_wordbook_entries(
                wordbook_candidates,
                unfamiliar,
                mastered,
            )
            snapshot = HighlightStateResponse(
                schema_version=HIGHLIGHT_STATE_SCHEMA_VERSION,
                learning_language=learning_language,
                revision=_revision_payload(
                    learning_language=learning_language,
                    wordbook=wordbook,
                    unfamiliar=unfamiliar,
                    mastered=mastered,
                ),
                generated_at=utc_now(),
                wordbook=wordbook,
                unfamiliar=unfamiliar,
                mastered=mastered,
            )
            await cache_service.set(
                key,
                snapshot.model_dump(mode="json"),
                ttl_seconds=HIGHLIGHT_STATE_CACHE_TTL_SECONDS,
            )
            return snapshot


highlight_state_service = HighlightStateService()
