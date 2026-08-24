from __future__ import annotations

from datetime import datetime
from typing import Any, Protocol

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.orm import ContentProgress
from app.services.core.source_id import parse_source_id
from app.services.learning.progress_activity import progress_activity_at


class ComicCatalogProvider(Protocol):
    def list_books(self) -> list[dict[str, Any]]: ...


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


def _progress_payload(progress: ContentProgress | None) -> dict[str, Any] | None:
    if progress is None:
        return None
    return {
        "source_type": getattr(progress, "source_type", "comic"),
        "source_id": progress.source_id,
        "anchor": {"kind": progress.anchor_kind, "index": progress.anchor_index},
        "updated_at": _iso(progress_activity_at(progress)),
        "is_completed": bool(getattr(progress, "is_completed", False)),
        "completed_at": _iso(getattr(progress, "completed_at", None)),
    }


def normalize_comic_problem_reason(
    *,
    page_count: int,
    error: str | None = None,
    missing_file: bool = False,
) -> str | None:
    if missing_file:
        return "missing_file"
    if page_count > 0 and not error:
        return None

    normalized_error = (error or "").strip().lower()
    if (
        "no supported image" in normalized_error
        or "no readable image" in normalized_error
    ):
        return "no_readable_pages"
    if "valid zip" in normalized_error or "zip/cbz" in normalized_error:
        return "unreadable_archive"
    if page_count <= 0:
        return "no_readable_pages"
    return "unreadable_archive"


def _problem_label(reason: str | None) -> str | None:
    if reason == "missing_file":
        return "Missing file"
    if reason == "no_readable_pages":
        return "No readable image pages"
    if reason == "unsupported_format":
        return "Unsupported format"
    if reason == "unreadable_archive":
        return "Unreadable archive"
    return None


def _progress_info(
    *,
    progress: ContentProgress | None,
    page_count: int,
) -> tuple[str | None, int | None]:
    if progress is None or progress.anchor_kind != "page" or page_count <= 0:
        return None, None
    current_page = max(1, min(page_count, int(progress.anchor_index or 0) + 1))
    return (
        f"Page {current_page}/{page_count}",
        int(max(0, min(100, round((current_page / page_count) * 100)))),
    )


def _derive_card_state(
    *,
    progress: ContentProgress | None,
    page_count: int,
    problem_reason: str | None,
) -> str:
    if problem_reason:
        return "unreadable"
    if progress is None or progress.anchor_kind != "page":
        return "new"
    if bool(getattr(progress, "is_completed", False)):
        return "completed"
    if progress.anchor_index + 1 >= page_count:
        return "completed"
    if progress.anchor_index > 0:
        return "continue"
    return "new"


def _sort_key(item: dict[str, Any]) -> tuple[int, float | str]:
    state = item.get("card_state")
    rank = {"continue": 0, "new": 1, "completed": 2, "unreadable": 3}.get(
        str(state),
        4,
    )
    if state in {"continue", "completed"}:
        value = item.get("last_read_at") or item.get("completed_at")
        try:
            return rank, -datetime.fromisoformat(str(value)).timestamp()
        except (TypeError, ValueError):
            return rank, 0.0
    return rank, str(item.get("title") or item.get("filename") or "").lower()


async def _comic_progress_by_source_id(
    db: AsyncSession,
    *,
    user_id: str,
) -> dict[str, ContentProgress]:
    result = await db.execute(
        select(ContentProgress).where(
            ContentProgress.user_id == user_id,
            ContentProgress.source_type == "comic",
            ContentProgress.anchor_kind == "page",
        )
    )
    return {str(row.source_id): row for row in result.scalars().all()}


async def build_visual_reading_catalog(
    *,
    db: AsyncSession,
    user_id: str,
    provider: ComicCatalogProvider,
) -> list[dict[str, Any]]:
    books = await run_in_threadpool(provider.list_books)
    progress_by_source_id = await _comic_progress_by_source_id(db, user_id=user_id)

    items: list[dict[str, Any]] = []
    seen_source_ids: set[str] = set()

    for index, book in enumerate(books):
        item = dict(book)
        item_id = str(item.get("id") or item.get("filename") or f"comic-{index}")
        source_id = f"comic:{item_id}:0"
        seen_source_ids.add(source_id)
        metadata = (
            item.get("metadata") if isinstance(item.get("metadata"), dict) else {}
        )
        metadata = dict(metadata)
        error = (
            metadata.get("error") if isinstance(metadata.get("error"), str) else None
        )
        try:
            page_count = int(item.get("page_count") or 0)
        except (TypeError, ValueError):
            page_count = 0
        progress = progress_by_source_id.get(source_id)
        problem_reason = normalize_comic_problem_reason(
            page_count=page_count,
            error=error,
        )
        if problem_reason:
            metadata["problem_reason"] = problem_reason
            metadata.setdefault("problem_label", _problem_label(problem_reason))

        native_progress_label, progress_percent = _progress_info(
            progress=progress,
            page_count=page_count,
        )
        completed_at = getattr(progress, "completed_at", None) if progress else None
        item.update(
            {
                "id": item_id,
                "source_id": source_id,
                "metadata": metadata,
                "progress": _progress_payload(progress),
                "card_state": _derive_card_state(
                    progress=progress,
                    page_count=page_count,
                    problem_reason=problem_reason,
                ),
                "last_read_at": _iso(
                    progress_activity_at(progress) if progress else None
                ),
                "is_completed": bool(getattr(progress, "is_completed", False))
                if progress
                else False,
                "completed_at": _iso(completed_at),
                "native_progress_label": native_progress_label,
                "progress_percent": progress_percent,
            }
        )
        items.append(item)

    for source_id, progress in progress_by_source_id.items():
        if source_id in seen_source_ids:
            continue
        parsed = parse_source_id(source_id)
        if not parsed or parsed.source_type != "comic":
            continue
        problem_reason = "missing_file"
        items.append(
            {
                "id": parsed.item_id,
                "filename": None,
                "title": "Missing comic",
                "format": "comic",
                "page_count": 0,
                "cover_asset_path": None,
                "thumbnail_url": None,
                "source_id": source_id,
                "metadata": {
                    "error": "Missing file",
                    "problem_reason": problem_reason,
                    "problem_label": _problem_label(problem_reason),
                },
                "progress": _progress_payload(progress),
                "card_state": "unreadable",
                "last_read_at": _iso(progress_activity_at(progress)),
                "is_completed": bool(getattr(progress, "is_completed", False)),
                "completed_at": _iso(getattr(progress, "completed_at", None)),
                "native_progress_label": None,
                "progress_percent": None,
            }
        )

    return sorted(items, key=_sort_key)
