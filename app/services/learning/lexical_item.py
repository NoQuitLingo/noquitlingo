"""Language-aware lexical identities and language-scoped projection keys."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable, Literal

from app.language_core import (
    DEFAULT_LEARNING_LANGUAGE,
    canonicalize_text,
    classify_item,
)

LexicalItemType = Literal["word", "phrase"]
LexicalItemKey = tuple[LexicalItemType, str]


class LexicalItemValidationError(ValueError):
    """Raised when a value cannot identify a lexical item."""


@dataclass(frozen=True, slots=True)
class LexicalItemIdentity:
    learning_language: str
    item_type: LexicalItemType
    canonical_text: str

    @property
    def key(self) -> LexicalItemKey:
        """Pair for projections already restricted to this identity's language."""
        return self.item_type, self.canonical_text


def canonicalize_lexical_text(
    value: str, learning_language: str = DEFAULT_LEARNING_LANGUAGE
) -> str:
    return canonicalize_text(value, learning_language)


def canonicalize_lexical_item(
    value: str,
    learning_language: str = DEFAULT_LEARNING_LANGUAGE,
    *,
    item_type: LexicalItemType | None = None,
) -> LexicalItemIdentity:
    if not isinstance(value, str):
        raise LexicalItemValidationError("Lexical item text must be a string")
    canonical_text = canonicalize_text(value, learning_language)
    if not canonical_text:
        raise LexicalItemValidationError("Lexical item text must not be empty")
    try:
        derived_type = classify_item(value, learning_language)
    except ValueError as exc:
        raise LexicalItemValidationError(str(exc)) from exc
    if item_type is not None and item_type != derived_type:
        raise LexicalItemValidationError("Lexical item type does not match text")
    return LexicalItemIdentity(learning_language, derived_type, canonical_text)


def try_canonicalize_lexical_item(
    value: object, learning_language: str = DEFAULT_LEARNING_LANGUAGE
) -> LexicalItemIdentity | None:
    if not isinstance(value, str):
        return None
    try:
        return canonicalize_lexical_item(value, learning_language)
    except LexicalItemValidationError:
        return None


def canonicalize_unique_lexical_items(
    values: Iterable[object] | None, learning_language: str = DEFAULT_LEARNING_LANGUAGE
) -> list[LexicalItemIdentity]:
    identities: dict[LexicalItemIdentity, None] = {}
    for value in values or ():
        identity = try_canonicalize_lexical_item(value, learning_language)
        if identity is not None:
            identities[identity] = None
    return list(identities)
