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
    ReviewItem,
    SentenceLearningRecord,
    VocabLearningLog,
    WordProficiency,
)
from app.services.core.cache_service import cache_service
from app.services.learning.wordbook_parser import canonicalize_wordbook_entry
from app.services.learning.wordbook_settings_service import wordbook_settings_service

HIGHLIGHT_STATE_CACHE_TTL_SECONDS = 300
HIGHLIGHT_STATE_BATCH_SIZE = 500


def _add_candidate(value: object, words: set[str], phrases: set[str]) -> None:
    if not isinstance(value, str):
        return
    canonical = canonicalize_wordbook_entry(value)
    if len(canonical) < 2:
        return
    target = phrases if " " in canonical else words
    target.add(canonical)


def _add_candidates(
    values: Iterable[object] | None, words: set[str], phrases: set[str]
) -> None:
    for value in values or ():
        _add_candidate(value, words, phrases)


async def _collect_unfamiliar_and_mastered(
    db: AsyncSession, user_id: str
) -> tuple[set[str], set[str], set[str], set[str]]:
    unfamiliar_words: set[str] = set()
    unfamiliar_phrases: set[str] = set()
    mastered_words: set[str] = set()
    mastered_phrases: set[str] = set()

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
                    VocabLearningLog.user_id == user_id, VocabLearningLog.id > cursor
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
                select(ReviewItem.id, ReviewItem.highlighted_items)
                .where(ReviewItem.user_id == user_id, ReviewItem.id > cursor)
                .order_by(ReviewItem.id)
                .limit(HIGHLIGHT_STATE_BATCH_SIZE)
            )
        ).all()
        if not rows:
            break
        for row in rows:
            _add_candidates(row.highlighted_items, unfamiliar_words, unfamiliar_phrases)
        cursor = rows[-1].id

    cursor = 0
    while True:
        rows = (
            await db.execute(
                select(WordProficiency.id, WordProficiency.word, WordProficiency.status)
                .where(WordProficiency.user_id == user_id, WordProficiency.id > cursor)
                .order_by(WordProficiency.id)
                .limit(HIGHLIGHT_STATE_BATCH_SIZE)
            )
        ).all()
        if not rows:
            break
        for row in rows:
            _add_candidate(row.word, unfamiliar_words, unfamiliar_phrases)
            if row.status == "mastered":
                _add_candidate(row.word, mastered_words, mastered_phrases)
        cursor = rows[-1].id

    return (
        unfamiliar_words,
        unfamiliar_phrases,
        mastered_words,
        mastered_phrases,
    )


def _revision_payload(
    *,
    wordbook: HighlightEntries,
    unfamiliar: HighlightEntries,
    mastered: HighlightEntries,
) -> str:
    canonical = json.dumps(
        {
            "wordbook": wordbook.model_dump(mode="json"),
            "unfamiliar": unfamiliar.model_dump(mode="json"),
            "mastered": mastered.model_dump(mode="json"),
        },
        ensure_ascii=False,
        separators=(",", ":"),
        sort_keys=True,
    )
    return "sha256:" + hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def highlight_state_etag(revision: str) -> str:
    digest = revision.removeprefix("sha256:")
    return f'W/"highlight-state-{digest}"'


class HighlightStateService:
    def __init__(self) -> None:
        self._locks: dict[str, asyncio.Lock] = {}
        self._locks_guard = asyncio.Lock()

    async def _lock_for(self, key: str) -> asyncio.Lock:
        async with self._locks_guard:
            return self._locks.setdefault(key, asyncio.Lock())

    async def get_snapshot(
        self, db: AsyncSession, user_id: str
    ) -> HighlightStateResponse:
        version = await cache_service.get_version("highlight", user_id)
        key = cache_service.namespaced(
            "learning", "highlight-state", "u", user_id, "ver", str(version)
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

            wordbook = HighlightEntries(
                words=sorted(set(wordbook_words)),
                phrases=sorted(set(wordbook_phrases)),
            )
            unfamiliar = HighlightEntries(
                words=sorted(unfamiliar_words),
                phrases=sorted(unfamiliar_phrases),
            )
            mastered = HighlightEntries(
                words=sorted(mastered_words),
                phrases=sorted(mastered_phrases),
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
