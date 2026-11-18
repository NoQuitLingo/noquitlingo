from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal, Protocol

from app.models.content.content_upload_orm import ContentUploadAsset
from app.services.content.upload.store import ContentUploadStore, PublishedUpload


IndexRunner = Callable[[], Awaitable[dict[str, Any]]]


class ContentUploadDomainAdapter(Protocol):
    """The small internal seam between shared lifecycle and two content domains."""

    content_kind: Literal["reading", "audiobook"]

    async def refresh_index(self) -> dict[str, Any]: ...

    def find_published(self, asset: ContentUploadAsset) -> PublishedUpload | None: ...

    def quarantine(
        self, asset: ContentUploadAsset, *, storage_rel_path: str
    ) -> Path | None: ...


@dataclass(frozen=True, slots=True)
class ReadingUploadAdapter:
    store: ContentUploadStore
    index_runner: IndexRunner
    content_kind: Literal["reading"] = "reading"

    async def refresh_index(self) -> dict[str, Any]:
        return await self.index_runner()

    def find_published(self, asset: ContentUploadAsset) -> PublishedUpload | None:
        return self.store.find_published(sha256=asset.sha256, format_name=asset.format)

    def quarantine(
        self, asset: ContentUploadAsset, *, storage_rel_path: str
    ) -> Path | None:
        return self.store.quarantine_removed(storage_rel_path, asset_id=asset.id)


@dataclass(frozen=True, slots=True)
class AudiobookUploadAdapter:
    store: ContentUploadStore
    index_runner: IndexRunner
    content_kind: Literal["audiobook"] = "audiobook"

    async def refresh_index(self) -> dict[str, Any]:
        return await self.index_runner()

    def find_published(self, asset: ContentUploadAsset) -> PublishedUpload | None:
        return self.store.find_published_audiobook(asset_id=asset.id)

    def quarantine(
        self, asset: ContentUploadAsset, *, storage_rel_path: str
    ) -> Path | None:
        return self.store.quarantine_removed_audiobook(
            storage_rel_path, asset_id=asset.id
        )
