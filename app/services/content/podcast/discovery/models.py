from __future__ import annotations

from dataclasses import dataclass
from typing import Literal


PodcastDiscoveryProviderId = Literal["apple", "podcast_index"]


@dataclass(frozen=True, slots=True)
class PodcastDiscoveryCategoryRef:
    slug: str
    name: str


@dataclass(frozen=True, slots=True)
class PodcastDiscoveryEntry:
    """Provider-neutral, actionable podcast discovery result.

    ``rss_url`` is deliberately the only discovery identity. Provider IDs may be
    retained as deprecated display compatibility fields, but they never drive
    subscription, playback, or persistence.
    """

    title: str
    rss_url: str
    author: str | None = None
    artwork_url: str | None = None
    description: str | None = None
    categories: tuple[PodcastDiscoveryCategoryRef, ...] = ()
    language: str | None = None
    episode_count: int | None = None
    explicit: bool | None = None
    is_subscribed: bool = False
    itunes_id: int | None = None


@dataclass(frozen=True, slots=True)
class PodcastSearchQuery:
    query: str
    limit: int
    category_slug: str | None
    allowed_languages: tuple[str, ...]
    allow_explicit: bool
    country: str = "US"


@dataclass(frozen=True, slots=True)
class PodcastTrendingQuery:
    limit: int
    category_slug: str | None
    allowed_languages: tuple[str, ...]
    allow_explicit: bool
    country: str = "US"
    since: int | None = None


@dataclass(frozen=True, slots=True)
class PodcastDiscoveryPolicy:
    """Provider-neutral discovery policy resolved from server configuration."""

    providers: tuple[PodcastDiscoveryProviderId, ...]
    allowed_languages: tuple[str, ...]
    allow_explicit: bool


@dataclass(frozen=True, slots=True)
class PodcastDiscoveryProviderDescriptor:
    """Internal provider state; not a client-facing provider catalog."""

    id: PodcastDiscoveryProviderId
    configured: bool
