"""Read-only library context used by the Assistant and other authenticated clients."""

from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.datetime_utils import ensure_utc_datetime
from app.core.db import get_db
from app.models.core.language_schemas import LearningLanguage
from app.models.assistant.learning import (
    ChapterLocation,
    DueWord,
    Highlight,
    ListeningHistoryEntry,
    VocabularyLookup,
)
from app.services.content.podcast.listening_history import (
    read_accessible_episode,
    read_listening_history,
)
from app.services.learning.context_reads import (
    read_due_words,
    read_highlights,
    read_location,
)
from app.services.learning.vocabulary_lookup_service import (
    read_vocabulary_lookup_ranking,
)


def _private(response: Response):
    response.headers["Cache-Control"] = "private, no-store"


router = APIRouter(
    prefix="/api/learning/context",
    tags=["learning-context"],
    dependencies=[Depends(_private)],
)
User = Annotated[str, Depends(get_current_user_id)]
Database = Annotated[AsyncSession, Depends(get_db)]
Limit = Annotated[int, Query(ge=1, le=20)]
Source = Annotated[str | None, Query(max_length=256)]


class HighlightPage(BaseModel):
    items: list[Highlight]
    next_at: datetime | None
    next_id: str | None


class DueWordPage(BaseModel):
    items: list[DueWord]
    next_at: datetime | None
    next_id: str | None


class VocabularyRankingPage(BaseModel):
    learning_language: LearningLanguage
    items: list[VocabularyLookup]
    next_count: int | None
    next_id: int | None


@router.get("/vocabulary-rankings")
async def vocabulary_rankings(
    learning_language: LearningLanguage,
    db: Database,
    user_id: User,
    source_id: Source = None,
    limit: Limit = 10,
    after_count: Annotated[int | None, Query(ge=1, le=9_007_199_254_740_991)] = None,
    after_id: Annotated[int | None, Query(ge=1, le=2_147_483_647)] = None,
) -> VocabularyRankingPage:
    if (after_count is None) != (after_id is None):
        raise HTTPException(422, "Incomplete continuation")
    rows = await read_vocabulary_lookup_ranking(
        db,
        user_id,
        learning_language=learning_language,
        source_id=source_id,
        after=(after_count, after_id)
        if after_count is not None and after_id is not None
        else None,
        limit=limit,
    )
    last = rows[limit - 1] if len(rows) > limit else None
    return VocabularyRankingPage(
        learning_language=learning_language,
        items=[
            VocabularyLookup(
                learning_language=learning_language,
                item_type=row.item_type,
                word=row.word[:768],
                last_looked_up_at=ensure_utc_datetime(
                    row.last_looked_up_at
                ).isoformat(),
                lookup_count=row.lookup_count,
            )
            for row in rows[:limit]
        ],
        next_count=last.lookup_count if last else None,
        next_id=last.first_id if last else None,
    )


class PodcastHistoryPage(BaseModel):
    items: list[ListeningHistoryEntry]
    next_at: datetime | None
    next_id: int | None


class PodcastTranscriptSource(BaseModel):
    title: str
    feed_title: str
    revision: str | None


@router.get("/podcast-history")
async def podcast_history(
    db: Database,
    user_id: User,
    limit: Limit = 10,
    before_at: datetime | None = None,
    before_id: Annotated[int | None, Query(ge=1)] = None,
) -> PodcastHistoryPage:
    if (before_at is None) != (before_id is None):
        raise HTTPException(422, "Incomplete continuation")
    items, next_position = await read_listening_history(
        db,
        user_id,
        (before_at, before_id)
        if before_at is not None and before_id is not None
        else None,
        limit,
    )
    return PodcastHistoryPage(
        items=items,
        next_at=next_position[0] if next_position else None,
        next_id=next_position[1] if next_position else None,
    )


@router.get("/podcast-transcript-source/{episode_id}")
async def podcast_transcript_source(
    db: Database, user_id: User, episode_id: int
) -> PodcastTranscriptSource:
    row = await read_accessible_episode(db, user_id, episode_id)
    if row is None:
        raise HTTPException(404, "Episode unavailable")
    return PodcastTranscriptSource(
        title=row.title, feed_title=row.feed_title, revision=row.transcript_revision
    )


@router.get("/chapter-location")
async def chapter_location(
    db: Database,
    user_id: User,
    source_id: Annotated[str, Query(min_length=1, max_length=256)],
) -> ChapterLocation | None:
    return await read_location(db, user_id, source_id)


@router.get("/highlights")
async def highlights(
    learning_language: LearningLanguage,
    db: Database,
    user_id: User,
    query: Annotated[str, Query(max_length=96)] = "",
    source_id: Source = None,
    limit: Limit = 8,
    before_at: datetime | None = None,
    before_id: Annotated[str | None, Query(max_length=64)] = None,
) -> HighlightPage:
    rows, after = await read_highlights(
        db,
        user_id,
        learning_language=learning_language,
        query=query.strip(),
        source_id=source_id,
        limit=limit,
        before=(before_at, before_id) if before_at is not None and before_id else None,
    )
    return HighlightPage(
        items=rows,
        next_at=after[0] if after else None,
        next_id=after[1] if after else None,
    )


@router.get("/due-words")
async def due_words(
    learning_language: LearningLanguage,
    db: Database,
    user_id: User,
    source_id: Source = None,
    limit: Limit = 10,
    after_at: datetime | None = None,
    after_id: Annotated[str | None, Query(max_length=64)] = None,
) -> DueWordPage:
    rows, after = await read_due_words(
        db,
        user_id,
        source_id,
        (after_at, after_id) if after_at is not None and after_id else None,
        limit,
        learning_language=learning_language,
    )
    return DueWordPage(
        items=rows,
        next_at=after[0] if after else None,
        next_id=after[1] if after else None,
    )
