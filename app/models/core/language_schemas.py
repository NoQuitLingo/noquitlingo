from __future__ import annotations

from typing import Literal, cast

LearningLanguage = Literal["en"]
ExplanationLocale = Literal["en-US", "zh-CN"]
FeedbackMode = Literal["target", "explanation", "bilingual"]

DEFAULT_LEARNING_LANGUAGE: LearningLanguage = "en"
DEFAULT_EXPLANATION_LOCALE: ExplanationLocale = "en-US"
DEFAULT_FEEDBACK_MODE: FeedbackMode = "bilingual"

_LANGUAGE_INSTRUCTIONS: dict[str, str] = {
    "en": "English",
    "en-US": "American English (en-US)",
    "zh-CN": "Simplified Chinese (zh-CN)",
}


def language_instruction(language: LearningLanguage | ExplanationLocale) -> str:
    """Return a prompt-safe language name for an already validated code."""
    return _LANGUAGE_INSTRUCTIONS[language]


def resolve_learning_language(value: object) -> LearningLanguage:
    if value == "en":
        return "en"
    return DEFAULT_LEARNING_LANGUAGE


def resolve_explanation_locale(value: object) -> ExplanationLocale:
    if value in ("en-US", "zh-CN"):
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
    if explanation_locale == "en-US":
        return (
            f"Write learner-facing coaching in {target_name}; the configured explanation "
            "locale is also English, so do not duplicate content."
        )
    return (
        f"Use a concise bilingual format: keep practice answers, corrected sentences, "
        f"and quoted examples in {target_name}, then provide short supporting coaching "
        f"in {explanation_name}. Do not translate the learner's required answer for them."
    )
