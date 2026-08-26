from __future__ import annotations

import html
import re
from typing import Iterable, Mapping

from app.services.content.podcast.url_policy import (
    UnsafePodcastUrlError,
    validate_podcast_url,
)


_TAG_RE = re.compile(r"<[^>]+>")
_WHITESPACE_RE = re.compile(r"\s+")


def clean_text(value: object, *, max_length: int) -> str | None:
    if not isinstance(value, str):
        return None
    text = html.unescape(_TAG_RE.sub(" ", value))
    text = _WHITESPACE_RE.sub(" ", text).strip()
    if not text:
        return None
    return text[:max_length]


def clean_title(value: object) -> str | None:
    return clean_text(value, max_length=300)


def clean_url(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    try:
        return validate_podcast_url(value).value
    except UnsafePodcastUrlError:
        return None


def coerce_non_negative_int(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    try:
        number = int(value)  # type: ignore[arg-type]
    except (TypeError, ValueError, OverflowError):
        return None
    return number if number >= 0 else None


def coerce_positive_int(value: object) -> int | None:
    number = coerce_non_negative_int(value)
    return number if number is not None and number > 0 else None


def coerce_explicit(value: object) -> bool | None:
    if isinstance(value, bool):
        return value
    if isinstance(value, int) and value in {0, 1}:
        return bool(value)
    if isinstance(value, str):
        normalized = value.strip().lower().replace("_", "")
        if normalized in {"true", "yes", "explicit", "1"}:
            return True
        if normalized in {
            "false",
            "no",
            "clean",
            "cleaned",
            "notexplicit",
            "0",
        }:
            return False
    return None


def normalize_language(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    normalized = value.strip().lower().replace("_", "-")
    if not normalized or len(normalized) > 35:
        return None
    if not re.fullmatch(r"[a-z]{2,8}(?:-[a-z0-9]{1,8})*", normalized):
        return None
    return normalized


def language_matches(language: str | None, allowed_languages: tuple[str, ...]) -> bool:
    if not allowed_languages:
        return True
    if language is None:
        return False
    return any(
        language == allowed or language.startswith(f"{allowed}-")
        for allowed in allowed_languages
    )


def provider_category_values(value: object) -> list[str]:
    if isinstance(value, Mapping):
        return [item for item in value.values() if isinstance(item, str)]
    if isinstance(value, str):
        return [value]
    if isinstance(value, Iterable):
        result: list[str] = []
        for item in value:
            if isinstance(item, str):
                result.append(item)
            elif isinstance(item, Mapping):
                name = item.get("name") or item.get("label")
                if isinstance(name, str):
                    result.append(name)
        return result
    return []
