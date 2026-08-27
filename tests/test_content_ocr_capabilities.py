from types import SimpleNamespace

from app.services.content.ocr import capabilities


def _config(provider: str, token: str = ""):
    return SimpleNamespace(
        CONTENT_OCR_PROVIDER=provider,
        BAIDU_AISTUDIO_ACCESS_TOKEN=token,
    )


def test_disabled_ocr_capability_is_not_advertised_as_available():
    result = capabilities.describe_content_ocr_capability(_config("disabled"))

    assert result == {
        "provider": "disabled",
        "available": False,
        "triggers": [],
        "reason": "OCR is disabled on this server.",
    }


def test_official_api_capability_requires_configuration_without_exposing_token():
    unavailable = capabilities.describe_content_ocr_capability(_config("official_api"))
    available = capabilities.describe_content_ocr_capability(
        _config("official_api", "secret-token")
    )

    assert unavailable["available"] is False
    assert unavailable["execution"] == "remote"
    assert available == {
        "provider": "official_api",
        "available": True,
        "triggers": ["manual_current_target"],
        "execution": "remote",
    }
    assert "secret-token" not in repr(available)


def test_local_ocr_capability_reflects_installed_runtime(monkeypatch):
    monkeypatch.setattr(
        capabilities,
        "find_spec",
        lambda module_name: object() if module_name == "paddle" else None,
    )

    unavailable = capabilities.describe_content_ocr_capability(_config("local"))

    assert unavailable["available"] is False
    assert unavailable["execution"] == "local"

    monkeypatch.setattr(capabilities, "find_spec", lambda _module_name: object())
    available = capabilities.describe_content_ocr_capability(_config("local"))

    assert available == {
        "provider": "local",
        "available": True,
        "triggers": ["manual_current_target"],
        "execution": "local",
    }
