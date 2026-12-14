import types

import pytest

from app.models.content.content_schemas import SourceType
from app.services.content_providers.rss_provider import RssProvider


class _Entry(dict):
    def __getattr__(self, item):
        return self[item]


def _make_feed(entries, title="Feed"):
    return types.SimpleNamespace(entries=entries, feed={"title": title})


def test_rss_provider_source_type_and_capabilities():
    provider = RssProvider()

    assert provider.source_type == SourceType.RSS
    caps = provider.get_capabilities()
    assert caps["has_units"] is True
    assert caps["has_text"] is True
    assert caps["has_audio"] is False


def test_extract_sentences_retains_short_and_lowercase_text():
    provider = RssProvider()
    text = "<p>Hello world.</p> short. lowercase sentence. This Is Valid Enough!"

    sentences = provider._extract_sentences(text)

    assert sentences == [
        "Hello world.",
        "short.",
        "lowercase sentence.",
        "This Is Valid Enough!",
    ]


@pytest.mark.asyncio
async def test_get_feed_uses_cache(monkeypatch):
    provider = RssProvider()
    call_count = {"get": 0, "parse": 0}

    class _Response:
        content = b"rss-xml"

        @staticmethod
        def raise_for_status():
            return None

    class _Client:
        def __init__(self, **kwargs):
            self.kwargs = kwargs

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc_val, exc_tb):
            return None

        async def get(self, _url, headers=None):
            call_count["get"] += 1
            assert "User-Agent" in headers
            return _Response()

    def fake_parse(_content):
        call_count["parse"] += 1
        return _make_feed([])

    from app.services.content_providers import rss_provider as module

    monkeypatch.setattr(module.httpx, "AsyncClient", _Client)
    monkeypatch.setattr(module.feedparser, "parse", fake_parse)

    url = "https://example.com/rss.xml"
    feed_1 = await provider._get_feed(url)
    feed_2 = await provider._get_feed(url)

    assert feed_1 is feed_2
    assert call_count["get"] == 1
    assert call_count["parse"] == 1


@pytest.mark.asyncio
async def test_get_feed_raises_value_error_when_http_fails(monkeypatch):
    provider = RssProvider()

    class _Client:
        def __init__(self, **kwargs):
            self.kwargs = kwargs

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc_val, exc_tb):
            return None

        async def get(self, _url, headers=None):
            raise RuntimeError("hard failure")

    from app.services.content_providers import rss_provider as module

    monkeypatch.setattr(module.httpx, "AsyncClient", _Client)

    with pytest.raises(ValueError, match="Failed to fetch RSS feed"):
        await provider._get_feed("https://example.com/rss.xml")


@pytest.mark.asyncio
async def test_fetch_validates_url_and_index(monkeypatch):
    provider = RssProvider()

    with pytest.raises(ValueError, match="url is required"):
        await provider.fetch()

    async def fake_get_feed(_url):
        return _make_feed([])

    monkeypatch.setattr(provider, "_get_feed", fake_get_feed)

    with pytest.raises(ValueError, match="No entries found"):
        await provider.fetch(url="https://example.com/rss.xml")

    async def fake_get_feed_one(_url):
        entry = _Entry(title="T", link="https://x", summary="S")
        return _make_feed([entry])

    monkeypatch.setattr(provider, "_get_feed", fake_get_feed_one)

    with pytest.raises(IndexError, match="out of range"):
        await provider.fetch(url="https://example.com/rss.xml", article_index=9)


@pytest.mark.asyncio
async def test_fetch_builds_content_bundle(monkeypatch):
    provider = RssProvider()

    entry = _Entry(
        title="Interesting Title",
        link="https://example.com/a",
        summary="This Summary Sentence Is Long Enough.",
        content=[types.SimpleNamespace(value="Another Valid Sentence For Parsing.")],
    )

    async def fake_get_feed(_url):
        return _make_feed([entry], title="My Feed")

    monkeypatch.setattr(provider, "_get_feed", fake_get_feed)

    bundle = await provider.fetch(url="https://example.com/rss.xml", article_index=0)

    assert bundle.source_type == SourceType.RSS
    assert bundle.title == "Interesting Title"
    assert bundle.source_url == "https://example.com/a"
    assert bundle.metadata["feed_title"] == "My Feed"
    assert bundle.metadata["total_articles"] == 1
    assert len(bundle.sentences) >= 1
