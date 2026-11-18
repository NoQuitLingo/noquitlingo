"""Explicit metadata projections and full-content reads for Podcast episodes."""

from collections.abc import Mapping
from dataclasses import dataclass, fields
from datetime import datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Load
from sqlalchemy.sql.elements import Label

from app.models.content.podcast_orm import PodcastEpisode


@dataclass(frozen=True)
class PodcastEpisodeSummary:
    """Episode metadata only; transcript bodies are deliberately not available."""

    id: int
    feed_id: int
    guid: str
    title: str
    description: str | None
    audio_url: str
    file_size: int | None
    duration_seconds: int | None
    chapters: list[dict] | None
    chapters_source_url: str | None
    image_url: str | None
    published_at: datetime | None
    transcript_status: str
    transcript_revision: str
    created_at: datetime


def episode_summary_columns() -> tuple[Label[Any], ...]:
    """Select labeled scalar/metadata columns, never either transcript body."""

    return tuple(
        getattr(PodcastEpisode, field.name).label(f"episode__{field.name}")
        for field in fields(PodcastEpisodeSummary)
    )


def episode_summary_from_row(row: Mapping[str, Any]) -> PodcastEpisodeSummary:
    """Consume a result.mappings() row, including rows joined to other entities."""

    return PodcastEpisodeSummary(
        **{
            field.name: row[f"episode__{field.name}"]
            for field in fields(PodcastEpisodeSummary)
        }
    )


def episode_content_options() -> Load:
    """Opt an ORM episode query into both deferred transcript columns."""

    return Load(PodcastEpisode).undefer_group("podcast_episode_content")


async def get_episode_content(
    db: AsyncSession, episode_id: int
) -> PodcastEpisode | None:
    """Read full content, even if this session already holds a metadata-only row.

    This is a data-loading boundary, not an authorization check. Callers retain
    their existing access, revision and locking rules. Session.get with options
    is insufficient here because an identity-map hit can skip the query.
    """

    result = await db.execute(
        select(PodcastEpisode)
        .where(PodcastEpisode.id == episode_id)
        .options(episode_content_options())
    )
    return result.scalar_one_or_none()
