import re
from dataclasses import dataclass
from typing import Optional


EPUB_UNIT_MODEL_VERSION = 3
_EPUB_UNIT_MARKER_RE = re.compile(r"^(?P<item_id>.+)@u(?P<version>[1-9]\d*)$")


@dataclass(frozen=True)
class ParsedSourceId:
    source_type: str
    item_id: str
    unit_index: int
    unit_model_version: int | None = None


def _normalize_item_id(
    source_type: str, item_id: str
) -> tuple[str, int | None]:
    if source_type != "epub":
        return item_id, None
    match = _EPUB_UNIT_MARKER_RE.fullmatch(item_id)
    if match is None:
        return item_id, 1
    return match.group("item_id"), int(match.group("version"))


def build_epub_source_id(
    item_id: str,
    unit_index: int,
    *,
    unit_model_version: int = EPUB_UNIT_MODEL_VERSION,
) -> str:
    normalized_item_id = str(item_id or "").strip()
    if not normalized_item_id:
        raise ValueError("EPUB item_id must not be empty")
    version = int(unit_model_version)
    if version < 1:
        raise ValueError("EPUB unit_model_version must be positive")
    marker = "" if version == 1 else f"@u{version}"
    return f"epub:{normalized_item_id}{marker}:{int(unit_index)}"


def parse_source_id(source_id: str) -> Optional[ParsedSourceId]:
    parts = (source_id or "").split(":")
    if len(parts) < 3:
        return None

    source_type, item_id, unit_index_raw = parts[0], parts[1], parts[2]
    if not source_type or not item_id:
        return None
    item_id, unit_model_version = _normalize_item_id(source_type, item_id)

    try:
        return ParsedSourceId(
            source_type=source_type,
            item_id=item_id,
            unit_index=int(unit_index_raw),
            unit_model_version=unit_model_version,
        )
    except (TypeError, ValueError):
        return None


def parse_strict_source_id(source_id: str) -> Optional[ParsedSourceId]:
    parts = (source_id or "").split(":")
    if len(parts) != 3:
        return None

    source_type, item_id, unit_index_raw = parts
    if not source_type or not item_id:
        return None
    item_id, unit_model_version = _normalize_item_id(source_type, item_id)

    try:
        return ParsedSourceId(
            source_type=source_type,
            item_id=item_id,
            unit_index=int(unit_index_raw),
            unit_model_version=unit_model_version,
        )
    except (TypeError, ValueError):
        return None

def get_source_type(
    source_id: Optional[str],
    default: Optional[str] = None,
) -> Optional[str]:
    candidate = (source_id or "").strip()
    if not candidate or ":" not in candidate:
        return default

    source_type = candidate.split(":", 1)[0].strip()
    return source_type or default


def parse_epub_source_id(source_id: str) -> Optional[tuple[str, int]]:
    parsed = parse_source_id(source_id)
    if not parsed or parsed.source_type != "epub":
        return None
    return parsed.item_id, parsed.unit_index


def parse_podcast_episode_source_id(source_id: Optional[str]) -> Optional[int]:
    candidate = (source_id or "").strip()
    if not candidate:
        return None

    parsed = parse_source_id(candidate)
    if parsed:
        if parsed.source_type != "podcast":
            return None
        candidate = parsed.item_id
    elif candidate.startswith("podcast:"):
        candidate = candidate.split(":", 1)[1]

    if candidate.isdigit():
        return int(candidate)
    return None
