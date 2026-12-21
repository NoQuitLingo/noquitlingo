"""Frozen English → language-scoped key conversion, not a runtime processor.

The old lookup service stored a normalized selection. Never reconstruct display
text, infer a language from today's content, or import evolving service rules.
"""

from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

_TRACKING = {"fbclid", "gclid", "mc_cid", "mc_eid", "ref", "ref_src"}
_QUOTES = str.maketrans({"\u2018": "'", "\u2019": "'"})


def _compact(value) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _display(value: str | None) -> str:
    return unicodedata.normalize("NFKC", value or "").strip()


def _identity(value: str | None) -> str:
    # Context and source use lower(), NOT the lexical case-fold.
    return " ".join(_display(value).lower().split())


def _lexical(value: str) -> str:
    canonical = " ".join(_display(value).translate(_QUOTES).split()).casefold()
    if not canonical:
        raise ValueError("empty lexical identity")
    return canonical


def _youtube_id(parsed) -> str:
    host = (parsed.hostname or "").lower().removeprefix("www.").removeprefix("m.")
    parts = [part for part in parsed.path.split("/") if part]
    if host == "youtu.be":
        return parts[0].strip() if parts else ""
    if host != "youtube.com" and not host.endswith(".youtube.com"):
        return ""
    if parsed.path == "/watch":
        return (
            dict(parse_qsl(parsed.query, keep_blank_values=True)).get("v", "").strip()
        )
    if len(parts) > 1 and parts[0] in {"embed", "live", "shorts"}:
        return parts[1].strip()
    return ""


def _source_id(value: str | None) -> str:
    source = _display(value)
    if not re.match(r"^https?://", source, flags=re.IGNORECASE):
        return source
    try:
        parsed = urlsplit(source)
    except ValueError:
        return source
    if video_id := _youtube_id(parsed):
        return f"https://www.youtube.com/watch?v={video_id}"
    query = sorted(
        (key, item)
        for key, item in parse_qsl(parsed.query, keep_blank_values=True)
        if not key.lower().startswith("utm_") and key.lower() not in _TRACKING
    )
    path = parsed.path.rstrip("/") if len(parsed.path) > 1 else parsed.path
    return urlunsplit(
        (parsed.scheme.lower(), parsed.netloc.lower(), path, urlencode(query), "")
    )


def vocabulary_values(row) -> dict:
    language = row.get("learning_language")
    kind = row.get("item_type")
    canonical = row.get("canonical_text")
    if language in (None, "en"):
        text = _lexical(row["word"])
        derived_kind = "phrase" if " " in text else "word"
        if kind not in (None, derived_kind) or canonical not in (None, text):
            raise ValueError("conflicting vocabulary identity")
        language, kind, canonical = "en", derived_kind, text
    if kind not in ("word", "phrase") or not canonical:
        raise ValueError("invalid vocabulary identity")
    encoded = _compact(
        [
            "v2",
            language,
            kind,
            canonical,
            _identity(row["source_type"]) or "sentence_study",
            _source_id(row["source_id"]),
            _identity(row["context_sentence"]),
        ]
    )
    return {
        "learning_language": language,
        "item_type": kind,
        "canonical_text": canonical,
        "lookup_key": hashlib.sha256(encoded.encode("utf-8")).hexdigest(),
    }


def _basket_key(key: str) -> tuple[str, str, str, str]:
    # Both players persisted kind:text. A tombstone has no other source of
    # lexical evidence, so unknown encodings must stop the conversion.
    if key.startswith("["):
        version, language, kind, canonical = json.loads(key)
        if (
            version != "v2"
            or not isinstance(language, str)
            or not 2 <= len(language) <= 63
            or language.strip() != language
            or language.lower() == "und"
            or not isinstance(canonical, str)
            or not canonical.strip()
        ):
            raise ValueError("invalid basket identity")
    else:
        kind, _, text = key.partition(":")
        language, canonical = "en", _lexical(text)
    if kind not in ("word", "phrase"):
        raise ValueError("invalid basket kind")
    # A legacy ASCII-space classifier could label e.g. a non-breaking-space
    # phrase as a word. Never publish an identity rejected by both readers and
    # deletion requests, or silently merge it with another historical item.
    if language == "en" and (
        canonical != _lexical(canonical)
        or kind != ("phrase" if " " in canonical else "word")
    ):
        raise ValueError("conflicting basket classification")
    updated = _compact(["v2", language, kind, canonical])
    return updated, language, kind, canonical


def basket_values(row) -> dict:
    items, tombstones = row["lookup_items"], row["tombstones"]
    if isinstance(items, str):
        items = json.loads(items)
    if isinstance(tombstones, str):
        tombstones = json.loads(tombstones)
    if not isinstance(items, list) or not isinstance(tombstones, dict):
        raise ValueError("invalid basket snapshot")
    live = set()
    updated_items = []
    for item in items:
        key, language, kind, canonical = _basket_key(item["key"])
        if (
            kind != item["kind"]
            or item.get("learning_language", language) != language
            or item.get("canonical_text", canonical) != canonical
            or (language == "en" and _lexical(item["text"]) != canonical)
            or key in live
        ):
            raise ValueError("conflicting basket identity")
        live.add(key)
        updated_items.append(
            {
                **item,
                "key": key,
                "learning_language": language,
                "canonical_text": canonical,
            }
        )
    updated_tombstones = {}
    for stored, version in tombstones.items():
        collection, old_key = json.loads(stored)
        if collection == "lookup_items":
            key, *_ = _basket_key(old_key)
            stored = _compact([collection, key])
            if key in live or stored in updated_tombstones:
                raise ValueError("conflicting basket tombstone")
        updated_tombstones[stored] = version
    if items == updated_items and tombstones == updated_tombstones:
        return {}
    return {"lookup_items": updated_items, "tombstones": updated_tombstones}
