from dataclasses import dataclass
import re
from typing import Literal
import uuid


AudiobookContentOrigin = Literal["local", "remote"]
# A slash cannot occur in provider book IDs because each ID is one directory name.
LOCAL_AUDIOBOOK_PROGRESS_PREFIX = "@device-local/"
_RSS_BOOK_ID_RE = re.compile(r"^rss-[0-9a-f]{32}$")
_TRACK_ID_RE = re.compile(r"^atrk_[0-9a-f]{32}$")
_LOCAL_TRACK_NAMESPACE = uuid.UUID("f51b4936-2eef-4f7d-a272-c6e79f6dd588")


@dataclass(frozen=True)
class AudiobookProgressIdentity:
    book_id: str
    origin: AudiobookContentOrigin


@dataclass(frozen=True)
class AudiobookTrackSourceIdentity:
    book_id: str
    unit_index: int


def new_rss_audiobook_book_id() -> str:
    return f"rss-{uuid.uuid4().hex}"


def is_rss_audiobook_book_id(value: str) -> bool:
    return bool(_RSS_BOOK_ID_RE.fullmatch(str(value or "")))


def new_audiobook_track_id() -> str:
    return f"atrk_{uuid.uuid4().hex}"


def build_local_audiobook_track_id(book_id: str, unit_index: int) -> str:
    """Project legacy local ordinals into an opaque, deterministic track ID."""
    normalized_book_id = str(book_id or "").strip()
    index = int(unit_index)
    if not normalized_book_id or index < 0:
        raise ValueError("Audiobook track identity is invalid")
    value = uuid.uuid5(_LOCAL_TRACK_NAMESPACE, f"{normalized_book_id}\n{index}")
    return f"atrk_{value.hex}"


def is_audiobook_track_id(value: str) -> bool:
    return bool(_TRACK_ID_RE.fullmatch(str(value or "")))


def build_audiobook_source_id(book_id: str, unit_index: int) -> str:
    normalized_book_id = str(book_id or "").strip()
    index = int(unit_index)
    if not normalized_book_id or index < 0:
        raise ValueError("Audiobook source identity is invalid")
    return f"audiobook:{normalized_book_id}:{index}"


def parse_audiobook_source_id(source_id: str) -> AudiobookTrackSourceIdentity | None:
    candidate = str(source_id or "").strip()
    if not candidate.startswith("audiobook:"):
        return None
    identity = candidate.removeprefix("audiobook:")
    try:
        book_id, raw_index = identity.rsplit(":", 1)
        unit_index = int(raw_index)
    except (TypeError, ValueError):
        return None
    if not book_id or unit_index < 0:
        return None
    return AudiobookTrackSourceIdentity(book_id=book_id, unit_index=unit_index)


def build_audiobook_progress_content_id(
    book_id: str,
    origin: AudiobookContentOrigin,
) -> str:
    """Build the account-scoped cursor identity for an audiobook location."""
    if origin == "local":
        return f"{LOCAL_AUDIOBOOK_PROGRESS_PREFIX}{book_id}"
    return book_id


def build_audiobook_progress_locator(
    book_id: str,
    origin: AudiobookContentOrigin,
    *,
    track_id: str | None = None,
    media_revision: str | None = None,
) -> dict[str, object]:
    locator: dict[str, object] = {
        "kind": "audio_time",
        "book_id": book_id,
        "content_origin": origin,
    }
    if track_id:
        locator["track_id"] = track_id
    if media_revision:
        locator["media_revision"] = media_revision
    return locator


def resolve_audiobook_progress_identity(cursor) -> AudiobookProgressIdentity:
    """Resolve newer locator metadata while retaining legacy remote cursors."""
    locator = cursor.locator if isinstance(cursor.locator, dict) else {}
    locator_book_id = locator.get("book_id")
    locator_origin = locator.get("content_origin")
    if (
        isinstance(locator_book_id, str)
        and locator_book_id
        and locator_origin in {"local", "remote"}
    ):
        return AudiobookProgressIdentity(
            book_id=locator_book_id,
            origin=locator_origin,
        )

    content_id = str(cursor.content_id or "")
    if content_id.startswith(LOCAL_AUDIOBOOK_PROGRESS_PREFIX):
        return AudiobookProgressIdentity(
            book_id=content_id.removeprefix(LOCAL_AUDIOBOOK_PROGRESS_PREFIX),
            origin="local",
        )
    return AudiobookProgressIdentity(book_id=content_id, origin="remote")
