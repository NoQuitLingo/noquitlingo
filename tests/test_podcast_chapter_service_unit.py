from __future__ import annotations

from contextlib import asynccontextmanager

import pytest

from app.services.content.podcast.podcast_chapter_service import (
    PodcastChapterDocumentError,
    PodcastChapterResolver,
    parse_podcast_chapter_document,
)
from app.services.content.podcast.podcast_feed_fetch import (
    FeedFetchError,
    FetchedFeedDocument,
)
from app.services.content.podcast.podcast_feed_parser import normalize_feed_document


class _FixtureFetcher:
    def __init__(self, response: bytes | Exception):
        self.response = response
        self.fetch_calls = 0
        self.client_contexts = 0

    @asynccontextmanager
    async def client(self):
        self.client_contexts += 1
        yield object()

    async def fetch(self, _client, source_url: str, *, max_body_bytes: int):
        self.fetch_calls += 1
        if isinstance(self.response, Exception):
            raise self.response
        assert len(self.response) <= max_body_bytes
        return FetchedFeedDocument(body=self.response, final_url=source_url)


def test_rss_parser_extracts_podcast_chapters_source_url():
    document = b"""<?xml version="1.0"?>
    <rss xmlns:podcast="https://podcastindex.org/namespace/1.0">
      <channel><title>Demo</title>
        <item>
          <guid>episode-1</guid><title>Episode</title>
          <enclosure url="https://cdn.example.com/episode.mp3" type="audio/mpeg"/>
          <podcast:chapters url="https://cdn.example.com/chapters.json" type="application/json"/>
        </item>
      </channel>
    </rss>"""

    parsed = normalize_feed_document(document)

    assert parsed["episodes"][0]["chapters"] is None
    assert parsed["episodes"][0]["chapters_source_url"] == (
        "https://cdn.example.com/chapters.json"
    )


def test_parse_podcast_chapter_document_normalizes_supported_fields():
    document = b"""{
      "version": "1.2.0",
      "chapters": [
        {
          "startTime": 12.5,
          "title": "  <b>Part One</b>  ",
          "url": "/notes/one",
          "img": "https://images.example.com/one.jpg",
          "toc": false,
          "id": "part-one"
        },
        {"startTime": 0, "title": "Intro"},
        {"startTime": -1, "title": "Invalid"},
        {"startTime": 30, "title": "", "url": "http://127.0.0.1/private"}
      ]
    }"""

    chapters = parse_podcast_chapter_document(
        document,
        source_url="https://chapters.example.com/show/episode.json",
    )

    assert chapters == [
        {
            "start": 0,
            "start_time_seconds": 0,
            "title": "Intro",
        },
        {
            "start": 12.5,
            "start_time_seconds": 12.5,
            "title": "Part One",
            "link": "https://chapters.example.com/notes/one",
            "image_url": "https://images.example.com/one.jpg",
            "toc": False,
            "chapter_id": "part-one",
        },
    ]


def test_parse_podcast_chapter_document_rejects_invalid_shape():
    with pytest.raises(PodcastChapterDocumentError) as exc_info:
        parse_podcast_chapter_document(
            b'{"version":"1.0"}',
            source_url="https://chapters.example.com/episode.json",
        )

    assert exc_info.value.code == "chapters_json_invalid"


@pytest.mark.asyncio
async def test_resolver_caches_success_and_rejects_unsafe_source():
    fetcher = _FixtureFetcher(b'{"chapters":[{"startTime":0,"title":"Intro"}]}')
    resolver = PodcastChapterResolver(fetcher=fetcher)

    first = await resolver.resolve("https://chapters.example.com/episode.json")
    second = await resolver.resolve("https://chapters.example.com/episode.json")
    unsafe = await resolver.resolve("http://127.0.0.1/private.json")

    assert first == second == [{"start": 0, "start_time_seconds": 0, "title": "Intro"}]
    assert unsafe is None
    assert fetcher.fetch_calls == 1


@pytest.mark.asyncio
async def test_resolver_negative_caches_publisher_failures():
    fetcher = _FixtureFetcher(
        FeedFetchError("rss_transport_error", "publisher unavailable")
    )
    resolver = PodcastChapterResolver(fetcher=fetcher)

    first = await resolver.resolve("https://chapters.example.com/episode.json")
    second = await resolver.resolve("https://chapters.example.com/episode.json")

    assert first is None
    assert second is None
    assert fetcher.fetch_calls == 1
