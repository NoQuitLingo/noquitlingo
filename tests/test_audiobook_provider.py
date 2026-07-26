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
