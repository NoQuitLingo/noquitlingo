import hashlib
import json
from typing import Any, Literal

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.db.pragmas import begin_sqlite_write
from app.models.orm import StudyBasketState
from app.models.learning.study_basket_schemas import (
    StudyBasketItemReference,
    StudyBasketPayload,
    StudyBasketResponse,
)


class StudyBasketError(ValueError):
    def __init__(self, status_code: int, *, detail: dict[str, Any]) -> None:
        super().__init__(str(detail["code"]))
        self.status_code = status_code
        self.detail = detail


_COLLECTION_FIELDS = (
    "lookup_items",
    "bookmarked_sentences",
    "unclear_marks",
)
_MAX_MUTATION_RECEIPTS = 128
_MAX_TOMBSTONES = 50_000
_AUDIOBOOK_SCOPE_PREFIX = "audiobook-chapter-v1|"


def _response(
    source_type: Literal["podcast", "audiobook"],
    content_id: str,
    state: StudyBasketState | None,
    *,
    mutation_id: str | None = None,
) -> StudyBasketResponse:
    return StudyBasketResponse(
        source_type=source_type,
        content_id=content_id,
        lookup_items=state.lookup_items if state else [],
        bookmarked_sentences=state.bookmarked_sentences if state else [],
        unclear_marks=state.unclear_marks if state else [],
        mutation_id=mutation_id,
        version=int(getattr(state, "version", 0) or 0) if state else 0,
        updated_at=state.updated_at if state else None,
    )


def _read_length_part(value: str) -> tuple[str, str]:
    length_text, separator, remainder = value.partition(":")
    if not separator or not length_text.isdigit():
        raise ValueError("invalid length prefix")
    length = int(length_text)
    if length < 1 or length > 1000 or len(remainder) < length:
        raise ValueError("invalid scoped value")
    part = remainder[:length]
    tail = remainder[length:]
    return part, tail


def _parse_audiobook_scope(content_id: str) -> tuple[str, str, str]:
    if not content_id.startswith(_AUDIOBOOK_SCOPE_PREFIX):
        raise ValueError("missing audiobook chapter scope")
    remainder = content_id[len(_AUDIOBOOK_SCOPE_PREFIX) :]
    origin, separator, remainder = remainder.partition("|")
    if not separator or origin not in {"local", "remote"}:
        raise ValueError("invalid audiobook origin")
    book_id, remainder = _read_length_part(remainder)
    if not remainder.startswith("|"):
        raise ValueError("invalid audiobook book scope")
    chapter_id, remainder = _read_length_part(remainder[1:])
    if remainder:
        raise ValueError("unexpected audiobook scope suffix")
    return origin, book_id, chapter_id


def _storage_key(collection: str, key: str) -> str:
    return json.dumps([collection, key], ensure_ascii=False, separators=(",", ":"))


def _reference_keys(references: list[StudyBasketItemReference]) -> set[str]:
    return {
        _storage_key(reference.collection, reference.key) for reference in references
    }


def _dump_items(items: list[Any]) -> list[dict[str, Any]]:
    return [item.model_dump(mode="json") for item in items]


def _merge_item(
    collection: str,
    current: dict[str, Any],
    incoming: dict[str, Any],
) -> dict[str, Any]:
    merged = {**current, **incoming}
    if collection == "lookup_items":
        merged["count"] = max(
            int(current.get("count") or 1), int(incoming.get("count") or 1)
        )
    elif collection == "unclear_marks":
        for field in ("mark_count", "jump_count"):
            merged[field] = max(
                int(current.get(field) or 0), int(incoming.get(field) or 0)
            )
    return merged


def _merge_collection(
    *,
    collection: str,
    current_items: list[dict[str, Any]],
    incoming_items: list[dict[str, Any]],
    removed_keys: set[str],
    revived_keys: set[str],
    tombstones: dict[str, int],
) -> list[dict[str, Any]]:
    current_by_key = {
        str(item.get("key")): item for item in current_items if item.get("key")
    }
    accepted_incoming: list[dict[str, Any]] = []
    accepted_keys: set[str] = set()
    for incoming in incoming_items:
        key = str(incoming.get("key") or "")
        if not key or key in accepted_keys:
            continue
        storage_key = _storage_key(collection, key)
        if storage_key in tombstones and storage_key not in revived_keys:
            continue
        if storage_key in revived_keys:
            tombstones.pop(storage_key, None)
        current = current_by_key.get(key)
        accepted_incoming.append(
            _merge_item(collection, current, incoming) if current else incoming
        )
        accepted_keys.add(key)

    result = accepted_incoming + [
        item
        for key, item in current_by_key.items()
        if key not in accepted_keys
        and _storage_key(collection, key) not in removed_keys
    ]
    return [
        item
        for item in result
        if _storage_key(collection, str(item.get("key") or ""))
        not in removed_keys | tombstones.keys()
    ]


def _validate_audiobook_payload(
    content_id: str,
    payload: StudyBasketPayload,
) -> None:
    try:
        _, _, chapter_id = _parse_audiobook_scope(content_id)
    except ValueError as exc:
        raise StudyBasketError(
            422,
            detail={
                "code": "audiobook_study_scope_required",
                "message": "Open this audiobook chapter again before saving learning data.",
            },
        ) from exc

    for collection in _COLLECTION_FIELDS:
        for item in getattr(payload, collection):
            if item.chapter_id != chapter_id:
                raise StudyBasketError(
                    422,
                    detail={
                        "code": "audiobook_study_chapter_mismatch",
                        "message": "Learning data did not match the open chapter.",
                    },
                )
            if (
                item.start_time is not None
                and item.end_time is not None
                and item.end_time < item.start_time
            ):
                raise StudyBasketError(
                    422,
                    detail={
                        "code": "audiobook_study_timing_invalid",
                        "message": "Learning data had an invalid transcript range.",
                    },
                )

    removed = _reference_keys(payload.removed_items)
    revived = _reference_keys(payload.revived_items)
    if removed & revived:
        raise StudyBasketError(
            422,
            detail={
                "code": "audiobook_study_mutation_invalid",
                "message": "A learning item cannot be removed and restored together.",
            },
        )


async def _acquire_scope_lock(
    db: AsyncSession,
    *,
    user_id: str,
    source_type: str,
    content_id: str,
) -> None:
    dialect = db.get_bind().dialect.name
    if dialect == "sqlite":
        if not db.in_transaction():
            await begin_sqlite_write(db)
        return
    if dialect == "postgresql":
        identity = f"{user_id}\u0000{source_type}\u0000{content_id}"
        key = int.from_bytes(
            hashlib.sha256(identity.encode("utf-8")).digest()[:8],
            byteorder="big",
            signed=True,
        )
        await db.execute(
            text("SELECT pg_advisory_xact_lock(:lock_key)"), {"lock_key": key}
        )


async def get_study_basket(
    source_type: Literal["podcast", "audiobook"],
    content_id: str,
    db: AsyncSession,
    user_id: str,
):
    state = await db.scalar(
        select(StudyBasketState).where(
            StudyBasketState.user_id == user_id,
            StudyBasketState.source_type == source_type,
            StudyBasketState.content_id == content_id,
        )
    )
    return _response(source_type, content_id, state)


async def save_study_basket(
    source_type: Literal["podcast", "audiobook"],
    content_id: str,
    payload: StudyBasketPayload,
    db: AsyncSession,
    user_id: str,
):
    if source_type == "audiobook":
        if payload.mutation_id is None or payload.base_version is None:
            raise StudyBasketError(
                422,
                detail={
                    "code": "audiobook_study_basis_required",
                    "message": "Learning data must include its synchronization basis.",
                },
            )
        _validate_audiobook_payload(content_id, payload)

    await _acquire_scope_lock(
        db,
        user_id=user_id,
        source_type=source_type,
        content_id=content_id,
    )
    state = await db.scalar(
        select(StudyBasketState)
        .where(
            StudyBasketState.user_id == user_id,
            StudyBasketState.source_type == source_type,
            StudyBasketState.content_id == content_id,
        )
        .with_for_update()
    )

    applied_ids = (
        list(getattr(state, "applied_mutation_ids", None) or []) if state else []
    )
    if payload.mutation_id and payload.mutation_id in applied_ids:
        return _response(
            source_type,
            content_id,
            state,
            mutation_id=payload.mutation_id,
        )

    if state is None:
        state = StudyBasketState(
            user_id=user_id,
            source_type=source_type,
            content_id=content_id,
            lookup_items=[],
            bookmarked_sentences=[],
            unclear_marks=[],
            version=0,
            tombstones={},
            applied_mutation_ids=[],
        )
        db.add(state)

    current_version = int(getattr(state, "version", 0) or 0)
    if payload.base_version is not None and payload.base_version > current_version:
        raise StudyBasketError(
            409,
            detail={
                "code": "study_basket_version_ahead",
                "message": "Learning data changed. Reload this chapter and try again.",
                "current": _response(source_type, content_id, state).model_dump(
                    mode="json"
                ),
            },
        )

    is_versioned_audiobook = (
        source_type == "audiobook"
        and payload.mutation_id is not None
        and payload.base_version is not None
    )
    if is_versioned_audiobook:
        next_version = current_version + 1
        tombstones = {
            str(key): int(version)
            for key, version in (getattr(state, "tombstones", None) or {}).items()
        }
        removed_keys = _reference_keys(payload.removed_items)
        revived_keys = _reference_keys(payload.revived_items)
        for key in removed_keys:
            tombstones[key] = next_version
        for key in revived_keys:
            tombstones.pop(key, None)
        if len(tombstones) > _MAX_TOMBSTONES:
            raise StudyBasketError(
                409,
                detail={
                    "code": "study_basket_history_limit",
                    "message": "Learning history needs reconciliation before more changes.",
                    "current": _response(source_type, content_id, state).model_dump(
                        mode="json"
                    ),
                },
            )

        incoming = {
            "lookup_items": _dump_items(payload.lookup_items),
            "bookmarked_sentences": _dump_items(payload.bookmarked_sentences),
            "unclear_marks": _dump_items(payload.unclear_marks),
        }
        for collection in _COLLECTION_FIELDS:
            setattr(
                state,
                collection,
                _merge_collection(
                    collection=collection,
                    current_items=list(getattr(state, collection) or []),
                    incoming_items=incoming[collection],
                    removed_keys=removed_keys,
                    revived_keys=revived_keys,
                    tombstones=tombstones,
                ),
            )
        state.tombstones = tombstones
    else:
        # Podcast retains its existing full-state authority. The versioned merge
        # contract is deliberately audiobook-only.
        state.lookup_items = _dump_items(payload.lookup_items)
        state.bookmarked_sentences = _dump_items(payload.bookmarked_sentences)
        state.unclear_marks = _dump_items(payload.unclear_marks)

    state.version = current_version + 1
    if payload.mutation_id:
        state.applied_mutation_ids = [
            *applied_ids[-(_MAX_MUTATION_RECEIPTS - 1) :],
            payload.mutation_id,
        ]
    state.updated_at = utc_now()

    await db.commit()
    await db.refresh(state)
    return _response(
        source_type,
        content_id,
        state,
        mutation_id=payload.mutation_id,
    )
