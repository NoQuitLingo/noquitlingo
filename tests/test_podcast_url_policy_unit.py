import socket

import httpx
import pytest

from app.services.content.podcast import podcast_outbound as outbound
from app.services.content.podcast.url_policy import (
    PinnedPodcastTarget,
    ResolvedPodcastUrl,
    UnsafePodcastUrlError,
    normalize_podcast_url_identity,
    resolve_podcast_url,
    validate_podcast_url,
)


PUBLIC = "93.184.216.34"
PRIVATE = "10.0.0.7"
LOOPBACK = "127.0.0.1"
LINK_LOCAL = "169.254.169.254"
FAKE_IP = "198.18.0.7"


def _dns(*addresses):
    return [
        (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", (address, 0))
        for address in addresses
    ]


def test_url_validation_removes_fragment_and_normalizes_identity():
    validated = validate_podcast_url(
        "HTTPS://Feeds.Example.com:443/show.xml?x=1#tracking"
    )

    assert validated.value == "https://Feeds.Example.com:443/show.xml?x=1"
    assert validated.identity == "https://feeds.example.com/show.xml?x=1"
    assert (
        normalize_podcast_url_identity("https://feeds.example.com/show.xml?x=1")
        == validated.identity
    )


@pytest.mark.parametrize(
    "value",
    [
        "ftp://feeds.example.com/show.xml",
        "https://user:pass@feeds.example.com/show.xml",
        "https://localhost/show.xml",
        "https://metadata.internal/show.xml",
        "https://127.0.0.1/show.xml",
        "https://198.18.0.7/show.xml",
    ],
)
def test_url_validation_rejects_unsafe_literal_and_authority_forms(value):
    with pytest.raises(UnsafePodcastUrlError):
        validate_podcast_url(value)


@pytest.mark.asyncio
async def test_dns_pinning_returns_ip_connect_url_but_logical_host_identity():
    resolved = await resolve_podcast_url(
        "https://Feeds.Example.com:8443/show.xml",
        resolver=lambda hostname: _dns(PUBLIC),
    )

    assert resolved.validated.identity == "https://feeds.example.com:8443/show.xml"
    assert resolved.targets == (
        PinnedPodcastTarget(
            address=PUBLIC,
            connect_url="https://93.184.216.34:8443/show.xml",
            host_header="feeds.example.com:8443",
            server_hostname="feeds.example.com",
        ),
    )


@pytest.mark.asyncio
async def test_every_dns_answer_must_pass_ssrf_policy():
    with pytest.raises(UnsafePodcastUrlError):
        await resolve_podcast_url(
            "https://feeds.example.com/show.xml",
            resolver=lambda hostname: _dns(PUBLIC, PRIVATE),
        )

    with pytest.raises(UnsafePodcastUrlError):
        await resolve_podcast_url(
            "https://feeds.example.com/show.xml",
            resolver=lambda hostname: _dns(LINK_LOCAL),
            allow_private_feed=True,
        )


@pytest.mark.asyncio
async def test_private_feed_opt_in_is_narrow_and_fake_proxy_ip_is_explicit():
    with pytest.raises(UnsafePodcastUrlError):
        await resolve_podcast_url(
            "https://private.example/show.xml",
            resolver=lambda hostname: _dns(PRIVATE),
        )

    private = await resolve_podcast_url(
        "https://private.example/show.xml",
        allow_private_feed=True,
        resolver=lambda hostname: _dns(PRIVATE),
    )
    assert private.targets[0].address == PRIVATE

    with pytest.raises(UnsafePodcastUrlError):
        await resolve_podcast_url(
            "https://fake.example/show.xml",
            resolver=lambda hostname: _dns(FAKE_IP),
        )
    proxied = await resolve_podcast_url(
        "https://fake.example/show.xml",
        proxy_configured=True,
        resolver=lambda hostname: _dns(FAKE_IP),
    )
    assert proxied.targets[0].address == FAKE_IP


class _Manager:
    def __init__(self, response=None, error=None):
        self.response = response
        self.error = error
        self.closed = False

    async def __aenter__(self):
        if self.error is not None:
            raise self.error
        return self.response

    async def __aexit__(self, exc_type, exc, tb):
        self.closed = True
        return False


class _Client:
    def __init__(self, managers):
        self.managers = list(managers)
        self.calls = []

    def stream(self, method, url, **kwargs):
        self.calls.append((method, url, kwargs))
        return self.managers.pop(0)


@pytest.mark.asyncio
async def test_outbound_connects_to_pinned_ip_and_preserves_host_and_sni(monkeypatch):
    first = PinnedPodcastTarget(
        address=PUBLIC,
        connect_url="https://93.184.216.34/feed.xml",
        host_header="feeds.example.com",
        server_hostname="feeds.example.com",
    )
    second = PinnedPodcastTarget(
        address="93.184.216.35",
        connect_url="https://93.184.216.35/feed.xml",
        host_header="feeds.example.com",
        server_hostname="feeds.example.com",
    )
    resolved = ResolvedPodcastUrl(
        validated=validate_podcast_url("https://feeds.example.com/feed.xml"),
        targets=(first, second),
    )
    monkeypatch.setattr(outbound, "resolve_podcast_url", _return_resolved(resolved))
    response = httpx.Response(200, content=b"ok")
    client = _Client(
        [
            _Manager(error=httpx.ConnectError("first address failed")),
            _Manager(response=response),
        ]
    )

    async with outbound.open_pinned_podcast_stream(
        client,
        "GET",
        "https://feeds.example.com/feed.xml",
        headers={"Accept": "application/rss+xml"},
    ) as pinned:
        assert pinned.connected_address == "93.184.216.35"
        assert pinned.logical_url == "https://feeds.example.com/feed.xml"

    assert len(client.calls) == 2
    method, request_url, kwargs = client.calls[1]
    assert method == "GET"
    assert request_url == "https://93.184.216.35/feed.xml"
    assert kwargs["headers"]["Host"] == "feeds.example.com"
    assert kwargs["headers"]["Connection"] == "close"
    assert kwargs["follow_redirects"] is False
    assert kwargs["extensions"]["sni_hostname"] == "feeds.example.com"


@pytest.mark.asyncio
async def test_outbound_raises_last_transport_error_when_all_pins_fail(monkeypatch):
    target = PinnedPodcastTarget(
        address=PUBLIC,
        connect_url="https://93.184.216.34/feed.xml",
        host_header="feeds.example.com",
        server_hostname="feeds.example.com",
    )
    resolved = ResolvedPodcastUrl(
        validated=validate_podcast_url("https://feeds.example.com/feed.xml"),
        targets=(target,),
    )
    monkeypatch.setattr(outbound, "resolve_podcast_url", _return_resolved(resolved))
    client = _Client([_Manager(error=httpx.ConnectError("failed"))])

    with pytest.raises(httpx.ConnectError, match="failed"):
        async with outbound.open_pinned_podcast_stream(
            client,
            "GET",
            "https://feeds.example.com/feed.xml",
        ):
            pass


def _return_resolved(value):
    async def resolver(*args, **kwargs):
        return value

    return resolver
