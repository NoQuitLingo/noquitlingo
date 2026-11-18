from __future__ import annotations

import time
from collections import OrderedDict
from pathlib import Path
from threading import RLock
from typing import Callable

from app.services.content_providers.comic.manifest import build_fingerprint
from app.services.content_providers.comic.types import (
    ComicArchiveFingerprint,
    ComicManifest,
)
from app.services.content_providers.comic.revision import ComicDocumentRevisionChanged


MANIFEST_BUILDER_VERSION = "comic-manifest-v2"


class ComicManifestCache:
    def __init__(self, max_entries: int = 50, ttl_seconds: int = 300):
        self.max_entries = max_entries
        self.ttl_seconds = ttl_seconds
        self._entries: OrderedDict[str, tuple[float, ComicManifest]] = OrderedDict()
        self._lock = RLock()

    def get_revision(
        self, archive_path: Path, item_id: str, revision: str
    ) -> ComicManifest | None:
        """An exact manifest only; its caller must still acquire a source snapshot."""
        with self._lock:
            for key, (created, manifest) in list(self._entries.items()):
                if (
                    manifest.fingerprint.resolved_path == str(archive_path.resolve())
                    and manifest.item_id == item_id
                    and manifest.fingerprint.document_revision == revision
                    and time.time() - created <= self.ttl_seconds
                ):
                    self._entries.move_to_end(key)
                    return manifest
        return None

    def _key(self, fp: ComicArchiveFingerprint, item_id: str | None = None) -> str:
        stable_item_id = (item_id or "").strip()
        return (
            f"{MANIFEST_BUILDER_VERSION}|{fp.resolved_path}|"
            f"{fp.size_bytes}|{fp.modified_ns}|{fp.document_revision}|{stable_item_id}"
        )

    def get_or_build(
        self,
        archive_path: Path,
        builder: Callable[[], ComicManifest],
        *,
        item_id: str | None = None,
        fingerprint: ComicArchiveFingerprint | None = None,
    ) -> ComicManifest:
        fp = fingerprint or build_fingerprint(archive_path)
        key = self._key(fp, item_id=item_id)
        now = time.time()
        with self._lock:
            cached = self._entries.get(key)
            if cached and now - cached[0] <= self.ttl_seconds:
                self._entries.move_to_end(key)
                return cached[1]
        manifest = builder()
        if manifest.fingerprint.document_revision != fp.document_revision:
            raise ComicDocumentRevisionChanged(manifest.fingerprint.document_revision)
        with self._lock:
            self._entries[key] = (now, manifest)
            self._entries.move_to_end(key)
            while len(self._entries) > self.max_entries:
                self._entries.popitem(last=False)
        return manifest

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()


comic_manifest_cache = ComicManifestCache()
