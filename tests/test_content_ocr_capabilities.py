from types import SimpleNamespace

from app.services.content.ocr import capabilities


def _config(provider: str, token: str = ""):
    return SimpleNamespace(
        CONTENT_OCR_PROVIDER=provider,
        BAIDU_AISTUDIO_ACCESS_TOKEN=token,
    )


def test_ocr_availability_requires_a_known_configured_provider():
    available = capabilities.content_ocr_available
    assert not available(_config("disabled"))
    assert not available(_config("unknown"))
    assert not available(_config("official_api", "  "))
    assert available(_config("official_api", "synthetic"))
    assert available(_config("fake"))


def test_local_ocr_requires_both_runtime_modules(monkeypatch):
    installed = {"paddle"}
    monkeypatch.setattr(
        capabilities,
        "find_spec",
        lambda name: object() if name in installed else None,
    )
    assert not capabilities.content_ocr_available(_config("local"))

    installed.add("paddleocr")
    assert capabilities.content_ocr_available(_config("local"))
