import pytest

from app.config import Settings
from app.services.content.ocr.content_ocr_service import ContentOcrUnavailable
from app.services.content.ocr.provider_factory import create_content_ocr_provider
from app.services.content.ocr.providers import (
    DisabledContentOcrProvider,
    FakeContentOcrProvider,
)


def _settings(provider: str = "local", token: str = "") -> Settings:
    return Settings(CONTENT_OCR_PROVIDER=provider, BAIDU_AISTUDIO_ACCESS_TOKEN=token)


def test_default_content_ocr_provider_is_local_without_importing_paddle():
    provider = create_content_ocr_provider(_settings())
    assert provider.__class__.__name__ == "PaddleOcrVlLocalProvider"


def test_content_ocr_provider_supports_disabled_mode():
    provider = create_content_ocr_provider(_settings("disabled"))
    assert isinstance(provider, DisabledContentOcrProvider)


def test_content_ocr_provider_supports_fake_mode():
    provider = create_content_ocr_provider(_settings("fake"))
    assert isinstance(provider, FakeContentOcrProvider)


def test_official_api_requires_token():
    with pytest.raises(ContentOcrUnavailable, match="BAIDU_AISTUDIO_ACCESS_TOKEN"):
        create_content_ocr_provider(_settings("official_api"))


def test_official_api_provider_is_created_with_token():
    provider = create_content_ocr_provider(_settings("official_api", token="token"))
    assert provider.__class__.__name__ == "PaddleOcrVlOfficialApiProvider"


def test_unknown_provider_is_unavailable():
    with pytest.raises(ContentOcrUnavailable, match="Unknown CONTENT_OCR_PROVIDER"):
        create_content_ocr_provider(_settings("bogus"))
