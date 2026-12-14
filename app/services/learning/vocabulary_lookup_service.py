from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal, Optional
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from fastapi import HTTPException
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
from app.services.learning.lexical_item import (
    LexicalItemIdentity,
    LexicalItemType,
    canonicalize_lexical_item,
)
from app.services.learning.source_admission import (
    accessible_learning_source_clauses,
    learning_book_id,
    learning_source_language,
    learning_source_revision,
    check_source_language,
)


LOOKUP_DUPLICATE_WINDOW = timedelta(seconds=60)
_LOOKUP_KEY_VERSION = "v2"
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
    identity: LexicalItemIdentity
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
    learning_language: str,
    item_type: LexicalItemType,
    canonical_text: str,
    source_type: str,
    source_id: Optional[str],
    context_sentence: Optional[str],
) -> str:
    identity = json.dumps(
        [
            _LOOKUP_KEY_VERSION,
            learning_language,
            item_type,
            canonical_text,
            _identity_text(source_type),
            canonicalize_lookup_source_id(source_id) or "",
            _identity_text(context_sentence),
        ],
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(identity.encode("utf-8")).hexdigest()


async def verify_lookup_source(
    db: AsyncSession,
    *,
    user_id: str,
    source_id: str | None,
    learning_language: str,
    source_type: str,
    content_revision: str | None = None,
    context_sentence: str | None = None,
) -> None:
    """Fence indexed material before vocabulary locks. Client-only sources have no Unit."""
    from app.services.learning.reading_target_review_service import (
        lock_source_publication,
    )

    source_id = canonicalize_lookup_source_id(source_id)
    source_type = _identity_text(source_type)
    if source_type in {"audiobook", "podcast", "comic", "pdf"}:
        if not content_revision or not source_id:
            raise HTTPException(422, "learning_source_revision_required")
        # Players log the episode or opaque chapter, visual readers the document.
        # None of these is a sentence locator plus book checksum.
        if source_type == "audiobook":
            from app.services.learning.media_lookup import audiobook_lookup_language

            language = await audiobook_lookup_language(
                db, user_id=user_id, track_id=source_id, revision=content_revision
            )
        elif source_type == "podcast":
            from app.services.learning.media_lookup import podcast_lookup_language

            language = await podcast_lookup_language(
                db, source_id, content_revision, context_sentence
            )
        else:
            from app.services.learning.visual_lookup import visual_lookup_language

            language = await visual_lookup_language(
                db,
                user_id=user_id,
                source_type=source_type,
                source_id=source_id,
                revision=content_revision,
            )
        check_source_language(language, learning_language)
        return
    managed = source_type in {"epub", "plain_text"} or (source_id or "").startswith(
        ("epub:", "plain_text:")
    )
    if managed and (not source_id or not content_revision):
        raise HTTPException(422, "learning_source_revision_required")
    if not managed and (not source_id or source_id.startswith(("http://", "https://"))):
        return
    indexed_id = await db.scalar(
        select(SourceItemUnit.source_item_id).where(
            SourceItemUnit.source_id == source_id
        )
    )
    if indexed_id is None:
        if content_revision is not None:
            raise HTTPException(409, "learning_source_revision_conflict")
        return
    item_id = await lock_source_publication(db, user_id, source_id)
    row = (
        await db.execute(
            select(
                SourceItemUnit.source_type,
                learning_source_language().label("content_language"),
                learning_source_revision().label("revision"),
            )
            .select_from(SourceItemUnit)
            .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
            .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
            .where(
                SourceItemUnit.source_id == source_id,
                SourceItem.id == item_id,
                *accessible_learning_source_clauses(user_id),
            )
        )
    ).one_or_none()
    if row is None or item_id != indexed_id:
        raise HTTPException(409, "learning_source_revision_conflict")
    if content_revision is not None and content_revision != row.revision:
        raise HTTPException(409, "learning_source_revision_conflict")
    if source_type in {"epub", "plain_text"} and row.source_type != source_type:
        raise HTTPException(409, "learning_source_type_conflict")
    check_source_language(row.content_language, learning_language)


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
    learning_language: str,
    source_id: str | None,
    after: tuple[int, int] | None,
    limit: int,
):
    lookup_count = func.sum(VocabLearningLog.lookup_count)
    first_id = func.min(VocabLearningLog.id)
    stmt = (
        select(
            VocabLearningLog.canonical_text.label("word"),
            VocabLearningLog.item_type,
            lookup_count.label("lookup_count"),
            func.max(VocabLearningLog.last_looked_up_at).label("last_looked_up_at"),
            first_id.label("first_id"),
        )
        .where(
            VocabLearningLog.user_id == user_id,
            VocabLearningLog.learning_language == learning_language,
        )
        .group_by(VocabLearningLog.item_type, VocabLearningLog.canonical_text)
    )
    if source_id:
        stmt = stmt.where(vocabulary_lookup_source_clause(user_id, source_id))
    if after is not None:
        count, log_id = after
        # The cursor must name a group of the same account, language and source.
        anchor = await db.scalar(
            stmt.having(first_id == log_id, lookup_count == count).with_only_columns(
                first_id
            )
        )
        if anchor is None:
            raise HTTPException(409, "vocabulary_cursor_changed")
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
    learning_language: str,
    item_type: LexicalItemType,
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
    identity = canonicalize_lexical_item(word, learning_language, item_type=item_type)
    normalized_source_type = _identity_text(source_type) or "sentence_study"
    normalized_source_id = canonicalize_lookup_source_id(source_id)
    # Only the key is normalized. Preserve the original selection and source text.
    original_context = context_sentence or ""
    normalized_source_title = source_title_service.normalize_source_title_hint(
        normalized_source_type,
        _display_text(source_title),
    )
    normalized_chapter_title = _display_text(chapter_title) or None
    lookup_key = build_vocabulary_lookup_key(
        learning_language=learning_language,
        item_type=identity.item_type,
        canonical_text=identity.canonical_text,
        source_type=normalized_source_type,
        source_id=normalized_source_id,
        context_sentence=original_context,
    )

    existing = await db.scalar(
        select(VocabLearningLog)
        .where(
            VocabLearningLog.user_id == user_id,
            VocabLearningLog.lookup_key == lookup_key,
            VocabLearningLog.learning_language == learning_language,
            VocabLearningLog.item_type == item_type,
            VocabLearningLog.canonical_text == identity.canonical_text,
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
            identity=identity,
            status=status,
            record_id=existing.id,
            lookup_count=lookup_count,
            first_looked_up_at=first_at,
            last_looked_up_at=last_at,
            changed=changed,
            word=existing.word,
            source_type=normalized_source_type,
            source_id=normalized_source_id,
            context_sentence=existing.context_sentence or "",
            source_title=existing.source_title_snapshot,
            chapter_title=existing.chapter_title_snapshot,
        )

    entry = VocabLearningLog(
        user_id=user_id,
        learning_language=learning_language,
        item_type=identity.item_type,
        canonical_text=identity.canonical_text,
        word=word,
        lookup_key=lookup_key,
        lookup_count=1,
        source_type=normalized_source_type,
        source_id=normalized_source_id,
        context_sentence=original_context,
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
            learning_language=learning_language,
            item_type=item_type,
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
        identity=identity,
        status="logged",
        record_id=record_id,
        lookup_count=1,
        first_looked_up_at=recorded_at,
        last_looked_up_at=recorded_at,
        changed=True,
        word=word,
        source_type=normalized_source_type,
        source_id=normalized_source_id,
        context_sentence=original_context,
        source_title=normalized_source_title,
        chapter_title=normalized_chapter_title,
    )
