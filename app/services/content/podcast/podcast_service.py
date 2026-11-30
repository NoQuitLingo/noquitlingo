"""
Podcast Service.
Handles iTunes search, RSS feed parsing, subscriptions, and OPML import/export.

Uses the Shared Feed Model:
- PodcastFeed: Global feed metadata (no user_id)
- PodcastFeedSubscription: User <-> Feed many-to-many
- PodcastEpisodeProgress: authoritative current position and sticky completion per episode
"""

import logging
from dataclasses import dataclass
from datetime import datetime
from typing import List, Optional, Dict, Any, Tuple
from urllib.parse import urlsplit
from xml.etree import ElementTree as ET

from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.datetime_utils import utc_now
from app.db.capabilities import capabilities_for_session
from app.db.pragmas import begin_sqlite_write
from app.db.upsert import insert_for_session, on_conflict_do_nothing_for_session
from app.models.content.podcast_orm import (
    PodcastFeed,
    PodcastFeedSubscription,
    PodcastEpisode,
    PodcastEpisodeProgress,
    PodcastListeningSession,
)
from app.services.content.podcast.episode_reads import (
    episode_summary_columns,
    episode_summary_from_row,
)
from app.services.content.podcast.podcast_upstream import (
    BROWSER_USER_AGENT,
    normalize_podcast_audio_url,
    send_upstream_request_with_retry,
)
from app.services.content.podcast.url_policy import (
    UnsafePodcastUrlError,
    normalize_podcast_url_identity,
)
from app.services.content.podcast.podcast_favorite_service import PodcastFavoriteService
from app.services.content.podcast.podcast_feed_service import (
    PodcastFeedService,
    build_episode_artwork_dict as _build_episode_artwork_dict,
    build_feed_artwork_dict as _build_feed_artwork_dict,
    build_episode_progress_fields,
)
from app.services.content.podcast.podcast_playback_state_service import (
    PodcastPlaybackStateService,
)
from app.services.content.podcast.podcast_playback_context_service import (
    podcast_playback_context_service,
)
from app.services.content.podcast.podcast_session_service import PodcastSessionService
from app.services.content.podcast.podcast_artwork_prewarm_service import (
    schedule_podcast_artwork_prewarm,
)

logger = logging.getLogger(__name__)


class InvalidOpmlError(ValueError):
    """The uploaded subscription file could not be parsed as XML."""


@dataclass(frozen=True)
class PodcastEpisodeMediaSource:
    """Stable database-owned inputs used to identify an enclosure."""

    audio_url: str
    file_size: int | None


class PodcastService:
    """Service for podcast management."""

    def __init__(self, artwork_prewarm_scheduler=None) -> None:
        self._artwork_prewarm_scheduler = (
            artwork_prewarm_scheduler or schedule_podcast_artwork_prewarm
        )
        self.feed = PodcastFeedService(
            artwork_prewarm_scheduler=self._artwork_prewarm_scheduler,
        )
        self.playback = PodcastPlaybackStateService()
        self.favorites = PodcastFavoriteService()
        self.sessions = PodcastSessionService(self.update_episode_state)

    # --- iTunes Search ---

    async def search_itunes(
        self,
        db: AsyncSession,
        query: str,
        user_id: Optional[str] = None,
        limit: int = 20,
        country: str = "US",
    ) -> List[Dict[str, Any]]:
        """Compatibility wrapper over the provider-neutral discovery service."""

        try:
            from app.services.content.podcast.discovery.models import (
                PodcastSearchQuery,
            )
            from app.services.content.podcast.discovery.policy import (
                podcast_discovery_policy_resolver,
            )
            from app.services.content.podcast.discovery.service import (
                podcast_discovery_service,
            )

            policy = await podcast_discovery_policy_resolver.resolve(db, user_id)
            entries = await podcast_discovery_service.search(
                db,
                user_id or "",
                policy,
                PodcastSearchQuery(
                    query=query,
                    limit=max(int(limit), 1),
                    category_slug=None,
                    allowed_languages=policy.allowed_languages,
                    allow_explicit=policy.allow_explicit,
                    country=country.upper(),
                ),
            )
            return [
                {
                    "itunes_id": entry.itunes_id,
                    "title": entry.title,
                    "author": entry.author,
                    "rss_url": entry.rss_url,
                    "artwork_url": entry.artwork_url,
                    "genre": entry.categories[0].name if entry.categories else None,
                    "episode_count": entry.episode_count,
                    "is_subscribed": entry.is_subscribed,
                }
                for entry in entries
            ]
        except Exception as error:
            logger.warning("Podcast discovery search failed: %s", type(error).__name__)
            return []

    # --- Feed Parsing ---

    async def parse_feed(self, rss_url: str) -> Dict[str, Any]:
        return await self.feed.parse_feed(rss_url)

    # --- Subscription Management (Shared Feed Model) ---

    async def get_or_create_feed(
        self, db: AsyncSession, rss_url: str, *, release_read_before_fetch: bool = False
    ) -> PodcastFeed:
        """Get or create a feed from RSS. Only read-only callers may release the transaction."""

        requested_url = str(rss_url or "").strip()
        feed = await self._find_feed_by_url_identity(db, requested_url)
        if feed is not None:
            return feed

        identity = normalize_podcast_url_identity(
            requested_url, allow_private=settings.PODCAST_ALLOW_PRIVATE_FEED_URLS
        )
        if release_read_before_fetch:
            await db.commit()
        parsed = await self.parse_feed(requested_url)
        feed_data = parsed["feed"]
        episodes_data = parsed["episodes"]
        feed, created = await self._insert_feed(
            db,
            rss_url=identity,
            title=feed_data["title"],
            description=feed_data["description"],
            author=feed_data["author"],
            image_url=feed_data["image_url"],
            website_url=feed_data["website_url"],
            category=feed_data["category"],
            episode_count=len(episodes_data),
            last_fetched_at=utc_now(),
        )
        if not created:
            # A subscription or preview won the canonical feed insert. Never
            # write episodes alongside another owner's queued import.
            return feed

        for ep_data in episodes_data:
            db.add(
                PodcastEpisode(
                    feed_id=feed.id,
                    guid=ep_data["guid"],
                    title=ep_data["title"],
                    description=ep_data["description"],
                    audio_url=ep_data["audio_url"],
                    file_size=ep_data.get("file_size"),
                    duration_seconds=ep_data["duration_seconds"],
                    rss_duration_seconds=ep_data["duration_seconds"],
                    chapters=ep_data.get("chapters"),
                    chapters_source_url=ep_data.get("chapters_source_url"),
                    image_url=ep_data["image_url"],
                    published_at=ep_data["published_at"],
                )
            )

        # The caller still owns the transaction. The prewarm only consumes
        # source URLs and writes the independent file cache, so it is safe to
        # schedule now without holding the DB session or delaying commit.
        self._schedule_artwork_prewarm(
            feed_source_url=feed.image_url,
            episode_source_urls=[ep_data.get("image_url") for ep_data in episodes_data],
        )
        return feed

    async def _find_feed_by_url_identity(
        self,
        db: AsyncSession,
        rss_url: str,
    ) -> PodcastFeed | None:
        """Find equivalent legacy URL spellings without changing stored data."""

        try:
            identity = normalize_podcast_url_identity(
                rss_url,
                allow_private=settings.PODCAST_ALLOW_PRIVATE_FEED_URLS,
            )
        except UnsafePodcastUrlError:
            return None

        exact = await db.scalar(
            select(PodcastFeed)
            .where(PodcastFeed.rss_url.in_({rss_url, identity}))
            .order_by(PodcastFeed.id)
            .limit(1)
        )
        if exact is not None:
            return exact

        result = await db.execute(
            select(PodcastFeed.id, PodcastFeed.rss_url).order_by(PodcastFeed.id)
        )
        for candidate in result:
            try:
                candidate_identity = normalize_podcast_url_identity(
                    candidate.rss_url,
                    allow_private=settings.PODCAST_ALLOW_PRIVATE_FEED_URLS,
                )
            except UnsafePodcastUrlError:
                continue
            if candidate_identity == identity:
                return await db.get(PodcastFeed, candidate.id)
        return None

    @staticmethod
    async def _insert_feed(
        db: AsyncSession, *, rss_url: str, **fields: Any
    ) -> Tuple[PodcastFeed, bool]:
        statement = on_conflict_do_nothing_for_session(
            insert_for_session(db, PodcastFeed).values(rss_url=rss_url, **fields),
            db,
            index_elements=[PodcastFeed.rss_url],
        )
        created = await db.scalar(statement.returning(PodcastFeed))
        if created is not None:
            return created, True
        existing = await db.execute(
            select(PodcastFeed).where(PodcastFeed.rss_url == rss_url)
        )
        return existing.scalar_one(), False

    @staticmethod
    async def _insert_subscription(
        db: AsyncSession, *, user_id: str, feed_id: int
    ) -> bool:
        statement = on_conflict_do_nothing_for_session(
            insert_for_session(db, PodcastFeedSubscription).values(
                user_id=user_id, feed_id=feed_id
            ),
            db,
            index_elements=[
                PodcastFeedSubscription.user_id,
                PodcastFeedSubscription.feed_id,
            ],
        )
        return (
            await db.scalar(statement.returning(PodcastFeedSubscription.feed_id))
            is not None
        )

    async def accept_subscription(
        self, db: AsyncSession, user_id: str, rss_url: str, *, title: str | None = None
    ) -> Tuple[PodcastFeed, bool]:
        """Save a subscription and any new import intent; the caller commits both."""
        identity = normalize_podcast_url_identity(
            rss_url, allow_private=settings.PODCAST_ALLOW_PRIVATE_FEED_URLS
        )
        if capabilities_for_session(db).dialect == "sqlite":
            await begin_sqlite_write(db)
        feed = await self._find_feed_by_url_identity(db, rss_url.strip())
        if feed is None:
            feed, _ = await self._insert_feed(
                db,
                rss_url=identity,
                title=(title or "").strip() or urlsplit(identity).netloc,
                episode_import_status="pending",
                episode_import_due_at=utc_now(),
            )
        is_new = await self._insert_subscription(db, user_id=user_id, feed_id=feed.id)
        return feed, is_new

    async def subscribe(
        self, db: AsyncSession, user_id: str, rss_url: str
    ) -> Tuple[PodcastFeed, bool]:
        """Subscribe during OPML import, retaining its synchronous RSS validation."""
        feed = await self.get_or_create_feed(
            db, rss_url, release_read_before_fetch=True
        )
        is_new = await self._insert_subscription(db, user_id=user_id, feed_id=feed.id)
        await db.commit()
        self._schedule_artwork_prewarm(feed_source_url=feed.image_url)
        return feed, is_new

    async def preview_feed(self, db: AsyncSession, rss_url: str) -> PodcastFeed:
        """
        Preview a feed (fetch and store, but don't subscribe).
        Returns the feed object.
        """
        feed = await self.get_or_create_feed(
            db, rss_url, release_read_before_fetch=True
        )
        await db.commit()
        await db.refresh(feed)
        self._schedule_artwork_prewarm(feed_source_url=feed.image_url)
        return feed

    def _schedule_artwork_prewarm(
        self,
        *,
        feed_source_url: str | None = None,
        episode_source_urls: list[str | None] | None = None,
    ) -> None:
        try:
            self._artwork_prewarm_scheduler(
                feed_source_url=feed_source_url,
                episode_source_urls=episode_source_urls or (),
            )
        except Exception as exc:
            logger.warning(
                "Podcast artwork prewarm scheduling failed: error_type=%s",
                type(exc).__name__,
            )

    async def unsubscribe(self, db: AsyncSession, user_id: str, feed_id: int) -> bool:
        """Remove user's subscription to a feed."""
        stmt = select(PodcastFeedSubscription).where(
            PodcastFeedSubscription.feed_id == feed_id,
            PodcastFeedSubscription.user_id == user_id,
        )
        result = await db.execute(stmt)
        subscription = result.scalar_one_or_none()

        if not subscription:
            return False

        await db.delete(subscription)
        await db.commit()
        return True

    async def get_subscriptions(
        self, db: AsyncSession, user_id: str
    ) -> List[Dict[str, Any]]:
        """
        Get all feeds that user is subscribed to, with persisted episode counts.
        """
        stmt = (
            select(PodcastFeed)
            .join(
                PodcastFeedSubscription,
                PodcastFeedSubscription.feed_id == PodcastFeed.id,
            )
            .where(PodcastFeedSubscription.user_id == user_id)
            .order_by(PodcastFeed.title)
        )

        result = await db.execute(stmt)
        feeds = result.scalars().all()

        subscriptions = []
        for feed in feeds:
            feed_dict = {
                "id": feed.id,
                "title": feed.title,
                "description": feed.description,
                "author": feed.author,
                "image_url": feed.image_url,
                "artwork": _build_feed_artwork_dict(feed.id, feed.image_url),
                "rss_url": feed.rss_url,
                "episode_count": int(feed.episode_count or 0),
                "episode_import_status": feed.episode_import_status,
            }
            subscriptions.append(feed_dict)

        return subscriptions

    async def get_feed_episode_count(self, db: AsyncSession, feed_id: int) -> int:
        """Get the persisted total episode count for a feed."""
        stmt = select(PodcastFeed.episode_count).where(PodcastFeed.id == feed_id)
        result = await db.execute(stmt)
        return int(result.scalar_one() or 0)

    async def get_feed_image_url(self, db: AsyncSession, feed_id: int) -> Optional[str]:
        """Get feed image URL by feed id."""
        stmt = select(PodcastFeed.image_url).where(PodcastFeed.id == feed_id)
        result = await db.execute(stmt)
        return result.scalar_one_or_none()

    async def get_episode_image_url(
        self, db: AsyncSession, episode_id: int
    ) -> Optional[str]:
        """Get episode image URL by episode id."""
        stmt = select(PodcastEpisode.image_url).where(PodcastEpisode.id == episode_id)
        result = await db.execute(stmt)
        return result.scalar_one_or_none()

    async def get_episode_audio_url(
        self, db: AsyncSession, episode_id: int
    ) -> Optional[str]:
        """Get episode audio URL by episode id."""
        stmt = select(PodcastEpisode.audio_url).where(PodcastEpisode.id == episode_id)
        result = await db.execute(stmt)
        return result.scalar_one_or_none()

    async def get_episode_media_source(
        self,
        db: AsyncSession,
        episode_id: int,
    ) -> PodcastEpisodeMediaSource | None:
        """Resolve the server-owned URL and revision inputs in one query."""

        stmt = select(PodcastEpisode.audio_url, PodcastEpisode.file_size).where(
            PodcastEpisode.id == episode_id
        )
        result = await db.execute(stmt)
        row = result.one_or_none()
        if row is None or not row.audio_url:
            return None
        return PodcastEpisodeMediaSource(
            audio_url=row.audio_url,
            file_size=row.file_size,
        )

    async def get_episodes_batch(
        self, db: AsyncSession, user_id: str, episode_ids: List[int]
    ) -> List[Dict[str, Any]]:
        """
        Get details for multiple episodes by ID.
        Includes user state (playback position).
        Used for downloads page to fetch metadata efficiently.
        """
        if not episode_ids:
            return []

        stmt = (
            select(*episode_summary_columns(), PodcastFeed, PodcastEpisodeProgress)
            .select_from(PodcastEpisode)
            .join(PodcastFeed, PodcastEpisode.feed_id == PodcastFeed.id)
            .outerjoin(
                PodcastEpisodeProgress,
                and_(
                    PodcastEpisodeProgress.episode_id == PodcastEpisode.id,
                    PodcastEpisodeProgress.user_id == user_id,
                ),
            )
            .where(PodcastEpisode.id.in_(episode_ids))
        )

        result = await db.execute(stmt)
        rows = result.mappings()

        episodes = []
        for row in rows:
            episode = episode_summary_from_row(row)
            feed = row["PodcastFeed"]
            progress = row["PodcastEpisodeProgress"]
            progress_fields = build_episode_progress_fields(episode, progress)
            ep_dict = {
                "episode": {
                    "id": episode.id,
                    "guid": episode.guid,
                    "title": episode.title,
                    "description": episode.description,
                    "audio_url": episode.audio_url,
                    "file_size": episode.file_size,
                    "duration_seconds": episode.duration_seconds,
                    "chapters": episode.chapters,
                    "image_url": episode.image_url,
                    "artwork": _build_episode_artwork_dict(
                        episode.id,
                        episode.image_url,
                    ),
                    "published_at": episode.published_at.isoformat()
                    if episode.published_at
                    else None,
                    "transcript_status": episode.transcript_status,
                    **progress_fields,
                },
                "feed": {
                    "id": feed.id,
                    "title": feed.title,
                    "image_url": feed.image_url,
                    "artwork": _build_feed_artwork_dict(feed.id, feed.image_url),
                },
            }
            episodes.append(ep_dict)

        return episodes

    async def get_feed_with_episodes(
        self,
        db: AsyncSession,
        user_id: str,
        feed_id: int,
        limit: int = 50,
        offset: int = 0,
        query: Optional[str] = None,
        progress_filter: str = "all",
    ) -> Optional[Dict[str, Any]]:
        return await self.feed.get_feed_with_episodes(
            db=db,
            user_id=user_id,
            feed_id=feed_id,
            limit=limit,
            offset=offset,
            query=query,
            progress_filter=progress_filter,
        )

    # --- Trending / Top Charts ---

    async def start_cache_refresher(self, initial_delay: int = 0):
        from app.services.content.podcast.discovery.service import (
            podcast_discovery_service,
        )

        await podcast_discovery_service.start_cache_refreshers(
            initial_delay=initial_delay
        )

    async def start_subscribed_feed_auto_refresher(
        self,
        interval_seconds: int,
        initial_delay: int = 0,
    ) -> None:
        await self.feed.start_subscribed_feed_auto_refresher(
            interval_seconds=interval_seconds,
            initial_delay=initial_delay,
        )

    async def refresh_trending_cache(self):
        from app.services.content.podcast.discovery.service import (
            podcast_discovery_service,
        )

        await podcast_discovery_service.refresh_apple_cache()

    async def _fetch_trending_upstream(
        self,
        category_id: Optional[str] = None,
        limit: int = 20,
        force_refresh: bool = False,
    ) -> List[Dict[str, Any]]:
        from app.services.content.podcast.discovery.service import (
            podcast_discovery_service,
        )

        return await podcast_discovery_service.fetch_apple_trending_raw(
            category_id=category_id,
            limit=limit,
            force_refresh=force_refresh,
        )

    async def get_trending_podcasts(
        self,
        db: AsyncSession,
        user_id: Optional[str] = None,
        category_id: Optional[str] = None,
        limit: int = 20,
    ) -> List[Dict[str, Any]]:
        results = await self._fetch_trending_upstream(
            category_id=category_id,
            limit=limit,
        )
        final_results = [dict(result) for result in results]
        if not user_id or not final_results:
            return final_results

        try:
            subscribed_result = await db.execute(
                select(PodcastFeed.rss_url)
                .join(
                    PodcastFeedSubscription,
                    PodcastFeedSubscription.feed_id == PodcastFeed.id,
                )
                .where(PodcastFeedSubscription.user_id == user_id)
            )
            subscribed_identities: set[str] = set()
            for rss_url in subscribed_result.scalars().all():
                try:
                    subscribed_identities.add(
                        normalize_podcast_url_identity(
                            rss_url,
                            allow_private=settings.PODCAST_ALLOW_PRIVATE_FEED_URLS,
                        )
                    )
                except UnsafePodcastUrlError:
                    continue
            for result in final_results:
                rss_url = result.get("rss_url")
                try:
                    result["is_subscribed"] = (
                        normalize_podcast_url_identity(
                            rss_url,
                            allow_private=settings.PODCAST_ALLOW_PRIVATE_FEED_URLS,
                        )
                        in subscribed_identities
                    )
                except (TypeError, UnsafePodcastUrlError):
                    result["is_subscribed"] = False
        except Exception as error:
            logger.warning(
                "Failed to check podcast chart subscriptions: %s", type(error).__name__
            )
        return final_results

    async def refresh_feed(self, db: AsyncSession, user_id: str, feed_id: int) -> int:
        return await self.feed.refresh_feed(db=db, user_id=user_id, feed_id=feed_id)

    async def update_episode_sizes(
        self, db: AsyncSession, episode_ids: List[int]
    ) -> Dict[int, int]:
        """
        Check and update file sizes for specified episodes using HEAD requests.
        Returns a map of {episode_id: file_size} for successful updates.
        """
        import asyncio

        if not episode_ids:
            return {}

        stmt = select(PodcastEpisode).where(PodcastEpisode.id.in_(episode_ids))
        result = await db.execute(stmt)
        episodes = result.scalars().all()

        updated_sizes = {}
        # Only check episodes that have no size or 0 size
        to_check = [ep for ep in episodes if not ep.file_size]

        if not to_check:
            return {}

        semaphore = asyncio.Semaphore(10)  # 10 concurrent requests

        async def check_size(ep):
            async with semaphore:
                client = None
                response = None
                try:
                    client, response = await send_upstream_request_with_retry(
                        method="HEAD",
                        audio_url=normalize_podcast_audio_url(ep.audio_url),
                        headers={"User-Agent": BROWSER_USER_AGENT},
                        episode_id=int(ep.id),
                    )
                    if response.status_code == 200:
                        cl = response.headers.get("content-length")
                        if cl and cl.isdigit():
                            size = int(cl)
                            ep.file_size = size
                            updated_sizes[ep.id] = size
                except Exception as error:
                    logger.warning(
                        "Failed to check size for ep %s: %s",
                        ep.id,
                        type(error).__name__,
                    )
                finally:
                    if response is not None:
                        await response.aclose()
                    if client is not None:
                        await client.aclose()

        await asyncio.gather(*(check_size(ep) for ep in to_check))

        if updated_sizes:
            await db.commit()

        return updated_sizes

    # --- OPML Import/Export ---

    def parse_opml(self, opml_content: str) -> List[Dict[str, str]]:
        """
        Parse OPML file content and extract podcast feeds.
        Returns list of {title, rss_url}.
        """
        try:
            root = ET.fromstring(opml_content)
        except ET.ParseError as exc:
            raise InvalidOpmlError("Invalid OPML format") from exc

        feeds = []
        for outline in root.iter("outline"):
            xml_url = outline.get("xmlUrl")
            if xml_url:
                feeds.append(
                    {
                        "title": outline.get("text")
                        or outline.get("title")
                        or "Unknown",
                        "rss_url": xml_url,
                    }
                )
        return feeds

    async def import_opml(
        self, db: AsyncSession, user_id: str, opml_content: str
    ) -> Dict[str, Any]:
        """
        Import podcasts from OPML file.
        Returns summary of imported/skipped feeds.
        """
        feeds = self.parse_opml(opml_content)

        imported = 0
        skipped = 0
        errors = []

        for feed_info in feeds:
            try:
                _feed, is_new_subscription = await self.subscribe(
                    db, user_id, feed_info["rss_url"]
                )
                if is_new_subscription:
                    imported += 1
                else:
                    skipped += 1
            except Exception as e:
                errors.append(
                    {
                        "title": feed_info["title"],
                        "error": str(e),
                        "rss_url": feed_info["rss_url"],
                    }
                )
                skipped += 1

        return {
            "total": len(feeds),
            "imported": imported,
            "skipped": skipped,
            "errors": errors,
        }

    async def export_opml(self, db: AsyncSession, user_id: str) -> str:
        """Generate OPML file content from user's subscriptions."""
        feeds = await self.get_subscriptions(db, user_id)

        root = ET.Element("opml", version="2.0")
        head = ET.SubElement(root, "head")
        title = ET.SubElement(head, "title")
        title.text = "Podcast Subscriptions"

        body = ET.SubElement(root, "body")
        for feed in feeds:
            feed_title = (
                feed.get("title", "")
                if isinstance(feed, dict)
                else getattr(feed, "title", "")
            )
            feed_rss_url = (
                feed.get("rss_url", "")
                if isinstance(feed, dict)
                else getattr(feed, "rss_url", "")
            )
            ET.SubElement(
                body,
                "outline",
                type="rss",
                text=feed_title,
                title=feed_title,
                xmlUrl=feed_rss_url,
            )

        return ET.tostring(root, encoding="unicode", xml_declaration=True)

    # --- User Episode State (Resume Playback) ---

    async def update_episode_state(
        self,
        db: AsyncSession,
        user_id: str,
        episode_id: int,
        position: float,
        is_finished: bool = False,
        duration: Optional[int] = None,
        device_id: Optional[str] = None,
        device_type: Optional[str] = None,
        timestamp: Optional[datetime] = None,
        playback_rate: float = 1.0,
        last_mode: Optional[str] = None,
        commit: bool = True,
    ) -> Optional[PodcastEpisodeProgress]:
        return await self.playback.update_episode_state(
            db=db,
            user_id=user_id,
            episode_id=episode_id,
            position=position,
            is_finished=is_finished,
            duration=duration,
            device_id=device_id,
            device_type=device_type,
            timestamp=timestamp,
            playback_rate=playback_rate,
            last_mode=last_mode,
            commit=commit,
        )

    async def get_episode_state(
        self, db: AsyncSession, user_id: str, episode_id: int
    ) -> Optional[PodcastEpisodeProgress]:
        return await self.playback.get_episode_state(db, user_id, episode_id)

    async def get_position_state(self, db: AsyncSession, user_id: str, episode_id: int):
        return await self.playback.get_position_state(db, user_id, episode_id)

    async def sync_completion_position(self, db: AsyncSession, **kwargs):
        return await self.playback.sync_completion_position(db, **kwargs)

    async def repair_progress_if_unchanged(self, db: AsyncSession, **kwargs):
        return await self.playback.repair_progress_if_unchanged(db, **kwargs)

    async def get_last_position(
        self, db: AsyncSession, user_id: str, episode_id: int
    ) -> float:
        return await self.playback.get_last_position(db, user_id, episode_id)

    async def list_devices(
        self, db: AsyncSession, user_id: str
    ) -> List[Dict[str, Any]]:
        return await self.playback.list_devices(db, user_id)

    # --- Listening Session (Analytics) ---

    async def start_listening_session_v2(
        self,
        db: AsyncSession,
        user_id: str,
        episode_id: int,
        listening_mode: str = "normal",
        playback_mode: str = "single",
        playlist_id: str | None = None,
        source_type: str | None = None,
        source_id: str | None = None,
        order_mode: str = "ordered",
        source_order: dict[str, Any] | None = None,
        timezone_name: str = "UTC",
    ) -> Tuple[PodcastListeningSession, str]:
        if listening_mode == "normal":
            effective_source_type = source_type or playback_mode or "single"
            effective_source_id = source_id or playlist_id
            if effective_source_type == "playlist" and effective_source_id:
                await podcast_playback_context_service.record_source_playback(
                    db,
                    user_id=user_id,
                    source_type="playlist",
                    source_id=effective_source_id,
                    episode_id=episode_id,
                    order_mode=order_mode,
                    source_order=source_order,
                )
            elif effective_source_type == "channel" and effective_source_id:
                await podcast_playback_context_service.record_source_playback(
                    db,
                    user_id=user_id,
                    source_type="channel",
                    source_id=effective_source_id,
                    episode_id=episode_id,
                    order_mode=order_mode,
                    source_order=source_order,
                )
            else:
                await podcast_playback_context_service.record_single_playback(
                    db,
                    user_id=user_id,
                    episode_id=episode_id,
                )
        return await self.sessions.start_listening_session_v2(
            db=db,
            user_id=user_id,
            episode_id=episode_id,
            listening_mode=listening_mode,
            timezone_name=timezone_name,
        )

    async def ingest_listening_snapshot_v2(
        self,
        db: AsyncSession,
        *,
        session_id: int,
        session_token: Optional[str],
        seq: int,
        client_ts_ms: int,
        position_seconds: float,
        playback_rate: float,
        is_playing: bool,
        is_interacting: bool = False,
        reason: str,
        is_finished: bool = False,
        duration_seconds: Optional[float] = None,
        user_id: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        return await self.sessions.ingest_listening_snapshot_v2(
            db=db,
            session_id=session_id,
            session_token=session_token,
            seq=seq,
            client_ts_ms=client_ts_ms,
            position_seconds=position_seconds,
            duration_seconds=duration_seconds,
            playback_rate=playback_rate,
            is_playing=is_playing,
            is_interacting=is_interacting,
            reason=reason,
            is_finished=is_finished,
            user_id=user_id,
        )

    async def end_listening_session_v2(
        self,
        db: AsyncSession,
        *,
        session_id: int,
        session_token: Optional[str],
        seq: int,
        client_ts_ms: int,
        position_seconds: float,
        playback_rate: float,
        is_playing: bool,
        is_interacting: bool = False,
        reason: str,
        is_finished: bool = False,
        duration_seconds: Optional[float] = None,
        user_id: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        return await self.sessions.end_listening_session_v2(
            db=db,
            session_id=session_id,
            session_token=session_token,
            seq=seq,
            client_ts_ms=client_ts_ms,
            position_seconds=position_seconds,
            duration_seconds=duration_seconds,
            playback_rate=playback_rate,
            is_playing=is_playing,
            is_interacting=is_interacting,
            reason=reason,
            is_finished=is_finished,
            user_id=user_id,
        )

    async def record_native_listening_catchup(
        self,
        db: AsyncSession,
        **kwargs,
    ) -> Dict[str, Any]:
        return await self.sessions.record_native_listening_catchup(db, **kwargs)

    async def get_recently_played(
        self, db: AsyncSession, user_id: str, limit: int = 10
    ) -> List[Dict[str, Any]]:
        return await self.playback.get_recently_played(db, user_id, limit=limit)

    async def cleanup_unsubscribed_progress(
        self, db: AsyncSession, user_id: str
    ) -> Dict[str, int]:
        return await self.playback.cleanup_unsubscribed_progress(db, user_id)

    async def set_episode_favorite(
        self, db: AsyncSession, user_id: str, episode_id: int
    ) -> bool:
        return await self.favorites.set_episode_favorite(db, user_id, episode_id)

    async def remove_episode_favorite(
        self, db: AsyncSession, user_id: str, episode_id: int
    ) -> bool:
        return await self.favorites.remove_episode_favorite(db, user_id, episode_id)

    async def get_favorite_episode_ids(
        self, db: AsyncSession, user_id: str
    ) -> List[int]:
        return await self.favorites.get_favorite_episode_ids(db, user_id)

    async def get_favorite_episodes(
        self,
        db: AsyncSession,
        user_id: str,
        limit: int = 50,
        offset: int = 0,
    ) -> List[Dict[str, Any]]:
        return await self.favorites.get_favorite_episodes(
            db=db,
            user_id=user_id,
            limit=limit,
            offset=offset,
        )


# Global singleton
podcast_service = PodcastService()
