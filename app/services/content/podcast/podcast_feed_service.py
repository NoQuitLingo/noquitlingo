import hashlib
import logging
from datetime import UTC, datetime, timedelta
from typing import Any, Dict, Optional

import feedparser
import httpx
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.db.upsert import with_for_update_if_supported
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastEpisodeProgress,
    PodcastFeed,
    PodcastFeedSubscription,
)
from app.services.content.podcast.podcast_feed_parsing import parse_chapters, parse_duration
from app.services.content.podcast.podcast_progress_service import calculate_progress_percent

logger = logging.getLogger(__name__)


def _format_exception(exc: Exception) -> str:
    message = str(exc).strip()
    exc_type = type(exc).__name__
    return f"{exc_type}: {message}" if message else exc_type


def _build_episode_artwork_dict(
    episode_id: int,
    image_url: str | None,
) -> dict[str, str | None] | None:
    if not isinstance(image_url, str) or not image_url.strip():
        return None
    return {
        "thumbnail_url": f"/api/podcast/episode/{episode_id}/artwork?variant=thumb",
        "image_url": image_url,
        "version": None,
    }


def build_episode_progress_fields(
    episode: PodcastEpisode,
    progress: Optional[PodcastEpisodeProgress],
) -> Dict[str, Any]:
    position = float(progress.position_seconds or 0.0) if progress else 0.0
    duration_base = (
        float(progress.duration_seconds or 0.0)
        if progress and progress.duration_seconds > 0
        else float(episode.duration_seconds or 0.0)
    )
    return {
        "position_seconds": position,
        "progress_percent": calculate_progress_percent(position, duration_base),
        "is_finished": bool(progress.is_finished) if progress else False,
    }


class PodcastFeedService:
    async def parse_feed(self, rss_url: str) -> Dict[str, Any]:
        headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36",
            "Accept": "application/rss+xml, application/xml, application/atom+xml, text/xml;q=0.9, */*;q=0.8",
        }
        try:
            proxies = settings.PROXY_URL if settings.PROXY_URL else None
            content = None

            try:
                async with httpx.AsyncClient(
                    timeout=45.0,
                    follow_redirects=True,
                    proxy=proxies,
                    verify=settings.OUTBOUND_SSL_VERIFY,
                ) as client:
                    response = await client.get(rss_url, headers=headers)
                    response.raise_for_status()
                    content = response.text
            except Exception as e:
                is_ssl_error = (
                    "ssl" in str(e).lower() or "certificate" in str(e).lower()
                )
                is_conn_error = isinstance(
                    e,
                    (
                        httpx.ConnectError,
                        httpx.ReadTimeout,
                        httpx.ConnectTimeout,
                        httpx.NetworkError,
                    ),
                )

                if is_ssl_error or is_conn_error:
                    logger.warning(
                        "Standard fetch failed for %s: %s. Retrying feed fetch.",
                        rss_url,
                        _format_exception(e),
                    )
                    try:
                        async with httpx.AsyncClient(
                            timeout=45.0,
                            follow_redirects=True,
                            verify=settings.OUTBOUND_SSL_VERIFY,
                            proxy=proxies,
                        ) as client:
                            response = await client.get(rss_url, headers=headers)
                            response.raise_for_status()
                            content = response.text
                    except Exception as e2:
                        error = _format_exception(e2)
                        logger.error("Fallback fetch failed for %s: %s", rss_url, error)
                        raise ValueError(f"Failed to fetch feed: {error}")
                else:
                    raise ValueError(f"Failed to fetch feed: {_format_exception(e)}")

            feed = await run_in_threadpool(feedparser.parse, content)

            feed_data = {
                "title": feed.feed.get("title", "Unknown Podcast"),
                "description": feed.feed.get("description")
                or feed.feed.get("subtitle"),
                "author": feed.feed.get("author") or feed.feed.get("itunes_author"),
                "image_url": None,
                "website_url": feed.feed.get("link"),
                "category": None,
            }

            if hasattr(feed.feed, "image") and feed.feed.image:
                feed_data["image_url"] = feed.feed.image.get("href")
            elif hasattr(feed.feed, "itunes_image"):
                feed_data["image_url"] = feed.feed.itunes_image.get("href")

            if hasattr(feed.feed, "itunes_category"):
                cat = feed.feed.get("itunes_category")
                if isinstance(cat, dict):
                    feed_data["category"] = cat.get("text")
                elif isinstance(cat, list) and cat:
                    feed_data["category"] = (
                        cat[0].get("text") if isinstance(cat[0], dict) else str(cat[0])
                    )
            elif hasattr(feed.feed, "category"):
                feed_data["category"] = feed.feed.category

            episodes = []
            for entry in feed.entries:
                audio_url = None
                file_size = None

                for link in entry.get("links", []):
                    if (
                        link.get("type", "").startswith("audio/")
                        or link.get("rel") == "enclosure"
                    ):
                        audio_url = link.get("href")
                        try:
                            file_size = (
                                int(link.get("length", 0))
                                if link.get("length")
                                else None
                            )
                        except (ValueError, TypeError):
                            pass
                        break

                if not audio_url:
                    for enc in entry.get("enclosures", []):
                        if enc.get("type", "").startswith("audio/"):
                            audio_url = enc.get("href")
                            try:
                                file_size = (
                                    int(enc.get("length", 0))
                                    if enc.get("length")
                                    else None
                                )
                            except (ValueError, TypeError):
                                pass
                            break

                if not audio_url:
                    continue

                published_at = None
                if entry.get("published_parsed"):
                    try:
                        published_at = datetime(*entry.published_parsed[:6], tzinfo=UTC)
                    except Exception:
                        pass

                guid = (
                    entry.get("id")
                    or entry.get("guid")
                    or hashlib.md5(audio_url.encode("utf-8")).hexdigest()
                )

                episode_image = None
                itunes_image = entry.get("itunes_image")
                if isinstance(itunes_image, dict):
                    episode_image = itunes_image.get("href")
                elif itunes_image:
                    episode_image = itunes_image
                if not episode_image and hasattr(entry, "image") and entry.image:
                    episode_image = entry.image.get("href")
                if not episode_image:
                    media_thumbnails = entry.get("media_thumbnail")
                    if media_thumbnails and isinstance(media_thumbnails, list):
                        episode_image = media_thumbnails[0].get("url")

                episodes.append(
                    {
                        "guid": guid,
                        "title": entry.get("title", "Untitled Episode"),
                        "description": entry.get("summary") or entry.get("description"),
                        "audio_url": audio_url,
                        "file_size": file_size,
                        "duration_seconds": parse_duration(
                            entry.get("itunes_duration")
                        ),
                        "image_url": episode_image,
                        "published_at": published_at,
                        "chapters": parse_chapters(entry),
                    }
                )

            return {"feed": feed_data, "episodes": episodes}

        except Exception as e:
            error = _format_exception(e)
            logger.error("Feed parsing failed for %s: %s", rss_url, error)
            raise ValueError(f"Failed to parse feed: {error}")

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
        sub_stmt = select(PodcastFeedSubscription).where(
            PodcastFeedSubscription.feed_id == feed_id,
            PodcastFeedSubscription.user_id == user_id,
        )
        sub_result = await db.execute(sub_stmt)
        is_subscribed = sub_result.scalar_one_or_none() is not None

        feed_stmt = select(PodcastFeed).where(PodcastFeed.id == feed_id)
        feed_result = await db.execute(feed_stmt)
        feed = feed_result.scalar_one_or_none()

        if not feed:
            return None

        search_text = (query or "").strip()
        progress_filter = (
            progress_filter
            if progress_filter in {"all", "unfinished", "finished"}
            else "all"
        )
        episode_filters = [PodcastEpisode.feed_id == feed_id]
        if search_text:
            pattern = f"%{search_text}%"
            episode_filters.append(PodcastEpisode.title.ilike(pattern))

        if progress_filter == "finished":
            episode_filters.append(PodcastEpisodeProgress.is_finished.is_(True))
        elif progress_filter == "unfinished":
            episode_filters.append(
                or_(
                    PodcastEpisodeProgress.id.is_(None),
                    PodcastEpisodeProgress.is_finished.is_(False),
                )
            )

        user_progress_join = and_(
            PodcastEpisodeProgress.episode_id == PodcastEpisode.id,
            PodcastEpisodeProgress.user_id == user_id,
        )

        count_stmt = (
            select(func.count(PodcastEpisode.id))
            .select_from(PodcastEpisode)
            .outerjoin(PodcastEpisodeProgress, user_progress_join)
            .where(*episode_filters)
        )
        count_result = await db.execute(count_stmt)
        total_episodes = count_result.scalar_one()

        ep_stmt = (
            select(PodcastEpisode, PodcastEpisodeProgress)
            .outerjoin(
                PodcastEpisodeProgress,
                user_progress_join,
            )
            .where(*episode_filters)
            .order_by(PodcastEpisode.published_at.desc())
            .limit(limit)
            .offset(offset)
        )
        ep_result = await db.execute(ep_stmt)
        rows = ep_result.all()

        episodes = []
        for episode, progress in rows:
            progress_fields = build_episode_progress_fields(episode, progress)
            episodes.append(
                {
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
                }
            )

        return {
            "feed": feed,
            "is_subscribed": is_subscribed,
            "episodes": episodes,
            "total_episodes": total_episodes,
        }

    async def refresh_feed(self, db: AsyncSession, user_id: str, feed_id: int) -> int:
        sub_stmt = select(PodcastFeedSubscription).where(
            PodcastFeedSubscription.feed_id == feed_id,
            PodcastFeedSubscription.user_id == user_id,
        )
        sub_result = await db.execute(sub_stmt)
        if not sub_result.scalar_one_or_none():
            return 0

        return await self.refresh_feed_by_id(db, feed_id, lock=True)

    async def refresh_feed_by_id(
        self,
        db: AsyncSession,
        feed_id: int,
        *,
        max_age_seconds: int | None = None,
        lock: bool = False,
        skip_locked: bool = False,
    ) -> int:
        stmt = select(PodcastFeed).where(PodcastFeed.id == feed_id)
        if lock or skip_locked:
            stmt = with_for_update_if_supported(stmt, db, skip_locked=skip_locked)
        result = await db.execute(stmt)
        feed = result.scalar_one_or_none()

        if not feed:
            return 0

        if max_age_seconds is not None:
            cutoff = utc_now() - timedelta(seconds=max(int(max_age_seconds), 1))
            last_fetched_at = ensure_utc_datetime(feed.last_fetched_at)
            if last_fetched_at is not None and last_fetched_at >= cutoff:
                return 0

        return await self._refresh_feed_record(db, feed)

    async def refresh_due_subscribed_feeds(
        self,
        db: AsyncSession,
        *,
        max_age_seconds: int,
    ) -> Dict[str, int]:
        max_age = max(int(max_age_seconds), 1)
        cutoff = utc_now() - timedelta(seconds=max_age)
        subscription_exists = (
            select(PodcastFeedSubscription.feed_id)
            .where(PodcastFeedSubscription.feed_id == PodcastFeed.id)
            .exists()
        )
        stmt = (
            select(PodcastFeed.id)
            .where(
                subscription_exists,
                or_(
                    PodcastFeed.last_fetched_at.is_(None),
                    PodcastFeed.last_fetched_at < cutoff,
                )
            )
            .order_by(PodcastFeed.last_fetched_at.asc().nullsfirst(), PodcastFeed.id)
        )
        result = await db.execute(stmt)
        feed_ids = [getattr(feed, "id", feed) for feed in result.scalars().all()]

        feeds_refreshed = 0
        failed_feeds = 0
        new_episodes = 0
        for feed_id in feed_ids:
            try:
                count = await self.refresh_feed_by_id(
                    db,
                    int(feed_id),
                    max_age_seconds=max_age,
                    skip_locked=True,
                )
            except Exception as exc:
                failed_feeds += 1
                try:
                    await db.rollback()
                except Exception:
                    logger.debug(
                        "Failed to rollback podcast refresh transaction",
                        exc_info=True,
                    )
                logger.warning(
                    "Podcast auto-refresh failed for feed_id=%s: %s",
                    feed_id,
                    exc,
                    exc_info=True,
                )
                continue

            feeds_refreshed += 1
            new_episodes += int(count or 0)

        return {
            "feeds_checked": len(feed_ids),
            "feeds_refreshed": feeds_refreshed,
            "failed_feeds": failed_feeds,
            "new_episodes": new_episodes,
        }

    async def start_subscribed_feed_auto_refresher(
        self,
        interval_seconds: int,
        initial_delay: int = 0,
        session_factory=None,
        sleep=None,
    ) -> None:
        import asyncio

        from app.core.db import AsyncSessionLocal

        interval = max(int(interval_seconds), 1)
        delay = max(int(initial_delay), 0)
        sleep_fn = sleep or asyncio.sleep
        session_factory = session_factory or AsyncSessionLocal

        if delay > 0:
            logger.info(
                "Podcast subscribed feed auto-refresh: waiting %ss before first run",
                delay,
            )
            await sleep_fn(delay)

        while True:
            try:
                async with session_factory() as db:
                    stats = await self.refresh_due_subscribed_feeds(
                        db,
                        max_age_seconds=interval,
                    )
                logger.info(
                    "Podcast subscribed feed auto-refresh complete: checked=%s refreshed=%s failed=%s new_episodes=%s",
                    stats.get("feeds_checked", 0),
                    stats.get("feeds_refreshed", 0),
                    stats.get("failed_feeds", 0),
                    stats.get("new_episodes", 0),
                )
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning(
                    "Podcast subscribed feed auto-refresh cycle failed: %s",
                    exc,
                    exc_info=True,
                )

            await sleep_fn(interval)

    async def _refresh_feed_record(self, db: AsyncSession, feed: PodcastFeed) -> int:
        parsed = await self.parse_feed(feed.rss_url)
        feed_data = parsed.get("feed") or {}
        episodes_data = parsed["episodes"]

        image_url = feed_data.get("image_url")
        if isinstance(image_url, str) and image_url.strip():
            feed.image_url = image_url.strip()

        ep_stmt = select(PodcastEpisode).where(PodcastEpisode.feed_id == feed.id)
        ep_result = await db.execute(ep_stmt)
        existing_episodes = {ep.guid: ep for ep in ep_result.scalars().all()}

        new_count = 0
        for ep_data in episodes_data:
            guid = ep_data["guid"]
            if guid in existing_episodes:
                episode = existing_episodes[guid]
                episode.file_size = ep_data.get("file_size")
                episode.chapters = ep_data.get("chapters")
                episode.duration_seconds = ep_data["duration_seconds"]
                if ep_data.get("image_url"):
                    episode.image_url = ep_data["image_url"]
            else:
                episode = PodcastEpisode(
                    feed_id=feed.id,
                    guid=guid,
                    title=ep_data["title"],
                    description=ep_data["description"],
                    audio_url=ep_data["audio_url"],
                    file_size=ep_data.get("file_size"),
                    duration_seconds=ep_data["duration_seconds"],
                    chapters=ep_data.get("chapters"),
                    image_url=ep_data["image_url"],
                    published_at=ep_data["published_at"],
                )
                db.add(episode)
                new_count += 1

        feed.episode_count = len(existing_episodes) + new_count
        feed.last_fetched_at = utc_now()
        await db.commit()
        return new_count
