"""Preparation and identity for shared RSS audiobook transcripts."""

from __future__ import annotations

import hashlib
import uuid

from fastapi.concurrency import run_in_threadpool

from app.services.content.audiobook.audio_asset_service import PreparedAudiobookAudio
from app.services.content.audiobook.audiobook_subtitles import (
    AudiobookTranscriptionTarget,
    prepare_transcription_target,
)
from app.services.content.audiobook.feed_module import RssAudiobookTrackSource
from app.services.content.core.resource_paths import content_paths


def rss_transcription_resource_key(track_id: str, source_revision: str) -> str:
    """Stable task identity while exact bytes are being acquired."""

    return hashlib.sha256(
        f"rss-audiobook\0{track_id}\0{source_revision}".encode("utf-8")
    ).hexdigest()


async def prepare_rss_transcription_target(
    source: RssAudiobookTrackSource,
    asset: PreparedAudiobookAudio,
) -> AudiobookTranscriptionTarget:
    if source.media_revision is None:
        raise ValueError("RSS audiobook source revision is required")
    if asset.book_id != source.book_id or asset.track_id != source.track_id:
        raise ValueError("Prepared RSS audiobook audio identity does not match")
    root = content_paths.root.resolve()
    directory = (
        content_paths.rss_audiobook_transcripts.resolve()
        / source.track_id
        / asset.media_revision
    ).resolve()
    if not directory.is_relative_to(content_paths.rss_audiobook_transcripts.resolve()):
        raise ValueError("RSS audiobook transcript path escaped its root")
    directory.mkdir(parents=True, exist_ok=True)
    # Different source revisions may discover the same exact bytes concurrently.
    # Each job writes a private candidate; publication selects one immutable file.
    subtitle_path = directory / f"{uuid.uuid4().hex}.srt"
    return await run_in_threadpool(
        prepare_transcription_target,
        root=root,
        book_id=source.book_id,
        track_index=source.track_index,
        audio_path=asset.path,
        current_subtitle=None,
        output_path=subtitle_path,
        observed_subtitles=(subtitle_path,),
    )
