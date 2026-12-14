"""Offline language rules. No account, ORM, transport or platform dependencies."""

from __future__ import annotations

import math
import re
import unicodedata
from collections import Counter
from dataclasses import dataclass
from typing import Literal, Mapping, Iterable

from ._generated import LearningLanguage as LearningLanguage, RULES

DEFAULT_LEARNING_LANGUAGE: LearningLanguage = RULES["default"]
LANGUAGE_NAMES: dict[str, str] = RULES["names"]
RULE_VERSION: int = RULES["version"]
_ENABLED = frozenset(RULES["enabled"])
_TAG = re.compile(RULES["tagPattern"])
_TOKEN = re.compile(RULES["token"])
_LATIN = re.compile(RULES["latinToken"])
_SPACE = re.compile(RULES["whitespace"])
_END = re.compile(RULES["sentenceEnd"])
_QUOTES = str.maketrans({quote: "'" for quote in RULES["apostrophes"]})
_FOLD = str.maketrans(RULES["fold"])
_DETECTOR = RULES["detector"]
_PROFILES = {
    key: frozenset(words.split()) for key, words in _DETECTOR["profiles"].items()
}


def canonicalize_text(
    text: str, learning_language: str = DEFAULT_LEARNING_LANGUAGE
) -> str:
    for operation in RULES["normalization"]:
        if operation == "NFKC":
            text = unicodedata.normalize(operation, text)
        elif operation == "apostrophe":
            text = text.translate(_QUOTES)
        elif operation == "whitespace":
            text = _SPACE.sub(" ", text).strip(" ")
        elif operation == "casefold":
            text = text.translate(_FOLD)
        else:
            raise ValueError(operation)
    return text


def normalize_tag(value: str | None) -> str:
    tag = (value or "").strip().replace("_", "-")
    if not _TAG.fullmatch(tag):
        return "und"
    base, *parts = tag.lower().split("-")
    if base == "und":
        return "und"
    result = [RULES["aliases"].get(base, base)]
    extension = False
    for part in parts:
        extension |= len(part) == 1
        if not extension and len(part) == 2:
            part = part.upper()
        elif not extension and len(part) == 4 and part.isalpha():
            part = part.title()
        result.append(part)
    return "-".join(result)


def _leader(scores: Mapping[str, float]) -> str:
    best = max(scores.values(), default=0)
    leaders = [code for code, score in scores.items() if score == best and score > 0]
    return leaders[0] if len(leaders) == 1 else "und"


def detect_sample(text: str) -> str:
    sample = text[: _DETECTOR["budget"]]
    threshold = max(
        _DETECTOR["minimumScript"],
        len(sample.strip()) * _DETECTOR["minimumScriptShare"],
    )
    for code, pattern in _DETECTOR["scripts"].items():
        if len(re.findall(pattern, sample)) >= threshold:
            return code
    words = set(_TOKEN.findall(canonicalize_text(sample)))
    return _leader(
        {
            code: len(words & profile)
            for code, profile in _PROFILES.items()
            if len(words & profile) >= _DETECTOR["minimumWords"]
        }
    )


def sample_weights(text: str) -> dict[str, int]:
    """Bound work and spread samples over the material, not just its cover."""
    weights = Counter()
    width = _DETECTOR["budget"] // 8
    count = min(8, math.ceil(len(text) / width))
    for i in range(count):
        pos = i * (len(text) - width) // max(1, count - 1)
        sample = text[pos : pos + width]
        tag = detect_sample(sample)
        if tag != "und":
            weights[tag] += len(sample.strip())
    return dict(weights)


@dataclass(frozen=True, slots=True)
class LanguageDecision:
    content_language: str
    source: str
    raw_language_tag: str | None
    rule_version: int = RULE_VERSION


def resolve_content_language(
    raw_tag: str | None = None,
    *,
    reliable: bool = True,
    weights: Mapping[str, float] | None = None,
    parent: str | None = None,
    text: str = "",
) -> LanguageDecision:
    for source in RULES["priority"]:
        if source == "metadata":
            tag = normalize_tag(raw_tag) if reliable else "und"
        elif source == "sample":
            scores = Counter()
            for code, share in (
                weights if weights is not None else sample_weights(text)
            ).items():
                normalized = normalize_tag(code)
                if normalized != "und" and math.isfinite(share) and share > 0:
                    scores[normalized] += share
            tag = _leader(scores)
        elif source == "parent":
            tag = normalize_tag(parent)
        else:
            raise ValueError(source)
        if tag != "und":
            return LanguageDecision(tag, source, raw_tag)
    return LanguageDecision("und", "unknown", raw_tag)


@dataclass(frozen=True, slots=True)
class LanguageContext:
    content_language: str
    learning_language: LearningLanguage | None
    reason: str | None = None


def resolve_language_context(
    content_language: str | None, default_language: str = DEFAULT_LEARNING_LANGUAGE
) -> LanguageContext:
    tag = normalize_tag(content_language)
    code = default_language if tag == "und" else RULES["groups"].get(tag)
    if code not in _ENABLED:
        return LanguageContext(tag, None, "unsupported_language")
    return LanguageContext(tag, code)


def require_learning_language(
    content_language: str | None, default_language: str = DEFAULT_LEARNING_LANGUAGE
) -> LearningLanguage:
    context = resolve_language_context(content_language, default_language)
    if context.learning_language is None:
        raise ValueError("unsupported_language")
    return context.learning_language


@dataclass(frozen=True, slots=True)
class SourceRange:
    text: str
    start: int
    end: int
    origin: str
    revision: str
    unit: Literal["unicode_code_point"] = "unicode_code_point"
    processor_version: int = RULE_VERSION


def tokenize(
    text: str,
    learning_language: str = DEFAULT_LEARNING_LANGUAGE,
    *,
    origin: str = "sentence",
    revision: str = "",
) -> Iterable[SourceRange]:
    processor = RULES["processors"].get(learning_language)
    if not processor:
        raise ValueError("unsupported_language")
    pattern = _LATIN if processor == "latin" else _TOKEN
    for match in pattern.finditer(text):
        if processor != "japanese-test":
            yield SourceRange(match[0], *match.span(), origin, revision)
            continue
        pos = match.start()
        while pos < match.end():
            word = next(
                (part for part in RULES["testSegments"] if text.startswith(part, pos)),
                text[pos],
            )
            yield SourceRange(word, pos, pos + len(word), origin, revision)
            pos += len(word)


def count_words(text: str, learning_language: str = DEFAULT_LEARNING_LANGUAGE) -> int:
    if RULES["processors"].get(learning_language) == "latin":
        return sum(
            1 for match in _LATIN.finditer(text) if any(c.isalpha() for c in match[0])
        )
    return sum(1 for _ in tokenize(text, learning_language))


def classify_item(
    text: str, learning_language: str = DEFAULT_LEARNING_LANGUAGE
) -> Literal["word", "phrase"]:
    key = canonicalize_text(text, learning_language)
    if not key:
        raise ValueError("Empty lexical item")
    if learning_language not in _ENABLED:
        raise ValueError("unsupported_language")
    if RULES["processors"].get(learning_language) == "japanese-test":
        return "phrase" if len(list(tokenize(key, learning_language))) > 1 else "word"
    return "phrase" if " " in key else "word"


def segment_sentences(
    text: str, *, origin: str = "block", revision: str = ""
) -> Iterable[SourceRange]:
    start = 0
    for match in _END.finditer(text):
        if text[start : match.end()].lower().split()[-1] in RULES["abbreviations"]:
            continue
        left = (
            start
            + len(text[start : match.end()])
            - len(text[start : match.end()].lstrip())
        )
        yield SourceRange(text[left : match.end()], left, match.end(), origin, revision)
        start = match.end()
    if tail := text[start:].strip():
        left = text.index(tail, start)
        yield SourceRange(tail, left, left + len(tail), origin, revision)


def resolve_capability(
    feature: str,
    learning_language: str,
    resources: Iterable[str],
    *,
    online: bool = True,
    network_required: bool = False,
) -> str | None:
    required = RULES["features"].get(feature)
    if learning_language not in _ENABLED or required is None:
        return "unsupported_language"
    if not set(required).issubset(resources):
        return "missing_resource"
    return "temporarily_unavailable" if network_required and not online else None
