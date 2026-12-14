"""Pure bundle projection from an admitted package and decoded transcript.

The caller owns authorization, receipt/selection binding, canonical decoding and
memory admission through response serialization. Run this whole-document
projection off the event loop; it is not an arbitrary-size transcript API.
"""

from pathlib import PurePosixPath

from app.language_core.material import restrict_learning
from app.services.content.media_language import (
    subtitle_language,
    subtitle_sample_indices,
)

from app.models.content.audiobook_transcript_schemas import (
    AudiobookTranscriptDocumentV1,
)
from app.models.content.content_schemas import (
    BlockType,
    ContentBlock,
    ContentBundle,
    SourceType,
)
from app.services.content.audiobook.audiobook_identity import (
    build_audiobook_source_id,
    build_local_audiobook_track_id,
)
from app.services.content.audiobook.delivery_manifest import (
    AudiobookDeliveryManifest,
    RetainedAudiobookTrack,
)
from app.services.content_providers.audiobook_provider import (
    build_audiobook_capabilities,
)


def project_audiobook_bundle(
    manifest: AudiobookDeliveryManifest,
    *,
    track_index: int,
    transcript: AudiobookTranscriptDocumentV1 | None,
    transcript_revision: str,
    selected_language: str | None = None,
) -> ContentBundle:
    """Preserve provider output without file discovery, decoding or selection.

    ``missing`` is reserved for an absent document, not an empty one. Revisions
    are supplied by the publication owner, never computed here. Subtitle names
    describe only the manifest's imported sidecar; no generated export is guessed.
    Invalid indices and contradictory document/revision inputs raise ValueError.
    """
    if type(track_index) is not int or not 0 <= track_index < len(manifest.tracks):
        raise ValueError("track_index must identify a track in the manifest")
    if (
        not isinstance(transcript_revision, str)
        or not transcript_revision
        or transcript_revision != transcript_revision.strip()
    ):
        raise ValueError("transcript_revision must be a nonblank, unpadded string")
    if (transcript is None) != (transcript_revision == "missing"):
        raise ValueError("transcript_revision must be 'missing' only for no document")

    track = manifest.tracks[track_index]
    blocks = (
        [
            ContentBlock(
                type=BlockType.AUDIO_SEGMENT,
                text=segment.text,
                sentences=[segment.text],
                start_time=segment.start_time,
                end_time=segment.end_time,
            )
            for segment in transcript.segments
        ]
        if transcript is not None
        else []
    )
    audio_url = f"/api/content/audiobook/{manifest.book_id}/audio?track={track_index}"
    if track.start_time > 0 or track.end_time:
        audio_url += f"#t={track.start_time}"
        if track.end_time:
            audio_url += f",{track.end_time}"

    return ContentBundle(
        id=build_audiobook_source_id(manifest.book_id, track_index),
        source_type=SourceType.AUDIOBOOK,
        title=(
            f"{manifest.title} - {track.title}"
            if len(manifest.tracks) > 1
            else manifest.title
        ),
        audio_url=audio_url,
        blocks=blocks,
        full_text=" ".join(block.text for block in blocks if block.text),
        metadata=restrict_learning(
            {
                **subtitle_language(
                    transcript_revision,
                    language=selected_language
                    or getattr(track, "subtitle_language", None),
                    audio_language=getattr(manifest, "language", None),
                    samples=[
                        blocks[i].text or ""
                        for i in subtitle_sample_indices(len(blocks))
                    ],
                ),
                "book_id": manifest.book_id,
                # Package/source identity is stable across private transcript choices,
                # but changes when the admitted recording package changes.
                "source_revision": manifest.fingerprint,
                "track_index": track_index,
                "track_id": build_local_audiobook_track_id(
                    manifest.book_id, track_index
                ),
                "track_count": len(manifest.tracks),
                "audio_file": track.audio_file
                if isinstance(track, RetainedAudiobookTrack)
                else PurePosixPath(track.media_path).name,
                "subtitle_file": (
                    track.subtitle_file
                    if isinstance(track, RetainedAudiobookTrack)
                    else PurePosixPath(track.subtitle_path).name
                    if track.subtitle_path is not None
                    else None
                ),
                "tracks": [
                    {
                        "index": item.index,
                        "track_id": build_local_audiobook_track_id(
                            manifest.book_id, item.index
                        ),
                        "display_order": item.index,
                        "title": item.title,
                        "start_time": item.start_time,
                        "end_time": item.end_time,
                    }
                    for item in manifest.tracks
                ],
                "start_time": track.start_time,
                "end_time": track.end_time,
                "capabilities": build_audiobook_capabilities(),
                **{
                    key: value
                    for key in ("title", "author", "narrator", "description")
                    if (value := getattr(manifest, key)) is not None
                },
                "managed": True,
                "subtitle_revision": transcript_revision,
            }
        ),
    )
