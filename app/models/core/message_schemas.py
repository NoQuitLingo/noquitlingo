from __future__ import annotations

from pydantic import BaseModel, Field, field_validator

from app.models.core.language_schemas import (
    DEFAULT_EXPLANATION_LOCALE,
    DEFAULT_LEARNING_LANGUAGE,
    ExplanationLocale,
    LearningLanguage,
    UiLocale,
)


class MessageDescriptor(BaseModel):
    """Locale-neutral reference to deterministic product copy."""

    id: str = Field(min_length=3, max_length=160)
    values: dict[str, str | int | float | bool | None | MessageDescriptor] = Field(
        default_factory=dict
    )

    @field_validator("id")
    @classmethod
    def validate_message_id(cls, value: str) -> str:
        normalized = value.strip()
        namespace, separator, key = normalized.partition(":")
        if (
            not separator
            or not namespace.replace("-", "").isalnum()
            or not key
            or any(part == "" for part in key.split("."))
        ):
            raise ValueError("message id must use namespace:key.path format")
        return normalized


class AUILocaleSnapshot(BaseModel):
    """Language contract frozen when an AUI stream starts."""

    ui_locale: UiLocale = DEFAULT_EXPLANATION_LOCALE
    learning_language: LearningLanguage = DEFAULT_LEARNING_LANGUAGE
    explanation_locale: ExplanationLocale = DEFAULT_EXPLANATION_LOCALE
