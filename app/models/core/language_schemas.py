from __future__ import annotations

from typing import Literal, cast

from app.language_core import (
    DEFAULT_LEARNING_LANGUAGE as DEFAULT_LEARNING_LANGUAGE,
    LANGUAGE_NAMES,
    LearningLanguage as LearningLanguage,
)

SupportedLocale = Literal[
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
]
UiLocale = SupportedLocale
ExplanationLocale = SupportedLocale
FeedbackMode = Literal["target", "explanation", "bilingual"]

DEFAULT_EXPLANATION_LOCALE: ExplanationLocale = "en-US"
DEFAULT_FEEDBACK_MODE: FeedbackMode = "bilingual"

SUPPORTED_LOCALES: tuple[SupportedLocale, ...] = (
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
SUPPORTED_LOCALE_SET = frozenset(SUPPORTED_LOCALES)

_LANGUAGE_INSTRUCTIONS: dict[str, str] = {
    **LANGUAGE_NAMES,
    "en-US": "American English (en-US)",
    "zh-CN": "Simplified Chinese (zh-CN)",
    "zh-TW": "Traditional Chinese as used in Taiwan (zh-TW)",
    "ja-JP": "Japanese as used in Japan (ja-JP)",
    "ko-KR": "Korean as used in South Korea (ko-KR)",
    "es-419": "Latin American Spanish (es-419)",
    "pt-BR": "Brazilian Portuguese (pt-BR)",
    "fr-FR": "French as used in France (fr-FR)",
    "de-DE": "German as used in Germany (de-DE)",
    "ru-RU": "Russian as used in Russia (ru-RU)",
    "ar-SA": "Modern Standard Arabic using the ar-SA locale",
    "hi-IN": "Hindi as used in India (hi-IN)",
    "id-ID": "Indonesian as used in Indonesia (id-ID)",
    "vi-VN": "Vietnamese as used in Vietnam (vi-VN)",
    "th-TH": "Thai as used in Thailand (th-TH)",
}


def language_instruction(language: LearningLanguage | SupportedLocale) -> str:
    """Return a prompt-safe language name for an already validated code."""
    return _LANGUAGE_INSTRUCTIONS[language]


def resolve_learning_language(value: object) -> LearningLanguage:
    if value is None or value == "":
        return DEFAULT_LEARNING_LANGUAGE
    if not isinstance(value, str) or value not in LANGUAGE_NAMES:
        raise ValueError("Unsupported learning language")
    return cast(LearningLanguage, value)


def resolve_explanation_locale(value: object) -> ExplanationLocale:
    if value in SUPPORTED_LOCALE_SET:
        return cast(ExplanationLocale, value)
    return DEFAULT_EXPLANATION_LOCALE


def resolve_feedback_mode(value: object) -> FeedbackMode:
    if value in ("target", "explanation", "bilingual"):
        return cast(FeedbackMode, value)
    return DEFAULT_FEEDBACK_MODE


def coaching_language_instruction(
    *,
    learning_language: LearningLanguage = DEFAULT_LEARNING_LANGUAGE,
    explanation_locale: ExplanationLocale = DEFAULT_EXPLANATION_LOCALE,
    feedback_mode: FeedbackMode = DEFAULT_FEEDBACK_MODE,
) -> str:
    target_name = language_instruction(learning_language)
    explanation_name = language_instruction(explanation_locale)
    if feedback_mode == "target":
        return (
            f"Write all learner-facing coaching prose in {target_name}. "
            "Do not switch to a support language."
        )
    if feedback_mode == "explanation":
        return (
            f"Write coaching instructions and explanations in {explanation_name}. "
            f"Keep practice answers, corrected sentences, and quoted examples in {target_name}."
        )
    if explanation_locale.partition("-")[0] == learning_language:
        return (
            f"Write learner-facing coaching in {target_name}; the configured explanation "
            f"locale is also {target_name}, so do not duplicate content."
        )
    return (
        f"Use a concise bilingual format: keep practice answers, corrected sentences, "
        f"and quoted examples in {target_name}, then provide short supporting coaching "
        f"in {explanation_name}. Do not translate the learner's required answer for them."
    )
