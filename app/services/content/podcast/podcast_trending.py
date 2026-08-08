"""Backward-compatible names for the Apple discovery chart cache.

The provider implementation lives under ``podcast.discovery``. This module
remains only because a few older internal imports and maintenance tests still
refer to the historical service facade.
"""

from __future__ import annotations

import logging
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.datetime_utils import utc_now
from app.models.content.podcast_orm import PodcastFeed, PodcastFeedSubscription
from app.services.content.podcast.discovery.apple_charts import (
    AppleChartCache,
    enrich_trending_results_from_lookup,
)
from app.services.content.podcast.url_policy import (
    UnsafePodcastUrlError,
    normalize_podcast_url_identity,
)


logger = logging.getLogger(__name__)


class PodcastTrendingService(AppleChartCache):
    """Compatibility facade for the former Apple-only service."""

    async def get_trending_podcasts(
        self,
        db: AsyncSession,
        user_id: str | None = None,
        category_id: str | None = None,
        limit: int = 20,
    ) -> list[dict[str, Any]]:
        results = [
            dict(item)
            for item in await self.fetch(category_id=category_id, limit=limit)
        ]
        if not user_id or not results:
            return results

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

            for result in results:
                try:
                    result["is_subscribed"] = (
                        normalize_podcast_url_identity(
                            result.get("rss_url"),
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
        return results


podcast_trending_service = PodcastTrendingService()

__all__ = [
    "AppleChartCache",
    "PodcastTrendingService",
    "enrich_trending_results_from_lookup",
    "httpx",
    "podcast_trending_service",
    "utc_now",
]
