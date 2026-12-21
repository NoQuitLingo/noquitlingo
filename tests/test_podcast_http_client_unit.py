import ssl
from unittest.mock import Mock

import httpx
import pytest

from app.core import outbound_tls
from app.services.content.podcast import clip_asr, podcast_http_client
from app.services.voice.shared.errors import ProviderUnavailableError


def test_podcast_http_client_reuses_default_ssl_context(monkeypatch):
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    calls = 0

    def fake_create_ssl_context(*, verify, trust_env):
        nonlocal calls
        calls += 1
        assert verify is True
        assert trust_env is False
        return context

    outbound_tls.verified_public_tls_context.cache_clear()
    monkeypatch.setattr(podcast_http_client.settings, "OUTBOUND_SSL_VERIFY", True)
    monkeypatch.setattr(
        outbound_tls.httpx,
        "create_ssl_context",
        fake_create_ssl_context,
    )
    try:
        first = podcast_http_client.get_podcast_ssl_verify()
        second = podcast_http_client.get_podcast_ssl_verify()
    finally:
        outbound_tls.verified_public_tls_context.cache_clear()

    assert first is context
    assert second is context
    assert calls == 1


@pytest.mark.asyncio
async def test_clip_client_reuses_env_trust_but_not_request_state(
    monkeypatch, tmp_path
):
    monkeypatch.delenv("SSL_CERT_FILE", raising=False)
    monkeypatch.setenv("SSL_CERT_DIR", str(tmp_path))
    context = outbound_tls.verified_env_tls_context()
    factory = Mock(wraps=httpx.AsyncClient)
    monkeypatch.setattr(httpx, "AsyncClient", factory)

    proxy = "http://proxy.example:8080"
    async with (
        clip_asr._client(None) as first,
        clip_asr._client(proxy) as second,
    ):
        first.cookies.set("session", "first")
        assert "session" not in second.cookies

    for call, expected_proxy in zip(factory.call_args_list, [None, proxy], strict=True):
        assert call.kwargs["verify"] is context
        assert call.kwargs["trust_env"] is True
        assert call.kwargs["proxy"] == expected_proxy
        assert call.kwargs["follow_redirects"] is False
        assert call.kwargs["timeout"] == httpx.Timeout(20, connect=5)


@pytest.mark.asyncio
async def test_clip_fails_closed_on_missing_ca_bundle(monkeypatch, tmp_path):
    monkeypatch.setenv("SSL_CERT_FILE", str(tmp_path / "missing.pem"))
    from app.services.asr import AsrRoute, FUN_ASR_FLASH

    route = AsrRoute(
        "clip",
        "MAIN",
        "aliyun",
        "https://fixture.invalid/",
        FUN_ASR_FLASH,
        "short_audio",
        "Alibaba Cloud",
        api_key="fixture",
    )
    with pytest.raises(ProviderUnavailableError):
        await clip_asr.recognize_clip(route, b"\x00\x00")
