from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from typing import Iterable, Literal

LexicalItemType = Literal["word", "phrase"]
LexicalItemKey = tuple[LexicalItemType, str]

_UNICODE_WHITESPACE = re.compile(r"\s+", flags=re.UNICODE)
_QUOTE_TRANSLATION = str.maketrans({"\u2018": "'", "\u2019": "'"})


class LexicalItemValidationError(ValueError):
    """Raised when a value cannot identify a lexical item."""


@dataclass(frozen=True, slots=True)
class LexicalItemIdentity:
    item_type: LexicalItemType
    canonical_text: str

    @property
    def key(self) -> LexicalItemKey:
        return (self.item_type, self.canonical_text)


def canonicalize_lexical_text(value: str) -> str:
    """Return the canonical server-side identity text for a lexical item."""
    normalized = unicodedata.normalize("NFKC", value)
    normalized = normalized.translate(_QUOTE_TRANSLATION)
    normalized = _UNICODE_WHITESPACE.sub(" ", normalized).strip()
    return normalized.casefold()


def canonicalize_lexical_item(value: str) -> LexicalItemIdentity:
    if not isinstance(value, str):
        raise LexicalItemValidationError("Lexical item text must be a string")
    canonical_text = canonicalize_lexical_text(value)
    if not canonical_text:
        raise LexicalItemValidationError("Lexical item text must not be empty")
    item_type: LexicalItemType = "phrase" if " " in canonical_text else "word"
    return LexicalItemIdentity(
        item_type=item_type,
        canonical_text=canonical_text,
    )


def try_canonicalize_lexical_item(value: object) -> LexicalItemIdentity | None:
    if not isinstance(value, str):
        return None
    try:
        return canonicalize_lexical_item(value)
    except LexicalItemValidationError:
        return None


def canonicalize_unique_lexical_items(
    values: Iterable[object] | None,
) -> list[LexicalItemIdentity]:
    identities: list[LexicalItemIdentity] = []
    seen: set[LexicalItemKey] = set()
    for value in values or ():
        identity = try_canonicalize_lexical_item(value)
        if identity is None or identity.key in seen:
            continue
        seen.add(identity.key)
        identities.append(identity)
    return identities
