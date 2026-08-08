from __future__ import annotations

from typing import Any, Protocol, runtime_checkable

from .models import (
    PodcastDirectoryEntry,
    PodcastDirectoryProviderDescriptor,
    PodcastSearchQuery,
    PodcastTrendingQuery,
)


class DirectoryError(RuntimeError):
    code = "directory_error"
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


class DirectoryNotConfigured(DirectoryError):
    code = "directory_not_configured"
    fallback_eligible = True


class DirectoryProviderUnavailable(DirectoryError):
    code = "directory_provider_unavailable"


class DirectoryAuthenticationFailed(DirectoryError):
    code = "directory_authentication_failed"
    fallback_eligible = True


class DirectoryRateLimited(DirectoryError):
    code = "directory_rate_limited"
    fallback_eligible = True


class DirectoryUnavailable(DirectoryError):
    code = "directory_unavailable"
    fallback_eligible = True


class DirectoryInvalidResponse(DirectoryError):
    code = "directory_invalid_response"
    fallback_eligible = True


class DirectoryRequestRejected(DirectoryError):
    code = "directory_request_rejected"


class PodcastDirectoryProvider(Protocol):
    @property
    def descriptor(self) -> PodcastDirectoryProviderDescriptor: ...

    async def search(
        self, query: PodcastSearchQuery
    ) -> list[PodcastDirectoryEntry]: ...

    async def trending(
        self, query: PodcastTrendingQuery
    ) -> list[PodcastDirectoryEntry]: ...

    async def aclose(self) -> None: ...


@runtime_checkable
class PodcastDirectoryCacheRefresher(Protocol):
    async def start_cache_refresher(self, *, initial_delay: int = 0) -> None: ...
