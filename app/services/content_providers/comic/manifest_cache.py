from __future__ import annotations

import time
from collections import OrderedDict
from pathlib import Path
from typing import Callable

from app.services.content_providers.comic.manifest import build_fingerprint
from app.services.content_providers.comic.types import ComicManifest


MANIFEST_BUILDER_VERSION = "comic-manifest-v1"


class ComicManifestCache:
    def __init__(self, max_entries: int = 50, ttl_seconds: int = 300):
        self.max_entries = max_entries
        self.ttl_seconds = ttl_seconds
        self._entries: OrderedDict[str, tuple[float, ComicManifest]] = OrderedDict()

    def _key(self, archive_path: Path, item_id: str | None = None) -> str:
        fp = build_fingerprint(archive_path)
        stable_item_id = (item_id or "").strip()
        return (
            f"{MANIFEST_BUILDER_VERSION}|{fp.resolved_path}|"
            f"{fp.size_bytes}|{fp.modified_ns}|{stable_item_id}"
        )

    def get_or_build(
        self,
        archive_path: Path,
        builder: Callable[[], ComicManifest],
        *,
        item_id: str | None = None,
    ) -> ComicManifest:
        key = self._key(archive_path, item_id=item_id)
        now = time.time()
        cached = self._entries.get(key)
        if cached and now - cached[0] <= self.ttl_seconds:
            self._entries.move_to_end(key)
            return cached[1]
        manifest = builder()
        self._entries[key] = (now, manifest)
        self._entries.move_to_end(key)
        while len(self._entries) > self.max_entries:
            self._entries.popitem(last=False)
        return manifest

    def clear(self) -> None:
        self._entries.clear()


comic_manifest_cache = ComicManifestCache()
