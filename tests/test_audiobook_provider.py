import json
from pathlib import Path

import pytest
from PIL import Image

from app.services.content_providers.audiobook_provider import AudiobookProvider


def _create_book_with_audio(root: Path, book_id: str, filename: str) -> Path:
    book_dir = root / book_id
    book_dir.mkdir(parents=True, exist_ok=True)
    (book_dir / filename).write_bytes(b"fake-audio")
    return book_dir


def _create_managed_book(root: Path) -> tuple[str, Path]:
    asset_id = "12345678-1234-4567-89ab-123456789abc"
    book_id = f"managed-{asset_id}"
    book_dir = root / "managed-uploads" / asset_id[:2] / asset_id
    (book_dir / "media").mkdir(parents=True)
    (book_dir / "source-subtitles").mkdir()
    (book_dir / "derived" / "transcripts").mkdir(parents=True)
    (book_dir / "media" / "000001.mp3").write_bytes(b"first")
    (book_dir / "media" / "000002.wav").write_bytes(b"second")
    (book_dir / "source-subtitles" / "000001.vtt").write_text(
        "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nsource\n",
        encoding="utf-8",
    )
    (book_dir / "derived" / "transcripts" / "000001.srt").write_text(
        "1\n00:00:00,000 --> 00:00:01,000\nderived\n",
        encoding="utf-8",
    )
    (book_dir / "manifest.json").write_text(
        json.dumps(
            {
                "version": 1,
                "kind": "managed_audiobook",
                "asset_id": asset_id,
                "book_id": book_id,
                "fingerprint": "a" * 64,
                "title": "Managed Book",
                "author": "Safe Author",
                "tracks": [
                    {
                        "index": 0,
                        "title": "Manifest First",
                        "media_path": "media/000002.wav",
                        "start_time": 0,
                        "end_time": None,
                        "subtitle_path": None,
                    },
                    {
                        "index": 1,
                        "title": "Manifest Second",
                        "media_path": "media/000001.mp3",
                        "start_time": 0,
                        "end_time": None,
                        "subtitle_path": "source-subtitles/000001.vtt",
                    },
                ],
            }
        ),
        encoding="utf-8",
    )
    return book_id, book_dir


@pytest.mark.asyncio
async def test_fetch_returns_empty_blocks_when_subtitle_missing(tmp_path: Path):
    provider = AudiobookProvider()
    provider.AUDIOBOOK_DIR = tmp_path

    _create_book_with_audio(tmp_path, "book-no-sub", "audio.mp3")

    bundle = await provider.fetch(book_id="book-no-sub", track_index=0)

    assert bundle.source_type.value == "audiobook"
    assert bundle.blocks == []
    assert bundle.audio_url == "/api/content/audiobook/book-no-sub/audio?track=0"
    assert bundle.metadata.get("subtitle_file") is None


@pytest.mark.parametrize(
    "audio_name, expected_mime",
    [
        ("audio.mp3", "audio/mpeg"),
        ("audio.m4a", "audio/mp4"),
        ("audio.wav", "audio/wav"),
    ],
)
def test_get_audio_file_supports_common_formats(
    tmp_path: Path,
    audio_name: str,
    expected_mime: str,
):
    provider = AudiobookProvider()
    provider.AUDIOBOOK_DIR = tmp_path

    book_id = f"book-{audio_name.split('.')[-1]}"
    _create_book_with_audio(tmp_path, book_id, audio_name)

    result = provider.get_audio_file(book_id)

    assert result is not None
    audio_path, mime_type = result
    assert audio_path.name == audio_name
    assert mime_type == expected_mime


def test_list_audiobooks_exposes_only_explicit_canonical_identity(tmp_path: Path):
    provider = AudiobookProvider()
    provider.AUDIOBOOK_DIR = tmp_path
    identified = _create_book_with_audio(
        tmp_path,
        "identified-book",
        "audio.mp3",
    )
    (identified / "metadata.json").write_text(
        json.dumps({"canonical_id": " urn:isbn:9780000000001 "}),
        encoding="utf-8",
    )
    _create_book_with_audio(tmp_path, "folder-name-only", "audio.mp3")

    books = {book["id"]: book for book in provider.list_audiobooks()}

    assert books["identified-book"]["canonical_id"] == "urn:isbn:9780000000001"
    assert books["folder-name-only"]["canonical_id"] is None


def test_list_audiobooks_detects_front_webp_cover(tmp_path: Path):
    provider = AudiobookProvider()
    provider.AUDIOBOOK_DIR = tmp_path
    book_dir = _create_book_with_audio(tmp_path, "book-front-cover", "audio.mp3")
    Image.new("RGB", (640, 640), "blue").save(book_dir / "front.webp")

    [book] = provider.list_audiobooks()

    assert book["cover_image_url"] == "/api/content/audiobook/book-front-cover/cover"
    cover = provider.get_cover_file("book-front-cover")
    assert cover is not None
    cover_path, mime_type = cover
    assert cover_path.name == "front.webp"
    assert mime_type == "image/webp"


def test_managed_manifest_is_authoritative_and_excluded_from_operator_plane(
    tmp_path: Path,
):
    provider = AudiobookProvider()
    provider.AUDIOBOOK_DIR = tmp_path
    _create_book_with_audio(tmp_path, "operator-book", "audio.ogg")
    book_id, _book_dir = _create_managed_book(tmp_path)

    operator_books = provider.list_audiobooks(include_managed=False)
    all_books = provider.list_audiobooks()

    assert [book["id"] for book in operator_books] == ["operator-book"]
    managed = next(book for book in all_books if book["id"] == book_id)
    assert managed["canonical_id"] is None
    assert managed["title"] == "Managed Book"
    assert [track["title"] for track in provider.get_tracks(book_id)] == [
        "Manifest First",
        "Manifest Second",
    ]
    assert provider.get_audio_file(book_id, 0)[0].name == "000002.wav"


@pytest.mark.asyncio
async def test_managed_generated_transcript_precedes_source_sidecar(tmp_path: Path):
    provider = AudiobookProvider()
    provider.AUDIOBOOK_DIR = tmp_path
    book_id, book_dir = _create_managed_book(tmp_path)

    bundle = await provider.fetch(book_id=book_id, track_index=1)
    target = provider.get_transcription_target(book_id, 1)

    assert bundle.full_text == "derived"
    assert bundle.metadata["subtitle_file"] == "000001.srt"
    assert target.subtitle_path == book_dir / "derived" / "transcripts" / "000001.srt"
