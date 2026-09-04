from __future__ import annotations

from importlib.util import find_spec
from typing import Any

from app.config import Settings, settings


def _module_available(module_name: str) -> bool:
    try:
        return find_spec(module_name) is not None
    except (ImportError, ValueError):
        return False


def describe_content_ocr_capability(
    config: Settings = settings,
) -> dict[str, Any]:
    provider = (config.CONTENT_OCR_PROVIDER or "local").strip().lower()
    base: dict[str, Any] = {
        "provider": provider,
        "triggers": ["manual_current_target"],
    }

    if provider == "disabled":
        return {
            **base,
            "available": False,
            "triggers": [],
            "reason": "OCR is disabled on this server.",
        }
    if provider == "official_api":
        if not config.BAIDU_AISTUDIO_ACCESS_TOKEN.strip():
            return {
                **base,
                "available": False,
                "triggers": [],
                "execution": "remote",
                "reason": "OCR Official API is not configured on this server.",
            }
        return {**base, "available": True, "execution": "remote"}
    if provider == "local":
        if not (_module_available("paddle") and _module_available("paddleocr")):
            return {
                **base,
                "available": False,
                "triggers": [],
                "execution": "local",
                "reason": "Local OCR runtime is not installed on this server.",
            }
        return {**base, "available": True, "execution": "local"}
    if provider == "fake":
        return {**base, "available": True, "execution": "test"}
    return {
        **base,
        "available": False,
        "triggers": [],
        "reason": "The configured OCR provider is not supported.",
    }
