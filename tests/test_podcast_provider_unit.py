import types

import pytest

from app.models.content.content_schemas import SourceType
from app.services.content_providers.podcast_provider import PodcastProvider


class _Entry(dict):
    def __getattr__(self, item):
        return self[item]


def _make_feed(entries, title="Podcast"):
    return types.SimpleNamespace(entries=entries, feed={"title": title})


def test_podcast_provider_source_type_and_capabilities():
    provider = PodcastProvider()

    assert provider.source_type == SourceType.PODCAST
    caps = provider.get_capabilities()
    assert caps["has_audio"] is True
    assert caps["has_timeline"] is True
    assert caps["has_text"] is False


def test_extract_audio_url_prefers_audio_or_enclosure():
    provider = PodcastProvider()

    entry_audio_type = {"links": [{"type": "audio/mpeg", "href": "a.mp3"}]}
    entry_enclosure = {"links": [{"rel": "enclosure", "href": "b.mp3"}]}
    entry_none = {"links": [{"type": "text/html", "href": "x"}]}

    assert provider._extract_audio_url(entry_audio_type) == "a.mp3"
    assert provider._extract_audio_url(entry_enclosure) == "b.mp3"
    assert provider._extract_audio_url(entry_none) is None


@pytest.mark.asyncio
async def test_fetch_validates_required_feed_url_and_indices(monkeypatch):
    provider = PodcastProvider()

    with pytest.raises(ValueError, match="feed_url is required"):
        await provider.fetch()

    async def empty_feed(_url):
        return _make_feed([])

    monkeypatch.setattr(provider, "_get_feed", empty_feed)
    with pytest.raises(ValueError, match="No episodes found"):
        await provider.fetch(feed_url="https://example.com/feed.xml")

    async def one_feed(_url):
        entry = _Entry(title="Ep", link="https://example.com/e1")
        return _make_feed([entry])

    monkeypatch.setattr(provider, "_get_feed", one_feed)
    with pytest.raises(IndexError, match="out of range"):
        await provider.fetch(feed_url="https://example.com/feed.xml", episode_index=7)


@pytest.mark.asyncio
async def test_fetch_builds_podcast_bundle(monkeypatch):
    provider = PodcastProvider()

    entry = _Entry(
        title="Episode 1",
        link="https://example.com/e1",
        summary="This Summary Is Long Enough To Be A Sentence.",
        links=[{"type": "audio/mpeg", "href": "https://cdn.example.com/e1.mp3"}],
        itunes_duration="12:34",
    )

    async def fake_get_feed(_url):
        return _make_feed([entry], title="My Podcast")

    monkeypatch.setattr(provider, "_get_feed", fake_get_feed)

    bundle = await provider.fetch(url="https://example.com/feed.xml", article_index=0)

    assert bundle.source_type == SourceType.PODCAST
    assert bundle.title == "Episode 1"
    assert bundle.audio_url == "https://cdn.example.com/e1.mp3"
    assert bundle.source_url == "https://example.com/e1"
    assert bundle.metadata["podcast_title"] == "My Podcast"
    assert bundle.metadata["duration"] == "12:34"


@pytest.mark.asyncio
async def test_fetch_falls_back_to_description_content_and_no_link_hash(monkeypatch):
    provider = PodcastProvider()

    entry = _Entry(
        title="Episode 2",
        link="https://example.com/e2",
        summary="",
        description="This Description Is Also Long Enough To Survive Filtering.",
        links=[],
    )

    async def fake_get_feed(_url):
        return _make_feed([entry])

    monkeypatch.setattr(provider, "_get_feed", fake_get_feed)

    bundle = await provider.fetch(
        feed_url="https://example.com/feed.xml", episode_index=0
    )

    assert bundle.audio_url is None
    assert len(bundle.sentences) >= 1
