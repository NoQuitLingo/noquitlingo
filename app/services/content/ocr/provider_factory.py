from __future__ import annotations

from app.config import Settings, settings
from app.services.content.ocr.content_ocr_service import ContentOcrUnavailable
from app.services.content.ocr.paddle_vl_local import PaddleOcrVlLocalProvider
from app.services.content.ocr.paddle_vl_official_api import (
    PaddleOcrVlOfficialApiProvider,
)
from app.services.content.ocr.providers import (
    DisabledContentOcrProvider,
    FakeContentOcrProvider,
)


def create_content_ocr_provider(config: Settings = settings):
    provider = (config.CONTENT_OCR_PROVIDER or "local").strip().lower()
    if provider == "disabled":
        return DisabledContentOcrProvider()
    if provider == "fake":
        return FakeContentOcrProvider()
    if provider == "local":
        return PaddleOcrVlLocalProvider()
    if provider == "official_api":
        token = config.BAIDU_AISTUDIO_ACCESS_TOKEN.strip()
        if not token:
            raise ContentOcrUnavailable(
                "BAIDU_AISTUDIO_ACCESS_TOKEN is required when CONTENT_OCR_PROVIDER=official_api"
            )
        return PaddleOcrVlOfficialApiProvider(api_token=token)
    raise ContentOcrUnavailable(
        f"Unknown CONTENT_OCR_PROVIDER={config.CONTENT_OCR_PROVIDER!r}. Use local, official_api, disabled, or fake."
    )
