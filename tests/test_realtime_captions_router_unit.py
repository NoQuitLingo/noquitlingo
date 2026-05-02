from fastapi import HTTPException

from app.api.routers.content_interfaces import realtime_captions as router


def test_build_realtime_upstream_headers_uses_bearer_token(monkeypatch):
    monkeypatch.setattr(router.settings, "REALTIME_CAPTION_API_KEY", "secret")

    assert router.build_realtime_upstream_headers() == {
        "Authorization": "Bearer secret"
    }


def test_build_realtime_upstream_headers_omits_empty_key(monkeypatch):
    monkeypatch.setattr(router.settings, "REALTIME_CAPTION_API_KEY", "")

    assert router.build_realtime_upstream_headers() == {}


def test_resolve_realtime_upstream_url_uses_configured_default(monkeypatch):
    monkeypatch.setattr(
        router.settings,
        "REALTIME_CAPTION_DEFAULT_WS_URL",
        "ws://127.0.0.1:8001/v1/realtime",
    )

    assert (
        router.resolve_realtime_upstream_url(None)
        == "ws://127.0.0.1:8001/v1/realtime"
    )


def test_resolve_realtime_upstream_url_rejects_http_urls():
    try:
        router.resolve_realtime_upstream_url("https://example.com/realtime")
    except HTTPException as exc:
        assert exc.status_code == 400
    else:
        raise AssertionError("Expected HTTPException")
