from __future__ import annotations

from typing import Any, Protocol, runtime_checkable

from .models import (
    PodcastDiscoveryEntry,
    PodcastDiscoveryProviderDescriptor,
    PodcastSearchQuery,
    PodcastTrendingQuery,
)


class DiscoveryError(RuntimeError):
    code = "discovery_error"
    fallback_eligible = False

    def __init__(
        self,
        message: str,
        *,
        retry_after: int | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.safe_message = message
        self.retry_after = retry_after
        self.metadata = metadata or {}

    def to_detail(self) -> dict[str, Any]:
        detail: dict[str, Any] = {
            "code": self.code,
            "message": self.safe_message,
        }
        if self.retry_after is not None:
            detail["retry_after"] = self.retry_after
        detail.update(self.metadata)
        return detail


class DiscoveryNotConfigured(DiscoveryError):
    code = "discovery_not_configured"
    fallback_eligible = True


class DiscoveryProviderUnavailable(DiscoveryError):
    code = "discovery_provider_unavailable"


class DiscoveryAuthenticationFailed(DiscoveryError):
    code = "discovery_authentication_failed"
    fallback_eligible = True


class DiscoveryRateLimited(DiscoveryError):
    code = "discovery_rate_limited"
    fallback_eligible = True


class DiscoveryUnavailable(DiscoveryError):
    code = "discovery_unavailable"
    fallback_eligible = True


class DiscoveryInvalidResponse(DiscoveryError):
    code = "discovery_invalid_response"
    fallback_eligible = True


class DiscoveryRequestRejected(DiscoveryError):
    code = "discovery_request_rejected"


class PodcastDiscoveryProvider(Protocol):
    @property
    def descriptor(self) -> PodcastDiscoveryProviderDescriptor: ...

    async def search(
        self, query: PodcastSearchQuery
    ) -> list[PodcastDiscoveryEntry]: ...

    async def trending(
        self, query: PodcastTrendingQuery
    ) -> list[PodcastDiscoveryEntry]: ...

    async def aclose(self) -> None: ...


@runtime_checkable
class PodcastDiscoveryCacheRefresher(Protocol):
    async def start_cache_refresher(self, *, initial_delay: int = 0) -> None: ...
