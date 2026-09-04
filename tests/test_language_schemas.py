from __future__ import annotations

import pytest

from app.models.core.language_schemas import (
    DEFAULT_EXPLANATION_LOCALE,
    SUPPORTED_LOCALES,
    coaching_language_instruction,
    language_instruction,
    resolve_explanation_locale,
)
from app.models.core.message_schemas import AUILocaleSnapshot
from app.models.core.preferences_schemas import (
    normalize_explanation_locale,
    normalize_ui_locale_preference,
)


EXPECTED_LOCALES = (
    "en-US",
    "zh-CN",
    "zh-TW",
    "ja-JP",
    "ko-KR",
    "es-419",
    "pt-BR",
    "fr-FR",
    "de-DE",
    "ru-RU",
    "ar-SA",
    "hi-IN",
    "id-ID",
    "vi-VN",
    "th-TH",
)


def test_supported_locale_contract_is_complete() -> None:
    assert SUPPORTED_LOCALES == EXPECTED_LOCALES


@pytest.mark.parametrize("locale", EXPECTED_LOCALES)
def test_supported_locale_is_valid_across_backend_contracts(locale: str) -> None:
    assert resolve_explanation_locale(locale) == locale
    assert normalize_explanation_locale(locale) == locale
    assert normalize_ui_locale_preference(locale) == locale

    snapshot = AUILocaleSnapshot(ui_locale=locale, explanation_locale=locale)
    assert snapshot.ui_locale == locale
    assert snapshot.explanation_locale == locale


@pytest.mark.parametrize("locale", EXPECTED_LOCALES)
def test_explanation_prompt_names_are_explicit(locale: str) -> None:
    instruction = coaching_language_instruction(
        explanation_locale=locale,
        feedback_mode="explanation",
    )

    assert language_instruction(locale) in instruction
    assert "Keep practice answers" in instruction


def test_unknown_explanation_locale_uses_safe_default() -> None:
    assert resolve_explanation_locale("en-GB") == DEFAULT_EXPLANATION_LOCALE

    with pytest.raises(ValueError, match="explanationLocale"):
        normalize_explanation_locale("en-GB")
    with pytest.raises(ValueError, match="uiLocalePreference"):
        normalize_ui_locale_preference("en-GB")
