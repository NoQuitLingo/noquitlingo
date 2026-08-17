import logging

import httpx
import pytest

from app.services.content.podcast.podcast_feed_fetch import (
    BoundedPodcastFeedFetcher,
    FeedFetchError,
    FetchedFeedDocument,
)
from app.services.content.podcast.podcast_feed_parser import (
    InProcessPodcastFeedParser,
)


class _ChunkedStream(httpx.AsyncByteStream):
    def __init__(self, *chunks: bytes) -> None:
        self._chunks = chunks

    async def __aiter__(self):
        for chunk in self._chunks:
            yield chunk


@pytest.mark.asyncio
async def test_feed_fetch_uses_system_hostname_transport(monkeypatch):
    async def reject_dns_pinning(*_args, **_kwargs):
        raise AssertionError("RSS fetch should not pre-resolve or pin the hostname")

    monkeypatch.setattr(
        "app.services.content.podcast.podcast_outbound.resolve_podcast_url",
        reject_dns_pinning,
    )

    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.host == "feeds.example.com"
        return httpx.Response(200, content=b"<rss />")

    fetcher = BoundedPodcastFeedFetcher(retry_count=0)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        result = await fetcher.fetch(
            client,
            "https://feeds.example.com/show.xml",
            max_body_bytes=1024,
        )

    assert result.body == b"<rss />"


@pytest.mark.asyncio
async def test_feed_fetch_rejects_literal_private_url_before_transport():
    requests = 0

    async def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal requests
        requests += 1
        return httpx.Response(200, content=b"<rss />")

    fetcher = BoundedPodcastFeedFetcher(retry_count=0)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(FeedFetchError) as exc_info:
            await fetcher.fetch(
                client,
                "http://127.0.0.1/feed.xml",
                max_body_bytes=1024,
            )

    assert exc_info.value.code == "rss_unsafe_url"
    assert requests == 0


@pytest.mark.asyncio
async def test_feed_fetch_revalidates_redirect_url_before_transport():
    requested_urls: list[str] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        requested_urls.append(str(request.url))
        return httpx.Response(
            302,
            headers={"Location": "http://169.254.169.254/latest/meta-data"},
        )

    fetcher = BoundedPodcastFeedFetcher(retry_count=0)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(FeedFetchError) as exc_info:
            await fetcher.fetch(
                client,
                "https://feeds.example.com/show.xml",
                max_body_bytes=1024,
            )

    assert exc_info.value.code == "rss_unsafe_url"
    assert requested_urls == ["https://feeds.example.com/show.xml"]


@pytest.mark.asyncio
async def test_bounded_fetch_rejects_oversized_content_length():
    async def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            headers={"Content-Length": "11"},
            stream=_ChunkedStream(b"ignored"),
        )

    fetcher = BoundedPodcastFeedFetcher(retry_count=0)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(FeedFetchError) as exc_info:
            await fetcher.fetch(
                client,
                "https://feeds.example.com/show.xml",
                max_body_bytes=10,
            )

    assert exc_info.value.code == "rss_body_too_large"


@pytest.mark.asyncio
async def test_bounded_fetch_enforces_stream_limit_without_content_length():
    async def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, stream=_ChunkedStream(b"12345", b"678901"))

    fetcher = BoundedPodcastFeedFetcher(retry_count=0)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(FeedFetchError) as exc_info:
            await fetcher.fetch(
                client,
                "https://feeds.example.com/show.xml",
                max_body_bytes=10,
            )

    assert exc_info.value.code == "rss_body_too_large"


@pytest.mark.asyncio
async def test_bounded_fetch_returns_bytes():
    body = b"<rss><channel /></rss>"

    async def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            stream=_ChunkedStream(body[:8], body[8:]),
        )

    fetcher = BoundedPodcastFeedFetcher(retry_count=0)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        result = await fetcher.fetch(
            client,
            "https://feeds.example.com/show.xml",
            max_body_bytes=1024,
        )

    assert isinstance(result, FetchedFeedDocument)
    assert isinstance(result.body, bytes)
    assert result.body == body
    assert result.response_bytes == len(body)


@pytest.mark.asyncio
async def test_fetch_retry_log_omits_url_query_secret(caplog):
    attempts = 0

    async def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        raise httpx.ConnectError("offline")

    caplog.set_level(
        logging.WARNING,
        logger="app.services.content.podcast.podcast_feed_fetch",
    )
    fetcher = BoundedPodcastFeedFetcher(retry_count=1)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(FeedFetchError):
            await fetcher.fetch(
                client,
                "https://feeds.example.com/show.xml?token=super-secret",
                max_body_bytes=1024,
            )

    assert attempts == 2
    assert "feeds.example.com" in caplog.text
    assert "super-secret" not in caplog.text


@pytest.mark.asyncio
async def test_bounded_fetch_follows_valid_redirect_and_returns_final_url():
    requested_urls = []

    async def handler(request: httpx.Request) -> httpx.Response:
        requested_urls.append(str(request.url))
        if len(requested_urls) == 1:
            return httpx.Response(
                302,
                headers={"Location": "https://cdn.example.com/final.xml"},
            )
        return httpx.Response(200, content=b"<rss />")

    fetcher = BoundedPodcastFeedFetcher(retry_count=0)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        result = await fetcher.fetch(
            client,
            "https://feeds.example.com/start.xml",
            max_body_bytes=1024,
        )

    assert requested_urls == [
        "https://feeds.example.com/start.xml",
        "https://cdn.example.com/final.xml",
    ]
    assert result.final_url == "https://cdn.example.com/final.xml"
    assert result.body == b"<rss />"


@pytest.mark.asyncio
async def test_in_process_parser_passes_bytes_to_feedparser(monkeypatch):
    received = None

    class _Parsed:
        bozo = False
        feed = {"title": "Bytes Feed"}
        entries = []

    def fake_parse(document):
        nonlocal received
        received = document
        return _Parsed()

    monkeypatch.setattr(
        "app.services.content.podcast.podcast_feed_parser.feedparser.parse",
        fake_parse,
    )

    parsed = await InProcessPodcastFeedParser().parse(b"<rss />")

    assert received == b"<rss />"
    assert parsed["feed"]["title"] == "Bytes Feed"
