from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import cast

from app.config import settings

from .models import PodcastDiscoveryPolicy, PodcastDiscoveryProviderId


logger = logging.getLogger(__name__)
_PROVIDER_IDS = frozenset({"apple", "podcast_index"})


@dataclass(frozen=True, slots=True)
class PodcastDiscoveryRuntimeConfig:
    enabled_providers: tuple[PodcastDiscoveryProviderId, ...]
    default_provider: PodcastDiscoveryProviderId
    fallback_provider: PodcastDiscoveryProviderId | None
    timeout_seconds: float
    max_results: int
    allow_explicit: bool = False


def get_podcast_discovery_runtime_config() -> PodcastDiscoveryRuntimeConfig:
    enabled = tuple(
        cast(PodcastDiscoveryProviderId, provider)
        for provider in settings.PODCAST_DISCOVERY_ENABLED_PROVIDERS
        if provider in _PROVIDER_IDS
    )
    if not enabled:
        # Settings validation normally makes this unreachable. Keeping a safe
        # local default prevents unrelated application startup from failing if
        # a dynamically supplied settings object is malformed in a test.
        enabled = ("apple",)

    configured_default = settings.PODCAST_DISCOVERY_DEFAULT_PROVIDER
    if configured_default not in enabled:
        logger.error(
            "Podcast discovery default provider is not enabled; using first enabled provider"
        )
        default_provider = enabled[0]
    else:
        default_provider = cast(PodcastDiscoveryProviderId, configured_default)

    configured_fallback = settings.PODCAST_DISCOVERY_FALLBACK_PROVIDER
    fallback_provider = (
        cast(PodcastDiscoveryProviderId, configured_fallback)
        if configured_fallback in enabled and configured_fallback != default_provider
        else None
    )
    return PodcastDiscoveryRuntimeConfig(
        enabled_providers=enabled,
        default_provider=default_provider,
        fallback_provider=fallback_provider,
        timeout_seconds=max(float(settings.PODCAST_DISCOVERY_TIMEOUT_SECONDS), 1.0),
        max_results=max(int(settings.PODCAST_DISCOVERY_MAX_RESULTS), 1),
        allow_explicit=bool(settings.PODCAST_DISCOVERY_ALLOW_EXPLICIT),
    )


class PodcastDiscoveryPolicyResolver:
    async def resolve(
        self,
        _db: object | None = None,
        _user_id: str | None = None,
    ) -> PodcastDiscoveryPolicy:
        """Build the discovery policy from backend configuration only.

        The arguments remain optional for a small compatibility seam with the
        existing route call sites; discovery selection is intentionally not
        account-scoped.
        """

        runtime = get_podcast_discovery_runtime_config()
        return PodcastDiscoveryPolicy(
            primary_provider=runtime.default_provider,
            fallback_provider=runtime.fallback_provider,
            allowed_languages=("en",),
            allow_explicit=runtime.allow_explicit,
        )


podcast_discovery_policy_resolver = PodcastDiscoveryPolicyResolver()
