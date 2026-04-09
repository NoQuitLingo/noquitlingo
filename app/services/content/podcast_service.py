"""
Podcast Service.
Handles iTunes search, RSS feed parsing, subscriptions, and OPML import/export.

Uses the Shared Feed Model:
- PodcastFeed: Global feed metadata (no user_id)
- PodcastFeedSubscription: User <-> Feed many-to-many
- UserEpisodeState: User's playback position & finished status per episode
"""

import logging
from datetime import datetime
from typing import List, Optional, Dict, Any, Tuple
from xml.etree import ElementTree as ET

import httpx

from sqlalchemy import select, func, and_, update, case
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.content.podcast_orm import (
    PodcastFeed,
    PodcastFeedSubscription,
    PodcastEpisode,
    UserEpisodeState,
    PodcastListeningSession,
    PodcastFavoriteEpisode,
)
from app.models.orm import ContentProgressCursor
from app.services.learning.progress_cursor_service import upsert_progress_cursor
from app.services.content.podcast_feed_service import PodcastFeedService
from app.services.content.podcast_session_service import PodcastSessionService
from app.services.content.podcast_trending import podcast_trending_service

logger = logging.getLogger(__name__)

# iTunes Search API
ITUNES_SEARCH_URL = "https://itunes.apple.com/search"


class PodcastService:
    """Service for podcast management."""

    def __init__(self) -> None:
        self.feed = PodcastFeedService()
        self.sessions = PodcastSessionService(self.update_episode_state)

    @staticmethod
    def _resolve_total_active_seconds(
        *,
        previous_total_active_seconds: int,
        previous_last_position_seconds: float,
        reported_total_active_seconds: int,
        reported_last_position_seconds: float,
    ) -> int:
        previous_total = max(int(previous_total_active_seconds or 0), 0)
        reported_total = max(int(reported_total_active_seconds or 0), 0)

        if previous_total == 0:
            return reported_total

        previous_position = float(previous_last_position_seconds or 0.0)
        reported_position = float(reported_last_position_seconds or 0.0)
        forward_delta = max(reported_position - previous_position, 0.0)
        recovered_total = previous_total + int(forward_delta)

        return max(previous_total, reported_total, recovered_total)

    # --- iTunes Search ---

    async def search_itunes(
        self,
        db: AsyncSession,
        query: str,
        user_id: Optional[str] = None,
        limit: int = 20,
        country: str = "US",
    ) -> List[Dict[str, Any]]:
        """
        Search podcasts via iTunes Search API.
        Returns a list of podcast results with rss_url, title, author, artwork,
        AND is_subscribed status if user_id and db are provided.
        """
        params = {
            "term": query,
            "media": "podcast",
            "entity": "podcast",
            "limit": limit,
            "country": country,
        }

        try:
            proxies = settings.PROXY_URL if settings.PROXY_URL else None
            async with httpx.AsyncClient(timeout=15.0, proxy=proxies) as client:
                response = await client.get(ITUNES_SEARCH_URL, params=params)
                response.raise_for_status()
                data = response.json()

            results = []
            rss_urls = []

            for item in data.get("results", []):
                rss_url = item.get("feedUrl")
                results.append(
                    {
                        "itunes_id": item.get("collectionId"),
                        "title": item.get("collectionName"),
                        "author": item.get("artistName"),
                        "rss_url": rss_url,
                        "artwork_url": item.get("artworkUrl600")
                        or item.get("artworkUrl100"),
                        "genre": item.get("primaryGenreName"),
                        "episode_count": item.get("trackCount"),
                        "is_subscribed": False,  # Default
                    }
                )
                if rss_url:
                    rss_urls.append(rss_url)

            # Enrich with subscription status if user_id is provided
            if user_id and rss_urls and db:
                # Find which of these RSS URLs are subscribed by the user
                stmt = (
                    select(PodcastFeed.rss_url)
                    .join(
                        PodcastFeedSubscription,
                        PodcastFeedSubscription.feed_id == PodcastFeed.id,
                    )
                    .where(
                        PodcastFeedSubscription.user_id == user_id,
                        PodcastFeed.rss_url.in_(rss_urls),
                    )
                )
                result = await db.execute(stmt)
                subscribed_urls = set(result.scalars().all())

                for r in results:
                    if r.get("rss_url") in subscribed_urls:
                        r["is_subscribed"] = True

            return results

        except Exception as e:
            logger.error(f"iTunes search failed: {e}")
            return []

    # --- Feed Parsing ---

    async def parse_feed(self, rss_url: str) -> Dict[str, Any]:
        return await self.feed.parse_feed(rss_url)

    # --- Subscription Management (Shared Feed Model) ---

    async def get_or_create_feed(self, db: AsyncSession, rss_url: str) -> PodcastFeed:
        """
        Get existing feed or parse and create new one (Shared Feed Model).
        Does NOT create subscription.
        """
        # Check if feed exists globally
        stmt = select(PodcastFeed).where(PodcastFeed.rss_url == rss_url)
        result = await db.execute(stmt)
        feed = result.scalar_one_or_none()

        if not feed:
            # Parse the feed and create global record
            parsed = await self.parse_feed(rss_url)
            feed_data = parsed["feed"]
            episodes_data = parsed["episodes"]

            feed = PodcastFeed(
                rss_url=rss_url,
                title=feed_data["title"],
                description=feed_data["description"],
                author=feed_data["author"],
                image_url=feed_data["image_url"],
                website_url=feed_data["website_url"],
                category=feed_data["category"],
                last_fetched_at=datetime.utcnow(),
            )
            db.add(feed)
            await db.flush()  # Get feed.id

            # Add episodes
            for ep_data in episodes_data:
                episode = PodcastEpisode(
                    feed_id=feed.id,
                    guid=ep_data["guid"],
                    title=ep_data["title"],
                    description=ep_data["description"],
                    audio_url=ep_data["audio_url"],
                    file_size=ep_data.get("file_size"),
                    duration_seconds=ep_data["duration_seconds"],
                    image_url=ep_data["image_url"],
                    published_at=ep_data["published_at"],
                )
                db.add(episode)

        return feed

    async def subscribe(
        self, db: AsyncSession, user_id: str, rss_url: str
    ) -> Tuple[PodcastFeed, bool]:
        """
        Subscribe to a podcast feed.
        Uses the Shared Feed Model:
        1. Get or create the global PodcastFeed
        2. Create a PodcastFeedSubscription for the user
        Returns (feed, is_new_subscription)
        """
        feed = await self.get_or_create_feed(db, rss_url)

        # Check if user is already subscribed
        sub_stmt = select(PodcastFeedSubscription).where(
            PodcastFeedSubscription.user_id == user_id,
            PodcastFeedSubscription.feed_id == feed.id,
        )
        sub_result = await db.execute(sub_stmt)
        existing_sub = sub_result.scalar_one_or_none()

        if existing_sub:
            # Already subscribed
            return feed, False

        # Create subscription
        subscription = PodcastFeedSubscription(
            user_id=user_id,
            feed_id=feed.id,
        )
        db.add(subscription)

        await db.commit()
        await db.refresh(feed)
        return feed, True

    async def preview_feed(self, db: AsyncSession, rss_url: str) -> PodcastFeed:
        """
        Preview a feed (fetch and store, but don't subscribe).
        Returns the feed object.
        """
        feed = await self.get_or_create_feed(db, rss_url)
        await db.commit()
        await db.refresh(feed)
        return feed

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
        Get all feeds that user is subscribed to, with episode counts.
        Optimized to use a single query instead of N+1.
        """
        stmt = (
            select(PodcastFeed, func.count(PodcastEpisode.id).label("episode_count"))
            .join(
                PodcastFeedSubscription,
                PodcastFeedSubscription.feed_id == PodcastFeed.id,
            )
            .outerjoin(PodcastEpisode, PodcastEpisode.feed_id == PodcastFeed.id)
            .where(PodcastFeedSubscription.user_id == user_id)
            .group_by(PodcastFeed.id)
            .order_by(PodcastFeed.title)
        )

        result = await db.execute(stmt)
        rows = result.all()

        subscriptions = []
        for feed, count in rows:
            # Create a dict merging feed data with episode count
            feed_dict = {
                "id": feed.id,
                "title": feed.title,
                "description": feed.description,
                "author": feed.author,
                "image_url": feed.image_url,
                "rss_url": feed.rss_url,
                "episode_count": count,
            }
            subscriptions.append(feed_dict)

        return subscriptions

    async def get_feed_episode_count(self, db: AsyncSession, feed_id: int) -> int:
        """Get total episode count for a feed."""
        stmt = select(func.count(PodcastEpisode.id)).where(
            PodcastEpisode.feed_id == feed_id
        )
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
            select(PodcastEpisode, PodcastFeed, UserEpisodeState)
            .join(PodcastFeed, PodcastEpisode.feed_id == PodcastFeed.id)
            .outerjoin(
                UserEpisodeState,
                and_(
                    UserEpisodeState.episode_id == PodcastEpisode.id,
                    UserEpisodeState.user_id == user_id,
                ),
            )
            .where(PodcastEpisode.id.in_(episode_ids))
        )

        result = await db.execute(stmt)
        rows = result.all()

        episodes = []
        for episode, feed, state in rows:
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
                    "published_at": episode.published_at.isoformat()
                    if episode.published_at
                    else None,
                    "transcript_status": episode.transcript_status,
                    "current_position": state.current_position_seconds
                    if state
                    else 0.0,
                    "is_finished": state.is_finished if state else False,
                },
                "feed": {
                    "id": feed.id,
                    "title": feed.title,
                    "image_url": feed.image_url,
                },
                "last_position_seconds": state.current_position_seconds
                if state
                else 0.0,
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
    ) -> Optional[Dict[str, Any]]:
        return await self.feed.get_feed_with_episodes(
            db=db,
            user_id=user_id,
            feed_id=feed_id,
            limit=limit,
            offset=offset,
            query=query,
        )

    # --- Trending / Top Charts ---

    async def start_cache_refresher(self, initial_delay: int = 0):
        await podcast_trending_service.start_cache_refresher(
            initial_delay=initial_delay
        )

    async def refresh_trending_cache(self):
        await podcast_trending_service.refresh_trending_cache()

    async def _fetch_trending_upstream(
        self,
        category_id: Optional[str] = None,
        limit: int = 20,
        force_refresh: bool = False,
    ) -> List[Dict[str, Any]]:
        return await podcast_trending_service._fetch_trending_upstream(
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
        return await podcast_trending_service.get_trending_podcasts(
            db=db,
            user_id=user_id,
            category_id=category_id,
            limit=limit,
        )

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
        proxies = settings.PROXY_URL if settings.PROXY_URL else None

        async with httpx.AsyncClient(
            timeout=10.0, follow_redirects=True, proxy=proxies
        ) as client:

            async def check_size(ep):
                async with semaphore:
                    try:
                        resp = await client.head(ep.audio_url)
                        if resp.status_code == 200:
                            cl = resp.headers.get("content-length")
                            if cl and cl.isdigit():
                                size = int(cl)
                                ep.file_size = size
                                updated_sizes[ep.id] = size
                    except Exception as e:
                        logger.warning(f"Failed to check size for ep {ep.id}: {e}")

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
        feeds = []
        try:
            root = ET.fromstring(opml_content)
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
        except ET.ParseError as e:
            logger.error(f"OPML parse error: {e}")
            raise ValueError(f"Invalid OPML format: {e}")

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
                # We can safely discard the return value here as we just want to subscribe
                await self.subscribe(db, user_id, feed_info["rss_url"])
                imported += 1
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
        commit: bool = True,
    ) -> Optional[UserEpisodeState]:
        """
        Update or create user's episode state (UPSERT).
        Used for resume playback functionality.
        Returns the updated state, or None if update was rejected (conflict).
        """
        # Default timestamp if not provided (for legacy calls)
        if timestamp is None:
            timestamp = datetime.utcnow()

        # Check for conflict if device_id is provided
        if device_id:
            stmt = select(UserEpisodeState).where(
                UserEpisodeState.user_id == user_id,
                UserEpisodeState.episode_id == episode_id,
            )
            result = await db.execute(stmt)
            current = result.scalar_one_or_none()

            if current and current.last_synced_at:
                # If incoming timestamp is older than last sync, reject
                # Note: We compare timestamps to ensure latest wins
                if timestamp <= current.last_synced_at:
                    return None

        stmt = pg_insert(UserEpisodeState).values(
            user_id=user_id,
            episode_id=episode_id,
            current_position_seconds=position,
            is_finished=is_finished,
            listened_at=timestamp,
            device_id=device_id,
            device_type=device_type,
            last_synced_at=timestamp,
            playback_rate=playback_rate,
        )
        stmt = stmt.on_conflict_do_update(
            constraint="uq_user_episode_state",
            set_={
                "current_position_seconds": position,
                # Make is_finished sticky: once true, stays true (unless we add specific un-finish logic later)
                # This prevents playback updates (is_finished=False) from overwriting "Played" status
                "is_finished": case(
                    (UserEpisodeState.is_finished.is_(True), True),
                    else_=stmt.excluded.is_finished,
                ),
                "listened_at": timestamp,
                "updated_at": datetime.utcnow(),
                "device_id": device_id if device_id else UserEpisodeState.device_id,
                "device_type": device_type
                if device_type
                else UserEpisodeState.device_type,
                "last_synced_at": timestamp
                if device_id
                else UserEpisodeState.last_synced_at,
                "playback_rate": playback_rate,
            },
        )
        await db.execute(stmt)

        # Update episode duration if provided and different
        if duration:
            # We update the global episode duration to fix RSS mismatches
            ep_update_stmt = (
                update(PodcastEpisode)
                .where(PodcastEpisode.id == episode_id)
                .values(duration_seconds=duration)
            )
            await db.execute(ep_update_stmt)

        await upsert_progress_cursor(
            db,
            user_id=user_id,
            source_type="podcast",
            content_id=str(episode_id),
            track_index=0,
            position_seconds=float(max(position, 0.0)),
            duration_seconds=float(duration) if duration else None,
            is_finished=is_finished,
            last_mode=None,
            keep_max_position=not is_finished,
        )

        if commit:
            await db.commit()
        else:
            await db.flush()

        # Return the state
        state_stmt = select(UserEpisodeState).where(
            UserEpisodeState.user_id == user_id,
            UserEpisodeState.episode_id == episode_id,
        )
        result = await db.execute(state_stmt)
        return result.scalar_one()

    async def get_episode_state(
        self, db: AsyncSession, user_id: str, episode_id: int
    ) -> Optional[UserEpisodeState]:
        """Get user's episode state for resume."""
        stmt = select(UserEpisodeState).where(
            UserEpisodeState.user_id == user_id,
            UserEpisodeState.episode_id == episode_id,
        )
        result = await db.execute(stmt)
        return result.scalar_one_or_none()

    async def get_last_position(
        self, db: AsyncSession, user_id: str, episode_id: int
    ) -> float:
        """Get the last playback position for resume."""
        state = await self.get_episode_state(db, user_id, episode_id)
        return state.current_position_seconds if state else 0.0

    async def list_devices(
        self, db: AsyncSession, user_id: str
    ) -> List[Dict[str, Any]]:
        """List all devices for the current user."""
        stmt = (
            select(
                UserEpisodeState.device_id,
                UserEpisodeState.device_type,
                func.max(UserEpisodeState.last_synced_at).label("last_active"),
            )
            .where(
                UserEpisodeState.user_id == user_id,
                UserEpisodeState.device_id.isnot(None),
            )
            .group_by(UserEpisodeState.device_id, UserEpisodeState.device_type)
        )

        result = await db.execute(stmt)
        devices = [
            {
                "device_id": row.device_id,
                "device_type": row.device_type,
                "last_active": row.last_active,
            }
            for row in result
        ]
        return devices

    # --- Listening Session (Analytics) ---

    async def start_listening_session_v2(
        self,
        db: AsyncSession,
        user_id: str,
        episode_id: int,
        listening_mode: str = "normal",
    ) -> Tuple[PodcastListeningSession, str]:
        return await self.sessions.start_listening_session_v2(
            db=db,
            user_id=user_id,
            episode_id=episode_id,
            listening_mode=listening_mode,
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
        reason: str,
        is_finished: bool = False,
        user_id: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        return await self.sessions.ingest_listening_snapshot_v2(
            db=db,
            session_id=session_id,
            session_token=session_token,
            seq=seq,
            client_ts_ms=client_ts_ms,
            position_seconds=position_seconds,
            playback_rate=playback_rate,
            is_playing=is_playing,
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
        reason: str,
        is_finished: bool = False,
        user_id: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        return await self.sessions.end_listening_session_v2(
            db=db,
            session_id=session_id,
            session_token=session_token,
            seq=seq,
            client_ts_ms=client_ts_ms,
            position_seconds=position_seconds,
            playback_rate=playback_rate,
            is_playing=is_playing,
            reason=reason,
            is_finished=is_finished,
            user_id=user_id,
        )

    async def start_listening_session(
        self,
        db: AsyncSession,
        user_id: str,
        episode_id: int,
        listening_mode: str = "normal",
    ) -> PodcastListeningSession:
        return await self.sessions.start_listening_session(
            db=db,
            user_id=user_id,
            episode_id=episode_id,
            listening_mode=listening_mode,
        )

    async def update_listening_session(
        self,
        db: AsyncSession,
        session_id: int,
        total_active_seconds: int,
        last_position_seconds: float,
        is_finished: bool = False,
    ) -> Optional[PodcastListeningSession]:
        return await self.sessions.update_listening_session(
            db=db,
            session_id=session_id,
            total_active_seconds=total_active_seconds,
            last_position_seconds=last_position_seconds,
            is_finished=is_finished,
        )

    async def end_listening_session(
        self,
        db: AsyncSession,
        session_id: int,
        total_active_seconds: int,
        last_position_seconds: float,
        is_finished: bool = False,
    ) -> Optional[PodcastListeningSession]:
        return await self.sessions.end_listening_session(
            db=db,
            session_id=session_id,
            total_active_seconds=total_active_seconds,
            last_position_seconds=last_position_seconds,
            is_finished=is_finished,
        )

    async def get_recently_played(
        self, db: AsyncSession, user_id: str, limit: int = 10
    ) -> List[Dict[str, Any]]:
        """
        Get recently played episodes with their last position.
        Based on UserEpisodeState.listened_at (most recent first).
        """
        stmt = (
            select(PodcastEpisode, PodcastFeed, UserEpisodeState)
            .join(PodcastFeed, PodcastEpisode.feed_id == PodcastFeed.id)
            .join(
                PodcastFeedSubscription,
                and_(
                    PodcastFeedSubscription.feed_id == PodcastFeed.id,
                    PodcastFeedSubscription.user_id == user_id,
                ),
            )
            .join(UserEpisodeState, UserEpisodeState.episode_id == PodcastEpisode.id)
            .where(
                UserEpisodeState.user_id == user_id,
                UserEpisodeState.is_finished == False,  # noqa: E712
            )
            .order_by(UserEpisodeState.listened_at.desc())
            .limit(limit)
        )

        result = await db.execute(stmt)
        rows = result.all()

        recently_played = []
        for episode, feed, state in rows:
            recently_played.append(
                {
                    "episode": {
                        "id": episode.id,
                        "title": episode.title,
                        "audio_url": episode.audio_url,
                        "duration_seconds": episode.duration_seconds,
                        "image_url": episode.image_url,
                    },
                    "feed": {
                        "id": feed.id,
                        "title": feed.title,
                        "image_url": feed.image_url,
                    },
                    "last_position_seconds": state.current_position_seconds,
                    "last_played_at": state.listened_at.isoformat()
                    if state.listened_at
                    else None,
                }
            )

        return recently_played

    async def cleanup_unsubscribed_progress(
        self, db: AsyncSession, user_id: str
    ) -> Dict[str, int]:
        """Remove podcast progress rows that belong to feeds user is not subscribed to."""
        subscribed_feed_ids_result = await db.execute(
            select(PodcastFeedSubscription.feed_id).where(
                PodcastFeedSubscription.user_id == user_id
            )
        )
        subscribed_feed_ids = {
            int(feed_id)
            for feed_id in subscribed_feed_ids_result.scalars().all()
            if isinstance(feed_id, int)
        }

        episode_feed_rows_result = await db.execute(
            select(PodcastEpisode.id, PodcastEpisode.feed_id)
        )
        episode_feed_map = {
            int(episode_id): int(feed_id)
            for episode_id, feed_id in episode_feed_rows_result.all()
            if isinstance(episode_id, int) and isinstance(feed_id, int)
        }

        removed_state_count = 0
        state_rows_result = await db.execute(
            select(UserEpisodeState).where(UserEpisodeState.user_id == user_id)
        )
        for row in state_rows_result.scalars().all():
            feed_id = episode_feed_map.get(int(row.episode_id))
            if feed_id is None or feed_id not in subscribed_feed_ids:
                await db.delete(row)
                removed_state_count += 1

        removed_cursor_count = 0
        cursor_rows_result = await db.execute(
            select(ContentProgressCursor).where(
                ContentProgressCursor.user_id == user_id,
                ContentProgressCursor.source_type == "podcast",
            )
        )
        for cursor in cursor_rows_result.scalars().all():
            try:
                episode_id = int(cursor.content_id)
            except (TypeError, ValueError):
                episode_id = 0

            feed_id = episode_feed_map.get(episode_id)
            if feed_id is None or feed_id not in subscribed_feed_ids:
                await db.delete(cursor)
                removed_cursor_count += 1

        await db.commit()

        return {
            "removed_user_episode_states": removed_state_count,
            "removed_content_progress_cursors": removed_cursor_count,
        }

    async def set_episode_favorite(
        self, db: AsyncSession, user_id: str, episode_id: int
    ) -> bool:
        """
        Mark an episode as favorite for user.
        Returns False if episode does not exist.
        """
        episode_stmt = select(PodcastEpisode.id).where(PodcastEpisode.id == episode_id)
        episode_result = await db.execute(episode_stmt)
        if episode_result.scalar_one_or_none() is None:
            return False

        stmt = pg_insert(PodcastFavoriteEpisode).values(
            user_id=user_id,
            episode_id=episode_id,
        )
        stmt = stmt.on_conflict_do_nothing(constraint="uq_podcast_favorite_episode")
        await db.execute(stmt)
        await db.commit()
        return True

    async def remove_episode_favorite(
        self, db: AsyncSession, user_id: str, episode_id: int
    ) -> bool:
        """
        Remove favorite flag for user and episode.
        Returns True when a favorite relation existed.
        """
        stmt = select(PodcastFavoriteEpisode).where(
            PodcastFavoriteEpisode.user_id == user_id,
            PodcastFavoriteEpisode.episode_id == episode_id,
        )
        result = await db.execute(stmt)
        favorite = result.scalar_one_or_none()
        if not favorite:
            return False

        await db.delete(favorite)
        await db.commit()
        return True

    async def get_favorite_episode_ids(
        self, db: AsyncSession, user_id: str
    ) -> List[int]:
        """
        Get all favorite episode IDs for user.
        """
        stmt = select(PodcastFavoriteEpisode.episode_id).where(
            PodcastFavoriteEpisode.user_id == user_id
        )
        result = await db.execute(stmt)
        return list(result.scalars().all())

    async def get_favorite_episodes(
        self,
        db: AsyncSession,
        user_id: str,
        limit: int = 50,
        offset: int = 0,
    ) -> List[Dict[str, Any]]:
        """
        Get favorite episodes with episode/feed details and progress.
        """
        stmt = (
            select(
                PodcastFavoriteEpisode, PodcastEpisode, PodcastFeed, UserEpisodeState
            )
            .join(
                PodcastEpisode, PodcastFavoriteEpisode.episode_id == PodcastEpisode.id
            )
            .join(PodcastFeed, PodcastEpisode.feed_id == PodcastFeed.id)
            .outerjoin(
                UserEpisodeState,
                and_(
                    UserEpisodeState.episode_id == PodcastEpisode.id,
                    UserEpisodeState.user_id == user_id,
                ),
            )
            .where(PodcastFavoriteEpisode.user_id == user_id)
            .order_by(PodcastFavoriteEpisode.created_at.desc())
            .limit(limit)
            .offset(offset)
        )

        result = await db.execute(stmt)
        rows = result.all()

        items = []
        for favorite, episode, feed, state in rows:
            items.append(
                {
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
                        "published_at": episode.published_at.isoformat()
                        if episode.published_at
                        else None,
                        "transcript_status": episode.transcript_status,
                        "current_position": state.current_position_seconds
                        if state
                        else 0.0,
                        "is_finished": state.is_finished if state else False,
                    },
                    "feed": {
                        "id": feed.id,
                        "title": feed.title,
                        "image_url": feed.image_url,
                    },
                    "last_position_seconds": state.current_position_seconds
                    if state
                    else 0.0,
                    "favorited_at": favorite.created_at.isoformat()
                    if favorite.created_at
                    else None,
                }
            )

        return items


# Global singleton
podcast_service = PodcastService()
