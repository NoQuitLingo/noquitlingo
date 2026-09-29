"""Maximum supported directory controls fit the bundle reader's fixed RAM lane."""

import gc
import hashlib
import json
import tracemalloc

from app.services.content.audiobook import managed_audiobook_bundle as reader
from app.services.content.audiobook.managed_audiobook_read import AudiobookMediaRead
from app.services.content.audiobook.normalized_transcripts import (
    NormalizedTranscriptPublication,
    TranscriptDocumentReference,
    TranscriptIdentity,
)
from app.services.content.core.canonical_json_stream import canonical_json_bytes
from tests.test_managed_audiobook_read_unit import resource


def test_maximum_unicode_directory_decodes_and_projects_within_admission(tmp_path):
    digest = hashlib.sha256(b"x").hexdigest()
    book = "x" * 255
    raw = dict(
        format_version=1,
        fingerprint_version=1,
        book_id=book,
        fingerprint="b" * 64,
        build_fingerprint="d" * 64,
        title="😀" * 200,
        author="😀" * 200,
        narrator="😀" * 200,
        description="😀" * 4000,
        accepted_size_bytes=6144,
        physical_audio_count=2048,
        cover_path=None,
        components=[
            dict(
                key=f"media/{i:06}.wav",
                kind="audio",
                sha256=digest,
                size_bytes=1,
                media_type="audio/wav",
                duration=1.0,
                codec="pcm_s16le",
                embedded=False,
            )
            for i in range(2048)
        ]
        + [
            dict(
                key=f"source-subtitles/{i:06}.srt",
                kind="subtitle",
                sha256=digest,
                size_bytes=1,
                media_type="application/x-subrip",
                duration=None,
                codec=None,
                embedded=False,
            )
            for i in range(4096)
        ],
        tracks=[
            dict(
                index=i,
                title="😀" * 200,
                media_path=f"media/{i // 2:06}.wav",
                subtitle_path=f"source-subtitles/{i:06}.srt",
                start_time=0.0,
                end_time=1.0,
            )
            for i in range(4096)
        ],
    )
    encoded = canonical_json_bytes(raw)
    directory = resource("resources", "resource_manifest", encoded, "application/json")
    path = tmp_path / "directory.json"
    path.write_bytes(encoded)
    read = reader.AudiobookBundleRead(
        AudiobookMediaRead(
            book, 0, directory, resource("media/000000.wav", "audio", b"x", "audio/wav")
        ),
        1,
        0.0,
        1.0,
        NormalizedTranscriptPublication(
            "default",
            TranscriptIdentity(book, "track", "b" * 64),
            "und",
            "e" * 64,
            TranscriptDocumentReference("e" * 64, 34, 0),
        ),
        None,
    )
    del encoded, raw
    gc.collect()
    tracemalloc.start()
    try:
        content = reader._project(
            read,
            path,
            None,
            tmp_path / "bundle.json",
            4 * directory.object_size + 65536,
        )
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert peak < reader._PROJECT_RAM
    assert directory.object_size > 5 * 1024**2 - 64 * 1024
    payload = json.loads(content.path.read_bytes())
    assert len(payload["metadata"]["tracks"]) == 4096
    assert payload["metadata"]["tracks"][-1]["title"] == "😀" * 200
    assert content.size_bytes == content.path.stat().st_size
