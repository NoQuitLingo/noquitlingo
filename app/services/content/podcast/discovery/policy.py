from __future__ import annotations

from dataclasses import dataclass
from typing import cast

from app.config import settings

from .models import PodcastDiscoveryPolicy, PodcastDiscoveryProviderId


_PROVIDER_IDS = frozenset({"apple", "podcast_index"})
DEFAULT_DISCOVERY_TIMEOUT_SECONDS = 12.0
DEFAULT_DISCOVERY_MAX_RESULTS = 50


@dataclass(frozen=True, slots=True)
class PodcastDiscoveryRuntimeConfig:
    enabled_providers: tuple[PodcastDiscoveryProviderId, ...]
    timeout_seconds: float = DEFAULT_DISCOVERY_TIMEOUT_SECONDS
    max_results: int = DEFAULT_DISCOVERY_MAX_RESULTS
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

    return PodcastDiscoveryRuntimeConfig(
        enabled_providers=enabled,
        timeout_seconds=DEFAULT_DISCOVERY_TIMEOUT_SECONDS,
        max_results=DEFAULT_DISCOVERY_MAX_RESULTS,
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
            providers=runtime.enabled_providers,
            allowed_languages=("en",),
            allow_explicit=runtime.allow_explicit,
        )


podcast_discovery_policy_resolver = PodcastDiscoveryPolicyResolver()
