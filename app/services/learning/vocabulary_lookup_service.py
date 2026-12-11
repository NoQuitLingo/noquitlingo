from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal, Optional
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.models.orm import (
    ContentSource,
    SourceItem,
    SourceItemUnit,
    VocabLearningLog,
)
from app.services.content.subscription import source_title_service
from app.services.learning.lexical_item import canonicalize_lexical_item
from app.services.learning.source_admission import (
    accessible_learning_source_clauses,
    learning_book_id,
)


LOOKUP_DUPLICATE_WINDOW = timedelta(seconds=60)
_LOOKUP_KEY_VERSION = 1
_TRACKING_QUERY_KEYS = {
    "fbclid",
    "gclid",
    "mc_cid",
    "mc_eid",
    "ref",
    "ref_src",
}


@dataclass(frozen=True)
class VocabularyLookupWriteResult:
    status: Literal["logged", "repeat_recorded", "duplicate_skipped"]
    record_id: int
    lookup_count: int
    first_looked_up_at: datetime
    last_looked_up_at: datetime
    changed: bool
    word: str
    source_type: str
    source_id: Optional[str]
    context_sentence: str
    source_title: Optional[str]
    chapter_title: Optional[str]


def _display_text(value: Optional[str]) -> str:
    return unicodedata.normalize("NFKC", value or "").strip()


def _identity_text(value: Optional[str]) -> str:
    return " ".join(_display_text(value).lower().split())


def _youtube_video_id(source_id: str) -> str:
    try:
        parsed = urlsplit(source_id)
    except ValueError:
        return ""
    hostname = (parsed.hostname or "").lower()
    for prefix in ("www.", "m."):
        if hostname.startswith(prefix):
            hostname = hostname[len(prefix) :]
    path_parts = [part for part in parsed.path.split("/") if part]
    if hostname == "youtu.be":
        return path_parts[0].strip() if path_parts else ""
    if hostname != "youtube.com" and not hostname.endswith(".youtube.com"):
        return ""
    if parsed.path == "/watch":
        return (
            dict(parse_qsl(parsed.query, keep_blank_values=True)).get("v", "").strip()
        )
    if len(path_parts) > 1 and path_parts[0] in {"embed", "live", "shorts"}:
        return path_parts[1].strip()
    return ""


def canonicalize_lookup_source_id(value: Optional[str]) -> Optional[str]:
    source_id = _display_text(value)
    if not source_id:
        return None
    if not re.match(r"^https?://", source_id, flags=re.IGNORECASE):
        return source_id

    try:
        parsed = urlsplit(source_id)
    except ValueError:
        return source_id

    youtube_id = _youtube_video_id(source_id)
    if youtube_id:
        return f"https://www.youtube.com/watch?v={youtube_id}"

    query = sorted(
        (key, item_value)
        for key, item_value in parse_qsl(parsed.query, keep_blank_values=True)
        if not key.lower().startswith("utm_")
        and key.lower() not in _TRACKING_QUERY_KEYS
    )
    path = parsed.path
    if len(path) > 1:
        path = path.rstrip("/")
    return urlunsplit(
        (
            parsed.scheme.lower(),
            parsed.netloc.lower(),
            path,
            urlencode(query),
            "",
        )
    )


def build_vocabulary_lookup_key(
    *,
    word: str,
    source_type: str,
    source_id: Optional[str],
    context_sentence: Optional[str],
) -> str:
    identity = json.dumps(
        [
            _LOOKUP_KEY_VERSION,
            canonicalize_lexical_item(word).canonical_text,
            _identity_text(source_type),
            canonicalize_lookup_source_id(source_id) or "",
            _identity_text(context_sentence),
        ],
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(identity.encode("utf-8")).hexdigest()


def vocabulary_lookup_source_clause(user_id: str, source_id: str):
    book_id = learning_book_id(source_id)
    if book_id is None:
        return VocabLearningLog.source_id == source_id

    chapter_ids = (
        select(SourceItemUnit.source_id)
        .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(SourceItem.id == book_id, *accessible_learning_source_clauses(user_id))
    )
    return VocabLearningLog.source_id.in_(chapter_ids)


async def read_vocabulary_lookup_ranking(
    db: AsyncSession,
    user_id: str,
    *,
    source_id: str | None,
    after: tuple[int, int] | None,
    limit: int,
):
    lookup_count = func.sum(VocabLearningLog.lookup_count)
    first_id = func.min(VocabLearningLog.id)
    stmt = (
        select(
            VocabLearningLog.word,
            lookup_count.label("lookup_count"),
            func.max(VocabLearningLog.last_looked_up_at).label("last_looked_up_at"),
            first_id.label("first_id"),
        )
        .where(VocabLearningLog.user_id == user_id)
        .group_by(VocabLearningLog.word)
    )
    if source_id:
        stmt = stmt.where(vocabulary_lookup_source_clause(user_id, source_id))
    if after is not None:
        count, log_id = after
        stmt = stmt.having(
            (lookup_count < count) | ((lookup_count == count) & (first_id > log_id))
        )
    results = await db.execute(
        stmt.order_by(lookup_count.desc(), first_id).limit(limit + 1)
    )
    return results.all()


async def record_vocabulary_lookup(
    *,
    db: AsyncSession,
    user_id: str,
    word: str,
    source_type: str = "sentence_study",
    source_id: Optional[str] = None,
    context_sentence: Optional[str] = None,
    source_title: Optional[str] = None,
    chapter_title: Optional[str] = None,
    audio_timestamp: Optional[float] = None,
    now: Optional[datetime] = None,
    commit: bool = True,
    _retry_on_conflict: bool = True,
) -> VocabularyLookupWriteResult:
    recorded_at = ensure_utc_datetime(now) or utc_now()
    normalized_word = canonicalize_lexical_item(word).canonical_text
    normalized_source_type = _identity_text(source_type) or "sentence_study"
    normalized_source_id = canonicalize_lookup_source_id(source_id)
    normalized_context = _display_text(context_sentence)
    normalized_source_title = source_title_service.normalize_source_title_hint(
        normalized_source_type,
        _display_text(source_title),
    )
    normalized_chapter_title = _display_text(chapter_title) or None
    lookup_key = build_vocabulary_lookup_key(
        word=normalized_word,
        source_type=normalized_source_type,
        source_id=normalized_source_id,
        context_sentence=normalized_context,
    )

    existing = await db.scalar(
        select(VocabLearningLog)
        .where(
            VocabLearningLog.user_id == user_id,
            VocabLearningLog.lookup_key == lookup_key,
        )
        .with_for_update()
    )
    if existing is not None:
        first_at = ensure_utc_datetime(existing.first_looked_up_at) or recorded_at
        last_at = (
            ensure_utc_datetime(existing.last_looked_up_at)
            or ensure_utc_datetime(existing.created_at)
            or first_at
        )
        lookup_count = max(1, int(existing.lookup_count or 1))
        changed = False

        existing_source_title = source_title_service.normalize_source_title_hint(
            normalized_source_type,
            existing.source_title_snapshot,
        )
        if existing.source_title_snapshot and existing_source_title is None:
            existing.source_title_snapshot = None
            changed = True
        if not existing.source_title_snapshot and normalized_source_title:
            existing.source_title_snapshot = normalized_source_title
            changed = True
        if not existing.chapter_title_snapshot and normalized_chapter_title:
            existing.chapter_title_snapshot = normalized_chapter_title
            changed = True

        if recorded_at - last_at >= LOOKUP_DUPLICATE_WINDOW:
            lookup_count += 1
            last_at = recorded_at
            existing.lookup_count = lookup_count
            existing.last_looked_up_at = recorded_at
            status: Literal["logged", "repeat_recorded", "duplicate_skipped"] = (
                "repeat_recorded"
            )
            changed = True
        else:
            status = "duplicate_skipped"

        if changed:
            if commit:
                await db.commit()
            else:
                await db.flush()

        return VocabularyLookupWriteResult(
            status=status,
            record_id=existing.id,
            lookup_count=lookup_count,
            first_looked_up_at=first_at,
            last_looked_up_at=last_at,
            changed=changed,
            word=normalized_word,
            source_type=normalized_source_type,
            source_id=normalized_source_id,
            context_sentence=normalized_context,
            source_title=existing.source_title_snapshot,
            chapter_title=existing.chapter_title_snapshot,
        )

    entry = VocabLearningLog(
        user_id=user_id,
        word=normalized_word,
        lookup_key=lookup_key,
        lookup_count=1,
        source_type=normalized_source_type,
        source_id=normalized_source_id,
        context_sentence=normalized_context,
        source_title_snapshot=normalized_source_title,
        chapter_title_snapshot=normalized_chapter_title,
        audio_timestamp=audio_timestamp,
        first_looked_up_at=recorded_at,
        last_looked_up_at=recorded_at,
        created_at=recorded_at,
    )
    try:
        if commit:
            db.add(entry)
            await db.flush()
            record_id = entry.id
            await db.commit()
        else:
            async with db.begin_nested():
                db.add(entry)
                await db.flush()
                record_id = entry.id
    except IntegrityError:
        if commit:
            await db.rollback()
        if not _retry_on_conflict:
            raise
        return await record_vocabulary_lookup(
            db=db,
            user_id=user_id,
            word=word,
            source_type=source_type,
            source_id=source_id,
            context_sentence=context_sentence,
            source_title=source_title,
            chapter_title=chapter_title,
            audio_timestamp=audio_timestamp,
            now=recorded_at,
            commit=commit,
            _retry_on_conflict=False,
        )

    return VocabularyLookupWriteResult(
        status="logged",
        record_id=record_id,
        lookup_count=1,
        first_looked_up_at=recorded_at,
        last_looked_up_at=recorded_at,
        changed=True,
        word=normalized_word,
        source_type=normalized_source_type,
        source_id=normalized_source_id,
        context_sentence=normalized_context,
        source_title=normalized_source_title,
        chapter_title=normalized_chapter_title,
    )
