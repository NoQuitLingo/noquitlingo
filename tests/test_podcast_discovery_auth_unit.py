import hashlib
import logging

import httpx
import pytest

from app.services.content.podcast.discovery.models import PodcastSearchQuery
from app.services.content.podcast.discovery.podcast_index import (
    PodcastIndexDiscoveryAdapter,
    build_podcast_index_auth_headers,
)
from app.services.content.podcast.discovery.provider import (
    DiscoveryAuthenticationFailed,
)


def test_podcast_index_auth_headers_match_official_sha1_vector():
    headers = build_podcast_index_auth_headers(
        api_key="key",
        api_secret="secret",
        user_agent="NoQuitLingo/test",
        timestamp=1_700_000_000,
    )

    assert headers == {
        "User-Agent": "NoQuitLingo/test",
        "X-Auth-Key": "key",
        "X-Auth-Date": "1700000000",
        "Authorization": "abaf71c02050c31e4d4e6b08c1625173af0445ba",
        "Accept": "application/json",
    }
    assert headers["Authorization"] == hashlib.sha1(b"keysecret1700000000").hexdigest()


@pytest.mark.asyncio
async def test_authentication_failure_never_exposes_credentials(caplog):
    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["X-Auth-Key"] == "private-key"
        assert request.headers["Authorization"] != "private-secret"
        return httpx.Response(401, request=request, text="private-secret")

    caplog.set_level(
        logging.WARNING,
        logger="app.services.content.podcast.discovery.podcast_index",
    )
    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    adapter = PodcastIndexDiscoveryAdapter(
        api_key="private-key",
        api_secret="private-secret",
        user_agent="NoQuitLingo/test",
        client=client,
        retry_count=0,
        allow_test_base_url=True,
        base_url="https://test.invalid/api/1.0",
    )

    try:
        with pytest.raises(DiscoveryAuthenticationFailed) as exc_info:
            await adapter.search(
                PodcastSearchQuery(
                    query="synthetic",
                    limit=1,
                    category_slug=None,
                    allowed_languages=(),
                    allow_explicit=False,
                )
            )
    finally:
        await client.aclose()

    message = str(exc_info.value)
    assert "private-key" not in message
    assert "private-secret" not in message
    assert "private-key" not in caplog.text
    assert "private-secret" not in caplog.text
