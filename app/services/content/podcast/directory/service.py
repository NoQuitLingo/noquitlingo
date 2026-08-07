from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import replace
from typing import Awaitable, Callable

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.content.podcast_orm import PodcastFeed, PodcastFeedSubscription
from app.services.content.podcast.url_policy import (
    UnsafePodcastUrlError,
    normalize_podcast_url_identity,
    validate_podcast_url,
)

from .apple import AppleDirectoryAdapter
from .metrics import PodcastDirectoryMetrics, podcast_directory_metrics
from .models import (
    PodcastDirectoryEntry,
    PodcastDirectoryPolicy,
    PodcastDirectoryProviderId,
    PodcastSearchQuery,
    PodcastTrendingQuery,
)
from .podcast_index import PodcastIndexDirectoryAdapter
from .policy import get_podcast_directory_runtime_config
from .provider import (
    DirectoryError,
    DirectoryProviderUnavailable,
    DirectoryUnavailable,
    PodcastDirectoryProvider,
)


logger = logging.getLogger(__name__)


class PodcastDirectoryService:
    """Provider-neutral podcast discovery orchestration boundary."""

    def __init__(
        self,
        providers: dict[PodcastDirectoryProviderId, PodcastDirectoryProvider],
        *,
        monotonic_fn: Callable[[], float] = time.monotonic,
        metrics: PodcastDirectoryMetrics | None = None,
    ) -> None:
        self._providers = dict(providers)
        self._monotonic = monotonic_fn
        self._metrics = metrics or podcast_directory_metrics

    async def search(
        self,
        db: AsyncSession,
        user_id: str,
        policy: PodcastDirectoryPolicy,
        query: PodcastSearchQuery,
    ) -> list[PodcastDirectoryEntry]:
        entries = await self._execute(
            policy,
            operation="search",
            invoke=lambda provider: provider.search(query),
        )
        return await self._normalize_and_enrich(db, user_id, entries, query.limit)

    async def trending(
        self,
        db: AsyncSession,
        user_id: str,
        policy: PodcastDirectoryPolicy,
        query: PodcastTrendingQuery,
    ) -> list[PodcastDirectoryEntry]:
        entries = await self._execute(
            policy,
            operation="trending",
            invoke=lambda provider: provider.trending(query),
        )
        return await self._normalize_and_enrich(db, user_id, entries, query.limit)

    async def _execute(
        self,
        policy: PodcastDirectoryPolicy,
        *,
        operation: str,
        invoke: Callable[
            [PodcastDirectoryProvider], Awaitable[list[PodcastDirectoryEntry]]
        ],
    ) -> list[PodcastDirectoryEntry]:
        runtime = get_podcast_directory_runtime_config()
        deadline = self._monotonic() + runtime.timeout_seconds
        primary = self._get_provider(policy.primary_provider)

        try:
            return await self._invoke_observed(
                policy.primary_provider,
                primary,
                operation=operation,
                invoke=invoke,
                deadline=deadline,
            )
        except DirectoryError as primary_error:
            fallback_id = policy.fallback_provider
            if fallback_id is None or not primary_error.fallback_eligible:
                raise

            fallback = self._get_provider(fallback_id)
            self._metrics.record_fallback(
                from_provider=policy.primary_provider,
                to_provider=fallback_id,
                reason=primary_error.code,
            )
            logger.warning(
                "Podcast directory fallback: from=%s to=%s operation=%s reason=%s",
                policy.primary_provider,
                fallback_id,
                operation,
                primary_error.code,
            )
            try:
                return await self._invoke_observed(
                    fallback_id,
                    fallback,
                    operation=operation,
                    invoke=invoke,
                    deadline=deadline,
                )
            except DirectoryError as fallback_error:
                raise fallback_error from primary_error

    async def _invoke_observed(
        self,
        provider_id: PodcastDirectoryProviderId,
        provider: PodcastDirectoryProvider,
        *,
        operation: str,
        invoke: Callable[
            [PodcastDirectoryProvider], Awaitable[list[PodcastDirectoryEntry]]
        ],
        deadline: float,
    ) -> list[PodcastDirectoryEntry]:
        started_at = self._monotonic()
        try:
            results = await self._invoke_with_budget(
                provider,
                invoke=invoke,
                deadline=deadline,
            )
        except DirectoryError as error:
            self._metrics.record_request(
                provider=provider_id,
                operation=operation,
                outcome=error.code,
                duration_seconds=self._monotonic() - started_at,
            )
            logger.warning(
                "Podcast directory request: provider=%s operation=%s outcome=%s",
                provider_id,
                operation,
                error.code,
            )
            raise

        self._metrics.record_request(
            provider=provider_id,
            operation=operation,
            outcome="success",
            duration_seconds=self._monotonic() - started_at,
            result_count=len(results),
        )
        logger.info(
            "Podcast directory request: provider=%s operation=%s outcome=success results=%s",
            provider_id,
            operation,
            len(results),
        )
        return results

    def _get_provider(
        self, provider_id: PodcastDirectoryProviderId
    ) -> PodcastDirectoryProvider:
        provider = self._providers.get(provider_id)
        if provider is None:
            raise DirectoryProviderUnavailable(
                "The selected podcast directory is unavailable on this server.",
                metadata={"provider": provider_id},
            )
        return provider

    async def _invoke_with_budget(
        self,
        provider: PodcastDirectoryProvider,
        *,
        invoke: Callable[
            [PodcastDirectoryProvider], Awaitable[list[PodcastDirectoryEntry]]
        ],
        deadline: float,
    ) -> list[PodcastDirectoryEntry]:
        remaining = deadline - self._monotonic()
        if remaining <= 0:
            raise DirectoryUnavailable(
                "The podcast directory request exceeded its total time budget."
            )
        try:
            return await asyncio.wait_for(invoke(provider), timeout=remaining)
        except TimeoutError as exc:
            raise DirectoryUnavailable(
                "The podcast directory request exceeded its total time budget."
            ) from exc
        except DirectoryError:
            raise
        except Exception as exc:
            logger.exception(
                "Unexpected podcast directory adapter error: provider=%s error_type=%s",
                provider.descriptor.id,
                type(exc).__name__,
            )
            raise DirectoryUnavailable(
                "The selected podcast directory is temporarily unavailable."
            ) from exc

    async def _normalize_and_enrich(
        self,
        db: AsyncSession,
        user_id: str,
        entries: list[PodcastDirectoryEntry],
        limit: int,
    ) -> list[PodcastDirectoryEntry]:
        normalized: list[PodcastDirectoryEntry] = []
        identity_by_url: dict[str, str] = {}
        seen_identities: set[str] = set()
        maximum = max(int(limit), 1)

        for entry in entries:
            try:
                rss = validate_podcast_url(entry.rss_url)
            except UnsafePodcastUrlError:
                continue
            if rss.identity in seen_identities:
                continue

            artwork_url = entry.artwork_url
            if artwork_url:
                try:
                    artwork_url = validate_podcast_url(artwork_url).value
                except UnsafePodcastUrlError:
                    artwork_url = None

            seen_identities.add(rss.identity)
            identity_by_url[rss.value] = rss.identity
            normalized.append(
                replace(
                    entry,
                    rss_url=rss.value,
                    artwork_url=artwork_url,
                    is_subscribed=False,
                )
            )
            if len(normalized) >= maximum:
                break

        if not normalized:
            return []

        # Compare normalized URL identities in Python so host case, default
        # ports, and equivalent path spellings do not create a false
        # "unsubscribed" result. This is deliberately read-only and preserves
        # all existing subscription rows.
        current_result = await db.execute(
            select(PodcastFeed.rss_url)
            .join(
                PodcastFeedSubscription,
                PodcastFeedSubscription.feed_id == PodcastFeed.id,
            )
            .where(PodcastFeedSubscription.user_id == user_id)
        )
        subscribed_identities: set[str] = set()
        for rss_url in current_result.scalars().all():
            try:
                subscribed_identities.add(
                    normalize_podcast_url_identity(
                        rss_url,
                        allow_private=settings.PODCAST_ALLOW_PRIVATE_FEED_URLS,
                    )
                )
            except UnsafePodcastUrlError:
                continue

        return [
            replace(
                entry,
                is_subscribed=(identity_by_url[entry.rss_url] in subscribed_identities),
            )
            for entry in normalized
        ]

    async def fetch_apple_trending_raw(
        self,
        *,
        category_id: str | None = None,
        limit: int = 20,
        country: str = "US",
        force_refresh: bool = False,
        raise_on_failure: bool = False,
    ) -> list[dict[str, object]]:
        """Expose the Apple compatibility shape without leaking provider choice."""

        provider = self._providers.get("apple")
        fetch_raw = getattr(provider, "fetch_trending_raw", None)
        if fetch_raw is None:
            raise DirectoryProviderUnavailable(
                "The Apple podcast directory is unavailable on this server."
            )
        return await fetch_raw(
            category_id=category_id,
            limit=limit,
            country=country,
            force_refresh=force_refresh,
            raise_on_failure=raise_on_failure,
        )

    async def start_apple_cache_refresher(self, *, initial_delay: int = 0) -> None:
        """Warm the Apple-specific chart snapshot owned by its adapter."""

        provider = self._providers.get("apple")
        start_refresher = getattr(provider, "start_cache_refresher", None)
        if start_refresher is None:
            raise DirectoryProviderUnavailable(
                "The Apple podcast directory is unavailable on this server."
            )
        await start_refresher(initial_delay=initial_delay)

    async def refresh_apple_cache(self, *, country: str = "US") -> None:
        provider = self._providers.get("apple")
        refresh_cache = getattr(provider, "refresh_cache", None)
        if refresh_cache is None:
            raise DirectoryProviderUnavailable(
                "The Apple podcast directory is unavailable on this server."
            )
        await refresh_cache(country=country)

    async def aclose(self) -> None:
        closed: set[int] = set()
        for provider in self._providers.values():
            provider_identity = id(provider)
            if provider_identity in closed:
                continue
            closed.add(provider_identity)
            await provider.aclose()


podcast_directory_service = PodcastDirectoryService(
    {
        "apple": AppleDirectoryAdapter(),
        "podcast_index": PodcastIndexDirectoryAdapter(),
    }
)
