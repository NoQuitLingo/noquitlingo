from __future__ import annotations

from importlib.util import find_spec

from app.config import Settings, settings


def _module_available(module_name: str) -> bool:
    try:
        return find_spec(module_name) is not None
    except (ImportError, ValueError):
        return False


def content_ocr_available(config: Settings = settings) -> bool:
    """Check configuration only, without importing or starting the OCR runtime."""
    provider = (config.CONTENT_OCR_PROVIDER or "local").strip().lower()
    if provider == "official_api":
        return bool(config.BAIDU_AISTUDIO_ACCESS_TOKEN.strip())
    if provider == "local":
        return _module_available("paddle") and _module_available("paddleocr")
    return provider == "fake"
