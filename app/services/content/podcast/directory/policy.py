from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import cast

from app.config import settings

from .models import PodcastDirectoryPolicy, PodcastDirectoryProviderId


logger = logging.getLogger(__name__)
_PROVIDER_IDS = frozenset({"apple", "podcast_index"})


@dataclass(frozen=True, slots=True)
class PodcastDirectoryRuntimeConfig:
    enabled_providers: tuple[PodcastDirectoryProviderId, ...]
    default_provider: PodcastDirectoryProviderId
    fallback_provider: PodcastDirectoryProviderId | None
    timeout_seconds: float
    max_results: int
    allow_explicit: bool = False


def get_podcast_directory_runtime_config() -> PodcastDirectoryRuntimeConfig:
    enabled = tuple(
        cast(PodcastDirectoryProviderId, provider)
        for provider in settings.PODCAST_DIRECTORY_ENABLED_PROVIDERS
        if provider in _PROVIDER_IDS
    )
    if not enabled:
        # Settings validation normally makes this unreachable. Keeping a safe
        # local default prevents unrelated application startup from failing if
        # a dynamically supplied settings object is malformed in a test.
        enabled = ("apple",)

    configured_default = settings.PODCAST_DIRECTORY_DEFAULT_PROVIDER
    if configured_default not in enabled:
        logger.error(
            "Podcast directory default provider is not enabled; using first enabled provider"
        )
        default_provider = enabled[0]
    else:
        default_provider = cast(PodcastDirectoryProviderId, configured_default)

    configured_fallback = settings.PODCAST_DIRECTORY_FALLBACK_PROVIDER
    fallback_provider = (
        cast(PodcastDirectoryProviderId, configured_fallback)
        if configured_fallback in enabled and configured_fallback != default_provider
        else None
    )
    return PodcastDirectoryRuntimeConfig(
        enabled_providers=enabled,
        default_provider=default_provider,
        fallback_provider=fallback_provider,
        timeout_seconds=max(float(settings.PODCAST_DIRECTORY_TIMEOUT_SECONDS), 1.0),
        max_results=max(int(settings.PODCAST_DIRECTORY_MAX_RESULTS), 1),
        allow_explicit=bool(settings.PODCAST_DIRECTORY_ALLOW_EXPLICIT),
    )


class PodcastDirectoryPolicyResolver:
    async def resolve(
        self,
        _db: object | None = None,
        _user_id: str | None = None,
    ) -> PodcastDirectoryPolicy:
        """Build the directory policy from backend configuration only.

        The arguments remain optional for a small compatibility seam with the
        existing route call sites; directory selection is intentionally not
        account-scoped.
        """

        runtime = get_podcast_directory_runtime_config()
        return PodcastDirectoryPolicy(
            primary_provider=runtime.default_provider,
            fallback_provider=runtime.fallback_provider,
            allowed_languages=("en",),
            allow_explicit=runtime.allow_explicit,
        )


podcast_directory_policy_resolver = PodcastDirectoryPolicyResolver()
