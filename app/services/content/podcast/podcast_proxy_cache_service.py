"""Podcast audio file store — background download + LRU disk cache.

Architecture (v2 — May 2026):
- Playback never blocks on download. First play uses passthrough to upstream;
  a background download task fetches the full file to disk independently.
- On cache hit (complete ``.bin`` file exists), the client is served from
  disk with full Range/seek support.
- LRU eviction based on file atime keeps storage under budget.
- Download tasks retry on failure with exponential backoff.

Contrast with v1 which coupled playback and download through a single TCP
connection + ``asyncio.Condition`` reader locks. That architecture was
vulnerable to TCP connection degradation over long downloads (70 min+),
which caused client-side playback stalls when the prefetch slowed down.

This module exists as a backward-compatible wrapper. Actual logic lives in
``podcast_file_store.py``. The singleton ``podcast_proxy_cache`` is the
public entry point for both old and new callers.
"""

from __future__ import annotations

import logging
from pathlib import Path

from app.services.content.podcast.podcast_file_store import PodcastFileStore
from app.services.content.core.resource_paths import content_paths

logger = logging.getLogger(__name__)

podcast_proxy_cache = PodcastFileStore()
