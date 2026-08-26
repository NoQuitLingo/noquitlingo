import ssl

from app.services.content.podcast import podcast_http_client


def test_podcast_http_client_reuses_default_ssl_context(monkeypatch):
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    calls = 0

    def fake_create_ssl_context(*, verify, trust_env):
        nonlocal calls
        calls += 1
        assert verify is True
        assert trust_env is False
        return context

    podcast_http_client._default_podcast_ssl_context.cache_clear()
    monkeypatch.setattr(podcast_http_client.settings, "OUTBOUND_SSL_VERIFY", True)
    monkeypatch.setattr(
        podcast_http_client.httpx,
        "create_ssl_context",
        fake_create_ssl_context,
    )
    try:
        first = podcast_http_client.get_podcast_ssl_verify()
        second = podcast_http_client.get_podcast_ssl_verify()
    finally:
        podcast_http_client._default_podcast_ssl_context.cache_clear()

    assert first is context
    assert second is context
    assert calls == 1
