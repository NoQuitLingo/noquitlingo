"""Provider-owned evidence. Decisions never contain an account preference."""

from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from typing import Any

from . import (
    RULES,
    RULE_VERSION,
    detect_sample,
    normalize_tag,
    resolve_content_language,
    resolve_language_context,
)

LANGUAGE_FIELDS = (
    "content_language",
    "raw_language_tag",
    "language_source",
    "language_revision",
    "language_rule_version",
    "processor_version",
)


def language_fields(evidence: Mapping[str, Any]) -> dict[str, Any]:
    return {key: evidence[key] for key in LANGUAGE_FIELDS if key in evidence}


def material_language(
    revision: str | None,
    *,
    tags: Iterable[str | None] = (),
    text: str = "",
    weights: Mapping[str, int] | None = None,
    parent: str | None = None,
) -> dict[str, Any]:
    raw = list(
        dict.fromkeys(tag for tag in tags if isinstance(tag, str) and tag.strip())
    )
    distinct = {normalize_tag(tag) for tag in raw}
    decision = resolve_content_language(
        raw[0] if raw else None,
        reliable=len(distinct) == 1,
        text=text,
        weights=weights,
        parent=parent,
    )
    return {
        "content_language": decision.content_language,
        "raw_language_tag": decision.raw_language_tag if len(raw) <= 1 else None,
        "language_source": decision.source,
        "language_revision": revision,
        "language_rule_version": decision.rule_version,
        "processor_version": RULE_VERSION,
    }


def book_language(
    revision: str, tags: Sequence[str], articles: Sequence[Mapping[str, Any]]
) -> dict[str, Any]:
    """One decision per book. Never materialize a whole scratch-backed chapter."""
    result = material_language(revision, tags=tags)
    if result["language_source"] == "metadata":
        return result
    chapters = [a for a in articles if not a.get("is_toc")]
    count = min(len(chapters), 8)
    if not count:
        return result
    weights: Counter[str] = Counter()
    width = RULES["detector"]["budget"] // count
    for i in range(count):
        chapter = chapters[i * (len(chapters) - 1) // max(1, count - 1)]
        value = chapter.get("full_text")
        # Identical intervals for memory and disk-backed text. Keeping a
        # rolling tail avoids both an extra pass and a full chapter allocation.
        if isinstance(value, str):
            pieces = (value,)
        elif hasattr(value, "parts"):
            pieces = value.parts()
        else:
            continue
        head = tail = ""
        size = width // 2
        length = 0
        for piece in pieces:
            head += piece[: size - len(head)]
            tail = (tail + piece[-size:])[-size:]
            length += len(piece)
        for sample_text in (
            head,
            tail[max(0, min(size, length) + size - length) :] if length > size else "",
        ):
            tag = detect_sample(sample_text)
            if tag != "und":
                weights[tag] += len(sample_text.strip())
    return material_language(revision, tags=tags, weights=weights)


def restrict_learning(metadata: dict[str, Any]) -> dict[str, Any]:
    """Keep reading and playback intact, including for unsupported material."""
    if resolve_language_context(metadata.get("content_language")).learning_language:
        return metadata
    capabilities = dict(metadata.get("capabilities") or {})
    for feature in (
        "supports_sentence_study",
        "supports_highlight",
        "supports_tts_fallback",
    ):
        if feature in capabilities:
            capabilities[feature] = False
    return {**metadata, "capabilities": capabilities}
