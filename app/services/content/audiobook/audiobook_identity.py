from dataclasses import dataclass
from typing import Literal


AudiobookContentOrigin = Literal["local", "remote"]
# A slash cannot occur in provider book IDs because each ID is one directory name.
LOCAL_AUDIOBOOK_PROGRESS_PREFIX = "@device-local/"


@dataclass(frozen=True)
class AudiobookProgressIdentity:
    book_id: str
    origin: AudiobookContentOrigin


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
) -> dict[str, str]:
    return {
        "kind": "audio_time",
        "book_id": book_id,
        "content_origin": origin,
    }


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
