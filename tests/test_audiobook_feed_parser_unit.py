from __future__ import annotations

from pathlib import Path

import pytest

from app.services.content.audiobook.feed_parser import (
    AudiobookFeedParseError,
    normalize_audiobook_feed_document,
)


def _feed(items: str, *, title: str = "A Test Book by Jane Writer") -> bytes:
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
  <channel>
    <title>{title}</title>
    <author>Public Audio</author>
    <description><![CDATA[<p>A <strong>book</strong> description.</p>]]></description>
    <language>en_US</language>
    <image><url>https://images.example.test/cover.jpg</url></image>
    {items}
  </channel>
</rss>""".encode()


def _item(
    guid: str,
    title: str,
    url: str,
    *,
    episode: int | None = None,
    duration: str = "00:01:30",
) -> str:
    number = f"<itunes:episode>{episode}</itunes:episode>" if episode else ""
    return f"""
<item>
  <guid>{guid}</guid>
  <title>{title}</title>
  {number}
  <itunes:duration>{duration}</itunes:duration>
  <enclosure url="{url}" length="1234" type="audio/mpeg" />
</item>"""


def _parse(document: bytes):
    return normalize_audiobook_feed_document(
        document,
        request_url="https://feeds.example.test/book.xml",
    )


def test_normalizes_book_metadata_and_explicit_chapter_order() -> None:
    parsed = _parse(
        _feed(
            _item(
                "second",
                "Chapter 2",
                "https://media.example.test/2.mp3",
                episode=2,
            )
            + _item(
                "first",
                "Chapter 1",
                "https://media.example.test/1.mp3",
                episode=1,
            )
        )
    )

    assert parsed.title == "A Test Book"
    assert parsed.author == "Jane Writer"
    assert parsed.publisher == "Public Audio"
    assert parsed.description == "A book description."
    assert parsed.language == "en-us"
    assert parsed.ordering_basis == "explicit_episode"
    assert parsed.ordering_ambiguous is False
    assert [chapter.title for chapter in parsed.chapters] == [
        "Chapter 1",
        "Chapter 2",
    ]
    assert parsed.known_duration_seconds == 180
    assert parsed.duration_complete is True
    assert len(parsed.revision) == 64


def test_deduplicates_identical_entries_and_counts_unsupported_entries() -> None:
    playable = _item("same-guid", "Chapter 1", "https://media.example.test/1.mp3")
    unsupported = "<item><guid>notes</guid><title>Show notes</title></item>"

    parsed = _parse(_feed(playable + playable + unsupported))

    assert len(parsed.chapters) == 1
    assert parsed.unsupported_entry_count == 1
    assert parsed.source_entry_count == 3


def test_rejects_conflicting_duplicate_upstream_identity() -> None:
    document = _feed(
        _item("same-guid", "Chapter 1", "https://media.example.test/1.mp3")
        + _item("same-guid", "Replacement", "https://media.example.test/2.mp3")
    )

    with pytest.raises(AudiobookFeedParseError) as error:
        _parse(document)

    assert error.value.code == "audiobook_feed_conflicting_identity"


@pytest.mark.parametrize(
    "url",
    [
        "http://127.0.0.1/private.mp3",
        "https://user:password@media.example.test/private.mp3",
        "https://media.example.test/chapter.mp3?access_token=secret",
    ],
)
def test_excludes_unsafe_or_credential_bearing_audio_urls(url: str) -> None:
    with pytest.raises(AudiobookFeedParseError) as error:
        _parse(_feed(_item("one", "Chapter 1", url)))

    assert error.value.code == "audiobook_feed_no_supported_audio"


def test_retained_loyal_books_fixture_preserves_document_chapter_order() -> None:
    document = (
        Path(__file__).parent
        / "fixtures"
        / "audiobook"
        / "loyalbooks-huckleberry-finn.xml"
    ).read_bytes()

    parsed = _parse(document)

    assert parsed.title == "The Adventures of Huckleberry Finn"
    assert parsed.author == "Mark Twain"
    assert parsed.language == "en-us"
    assert len(parsed.chapters) == 43
    assert parsed.ordering_basis == "document"
    assert parsed.ordering_ambiguous is False
    assert [chapter.title for chapter in parsed.chapters[:3]] == [
        "Chapter 01",
        "Chapter 02",
        "Chapter 03",
    ]
    assert parsed.duration_complete is True


def test_retained_librivox_fixture_handles_zero_sizes_without_guids() -> None:
    document = (
        Path(__file__).parent / "fixtures" / "audiobook" / "librivox-20-poemas.xml"
    ).read_bytes()

    parsed = _parse(document)

    assert parsed.language == "es"
    assert len(parsed.chapters) == 20
    assert parsed.ordering_basis == "explicit_episode"
    assert parsed.ordering_ambiguous is False
    assert [chapter.explicit_episode for chapter in parsed.chapters] == list(
        range(1, 21)
    )
    assert all(chapter.file_size_bytes is None for chapter in parsed.chapters)
    assert parsed.duration_complete is True


def test_revision_changes_when_material_chapter_metadata_changes() -> None:
    before = _parse(
        _feed(_item("one", "Chapter 1", "https://media.example.test/1.mp3"))
    )
    after = _parse(
        _feed(_item("one", "Chapter One", "https://media.example.test/1.mp3"))
    )

    assert before.revision != after.revision
    assert before.chapters[0].upstream_identity == after.chapters[0].upstream_identity
