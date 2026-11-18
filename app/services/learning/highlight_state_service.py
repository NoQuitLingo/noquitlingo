import asyncio
import hashlib
import json
from collections.abc import Iterable

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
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
    LexicalItemKey,
    canonicalize_unique_lexical_items,
    try_canonicalize_lexical_item,
)
from app.services.learning.review_projection_service import effective_review_targets
from app.services.learning.wordbook_settings_service import wordbook_settings_service

HIGHLIGHT_STATE_CACHE_TTL_SECONDS = 300
HIGHLIGHT_STATE_BATCH_SIZE = 500
HIGHLIGHT_STATE_SCHEMA_VERSION = 2


def _add_candidate(value: object, words: set[str], phrases: set[str]) -> None:
    identity = try_canonicalize_lexical_item(value)
    if identity is None:
        return
    target = phrases if identity.item_type == "phrase" else words
    target.add(identity.canonical_text)


def _add_candidates(
    values: Iterable[object] | None,
    words: set[str],
    phrases: set[str],
) -> None:
    for value in values or ():
        _add_candidate(value, words, phrases)


async def _collect_mastered(
    db: AsyncSession,
    user_id: str,
) -> tuple[set[LexicalItemKey], set[str], set[str]]:
    keys: set[LexicalItemKey] = set()
    words: set[str] = set()
    phrases: set[str] = set()
    cursor = 0
    while True:
        rows = (
            await db.execute(
                select(
                    UserMasteredLexicalItem.id,
                    UserMasteredLexicalItem.item_type,
                    UserMasteredLexicalItem.canonical_text,
                )
                .where(
                    UserMasteredLexicalItem.user_id == user_id,
                    UserMasteredLexicalItem.id > cursor,
                )
                .order_by(UserMasteredLexicalItem.id)
                .limit(HIGHLIGHT_STATE_BATCH_SIZE)
            )
        ).all()
        if not rows:
            break
        for row in rows:
            identity = try_canonicalize_lexical_item(row.canonical_text)
            if identity is None:
                continue
            keys.add(identity.key)
            target = phrases if identity.item_type == "phrase" else words
            target.add(identity.canonical_text)
        cursor = rows[-1].id
    return keys, words, phrases


async def _collect_unfamiliar_and_mastered(
    db: AsyncSession,
    user_id: str,
) -> tuple[set[str], set[str], set[str], set[str]]:
    unfamiliar_words: set[str] = set()
    unfamiliar_phrases: set[str] = set()
    mastered_keys, mastered_words, mastered_phrases = await _collect_mastered(
        db,
        user_id,
    )

    cursor = 0
    while True:
        rows = (
            await db.execute(
                select(
                    SentenceLearningRecord.id,
                    SentenceLearningRecord.word_clicks,
                    SentenceLearningRecord.phrase_clicks,
                )
                .where(
                    SentenceLearningRecord.user_id == user_id,
                    SentenceLearningRecord.id > cursor,
                )
                .order_by(SentenceLearningRecord.id)
                .limit(HIGHLIGHT_STATE_BATCH_SIZE)
            )
        ).all()
        if not rows:
            break
        for row in rows:
            _add_candidates(row.word_clicks, unfamiliar_words, unfamiliar_phrases)
            _add_candidates(row.phrase_clicks, unfamiliar_words, unfamiliar_phrases)
        cursor = rows[-1].id

    cursor = 0
    while True:
        rows = (
            await db.execute(
                select(VocabLearningLog.id, VocabLearningLog.word)
                .where(
                    VocabLearningLog.user_id == user_id,
                    VocabLearningLog.id > cursor,
                )
                .order_by(VocabLearningLog.id)
                .limit(HIGHLIGHT_STATE_BATCH_SIZE)
            )
        ).all()
        if not rows:
            break
        for row in rows:
            _add_candidate(row.word, unfamiliar_words, unfamiliar_phrases)
        cursor = rows[-1].id

    cursor = 0
    while True:
        rows = (
            await db.execute(
                select(SentenceReviewItem.id, SentenceReviewItem.highlighted_items)
                .where(
                    SentenceReviewItem.user_id == user_id,
                    SentenceReviewItem.id > cursor,
                )
                .order_by(SentenceReviewItem.id)
                .limit(HIGHLIGHT_STATE_BATCH_SIZE)
            )
        ).all()
        if not rows:
            break
        for row in rows:
            _add_candidates(
                effective_review_targets(row.highlighted_items, mastered_keys),
                unfamiliar_words,
                unfamiliar_phrases,
            )
        cursor = rows[-1].id

    target_cursor = ""
    while True:
        rows = (
            await db.execute(
                select(ReadingReviewTarget.id, ReadingReviewTarget.lexical_key)
                .where(
                    ReadingReviewTarget.user_id == user_id,
                    ReadingReviewTarget.kind.in_(["word", "phrase"]),
                    ReadingReviewTarget.id > target_cursor,
                )
                .order_by(ReadingReviewTarget.id)
                .limit(HIGHLIGHT_STATE_BATCH_SIZE)
            )
        ).all()
        if not rows:
            break
        for row in rows:
            _add_candidate(row.lexical_key, unfamiliar_words, unfamiliar_phrases)
        target_cursor = rows[-1].id

    unfamiliar_words.difference_update(mastered_words)
    unfamiliar_phrases.difference_update(mastered_phrases)
    return (
        unfamiliar_words,
        unfamiliar_phrases,
        mastered_words,
        mastered_phrases,
    )


def _canonical_entries(
    words: Iterable[object], phrases: Iterable[object]
) -> HighlightEntries:
    canonical_words: set[str] = set()
    canonical_phrases: set[str] = set()
    for identity in canonicalize_unique_lexical_items([*words, *phrases]):
        target = (
            canonical_phrases if identity.item_type == "phrase" else canonical_words
        )
        target.add(identity.canonical_text)
    return HighlightEntries(
        words=sorted(canonical_words),
        phrases=sorted(canonical_phrases),
    )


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
    wordbook: HighlightEntries,
    unfamiliar: HighlightEntries,
    mastered: HighlightEntries,
) -> str:
    canonical = json.dumps(
        {
            "schema_version": HIGHLIGHT_STATE_SCHEMA_VERSION,
            "wordbook": wordbook.model_dump(mode="json"),
            "unfamiliar": unfamiliar.model_dump(mode="json"),
            "mastered": mastered.model_dump(mode="json"),
        },
        ensure_ascii=False,
        separators=(",", ":"),
        sort_keys=True,
    )
    digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    return f"v2:sha256:{digest}"


def highlight_state_etag(revision: str) -> str:
    digest = revision.removeprefix("v2:sha256:")
    return f'W/"highlight-state-v2-{digest}"'


class HighlightStateService:
    def __init__(self) -> None:
        self._locks: dict[str, asyncio.Lock] = {}
        self._locks_guard = asyncio.Lock()

    async def _lock_for(self, key: str) -> asyncio.Lock:
        async with self._locks_guard:
            return self._locks.setdefault(key, asyncio.Lock())

    async def get_snapshot(
        self,
        db: AsyncSession,
        user_id: str,
    ) -> HighlightStateResponse:
        version = await cache_service.get_version("highlight", user_id)
        key = cache_service.namespaced(
            "learning",
            "highlight-state-v2",
            "u",
            user_id,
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
            ) = await wordbook_settings_service.get_active_entries(db, user_id)
            (
                unfamiliar_words,
                unfamiliar_phrases,
                mastered_words,
                mastered_phrases,
            ) = await _collect_unfamiliar_and_mastered(db, user_id)

            wordbook_candidates = _canonical_entries(
                wordbook_words,
                wordbook_phrases,
            )
            unfamiliar = _canonical_entries(unfamiliar_words, unfamiliar_phrases)
            mastered = _canonical_entries(mastered_words, mastered_phrases)
            wordbook = _project_wordbook_entries(
                wordbook_candidates,
                unfamiliar,
                mastered,
            )
            snapshot = HighlightStateResponse(
                revision=_revision_payload(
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
