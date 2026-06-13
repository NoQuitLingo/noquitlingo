from __future__ import annotations

import re
import hashlib
import shutil
from dataclasses import dataclass, field
from pathlib import Path

from sqlalchemy import and_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.orm import ContentSource, DownloadRecord, SourceItem, UserSourceSubscription


BUILTIN_READING_SOURCE_ID = "builtin:reading:local"


@dataclass(frozen=True)
class RemoteReadingDownloadCandidate:
    user_id: str
    subscription_id: int | None
    source_db_id: int
    source_id: str
    source_title: str
    item_db_id: int
    item_id: str
    item_title: str
    local_path: Path
    total_bytes: int | None


@dataclass(frozen=True)
class RemoteDownloadImportPlan:
    candidate: RemoteReadingDownloadCandidate
    destination_path: Path | None
    action: str
    reason: str | None = None


@dataclass(frozen=True)
class RemoteDownloadMigrationSummary:
    scanned: int = 0
    planned: int = 0
    copied: int = 0
    skipped: int = 0
    disabled_subscriptions: int = 0
    copied_paths: list[str] = field(default_factory=list)
    skipped_items: list[dict[str, str]] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)


async def collect_remote_reading_download_candidates(
    db: AsyncSession,
    *,
    user_id: str | None = None,
) -> list[RemoteReadingDownloadCandidate]:
    stmt = (
        select(DownloadRecord, SourceItem, ContentSource, UserSourceSubscription.id)
        .join(SourceItem, SourceItem.id == DownloadRecord.item_db_id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .outerjoin(
            UserSourceSubscription,
            and_(
                UserSourceSubscription.user_id == DownloadRecord.user_id,
                UserSourceSubscription.source_db_id == ContentSource.id,
            ),
        )
        .where(DownloadRecord.status == "completed")
        .where(DownloadRecord.storage_backend == "server_fs")
        .where(DownloadRecord.local_path.is_not(None))
        .where(SourceItem.item_type == "book")
        .where(ContentSource.source_type == "reading")
        .where(ContentSource.source_id != BUILTIN_READING_SOURCE_ID)
        .order_by(DownloadRecord.user_id.asc(), SourceItem.id.asc())
    )
    if user_id is not None:
        stmt = stmt.where(DownloadRecord.user_id == user_id)
    else:
        stmt = stmt.where(~DownloadRecord.user_id.like(r"\_\_%", escape="\\"))

    result = await db.execute(stmt)
    candidates: list[RemoteReadingDownloadCandidate] = []
    for record, item, source, subscription_id in result.all():
        if not isinstance(record.local_path, str) or not record.local_path.strip():
            continue
        candidates.append(
            RemoteReadingDownloadCandidate(
                user_id=record.user_id,
                subscription_id=subscription_id,
                source_db_id=source.id,
                source_id=source.source_id,
                source_title=source.title,
                item_db_id=item.id,
                item_id=item.item_id,
                item_title=item.title,
                local_path=Path(record.local_path),
                total_bytes=record.total_bytes,
            )
        )
    return candidates


def _safe_path_segment(value: str, fallback: str) -> str:
    safe = re.sub(r"[^a-zA-Z0-9._-]+", "_", value).strip("._-")
    return safe or fallback


def _destination_matches_source(source_path: Path, destination_path: Path) -> bool:
    if not source_path.is_file() or not destination_path.is_file():
        return False
    if source_path.stat().st_size != destination_path.stat().st_size:
        return False
    return _sha256(source_path) == _sha256(destination_path)


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as file_obj:
        while True:
            chunk = file_obj.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def _next_available_destination(source_path: Path, destination_path: Path) -> Path | None:
    if not destination_path.exists():
        return destination_path
    if _destination_matches_source(source_path, destination_path):
        return None

    stem = destination_path.stem
    suffix = destination_path.suffix or ".epub"
    parent = destination_path.parent
    for index in range(2, 1000):
        candidate = parent / f"{stem}-{index}{suffix}"
        if not candidate.exists():
            return candidate
        if _destination_matches_source(source_path, candidate):
            return None
    raise ValueError("Unable to find an available local library destination")


def plan_remote_download_import(
    candidate: RemoteReadingDownloadCandidate,
    *,
    local_books_root: Path,
) -> RemoteDownloadImportPlan:
    source_path = candidate.local_path
    if not source_path.is_file():
        return RemoteDownloadImportPlan(
            candidate=candidate,
            destination_path=None,
            action="skip",
            reason="missing_source_file",
        )

    root = local_books_root.resolve()
    source_segment = _safe_path_segment(candidate.source_title, "Source")
    item_segment = _safe_path_segment(candidate.item_title or candidate.item_id, "Book")
    destination = (root / "Imported" / source_segment / f"{item_segment}.epub").resolve()
    destination.relative_to(root)

    available = _next_available_destination(source_path, destination)
    if available is None:
        return RemoteDownloadImportPlan(
            candidate=candidate,
            destination_path=destination,
            action="skip",
            reason="already_imported",
        )

    return RemoteDownloadImportPlan(
        candidate=candidate,
        destination_path=available,
        action="copy",
    )


def _skip_payload(plan: RemoteDownloadImportPlan) -> dict[str, str]:
    payload = {
        "user_id": plan.candidate.user_id,
        "source_id": plan.candidate.source_id,
        "item_id": plan.candidate.item_id,
        "reason": plan.reason or "skipped",
    }
    if plan.destination_path is not None:
        payload["destination_path"] = str(plan.destination_path)
    return payload


async def _disable_remote_reading_subscriptions(
    db: AsyncSession,
    subscription_ids: set[int],
) -> int:
    if not subscription_ids:
        return 0
    result = await db.execute(
        update(UserSourceSubscription)
        .where(UserSourceSubscription.id.in_(subscription_ids))
        .where(UserSourceSubscription.status == "active")
        .values(status="disabled")
    )
    return int(result.rowcount or 0)


async def migrate_remote_downloads_to_local_library(
    db: AsyncSession,
    *,
    local_books_root: Path,
    user_id: str | None = None,
    dry_run: bool = True,
    disable_remote_reading_subscriptions: bool = False,
) -> RemoteDownloadMigrationSummary:
    candidates = await collect_remote_reading_download_candidates(db, user_id=user_id)
    copied_paths: list[str] = []
    skipped_items: list[dict[str, str]] = []
    errors: list[str] = []
    disable_subscription_ids: set[int] = set()
    planned = 0
    copied = 0
    skipped = 0

    try:
        for candidate in candidates:
            try:
                plan = plan_remote_download_import(
                    candidate,
                    local_books_root=local_books_root,
                )
            except Exception as exc:
                errors.append(f"{candidate.user_id}:{candidate.item_id}: {exc}")
                skipped += 1
                continue

            if plan.action == "skip":
                skipped += 1
                skipped_items.append(_skip_payload(plan))
                if plan.reason == "already_imported" and candidate.subscription_id is not None:
                    disable_subscription_ids.add(candidate.subscription_id)
                continue

            if plan.action != "copy" or plan.destination_path is None:
                skipped += 1
                skipped_items.append(_skip_payload(plan))
                continue

            planned += 1
            copied_paths.append(str(plan.destination_path))
            if not dry_run:
                plan.destination_path.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(candidate.local_path, plan.destination_path)
                copied += 1
            if candidate.subscription_id is not None:
                disable_subscription_ids.add(candidate.subscription_id)

        disabled_subscriptions = 0
        if not dry_run and disable_remote_reading_subscriptions:
            disabled_subscriptions = await _disable_remote_reading_subscriptions(
                db,
                disable_subscription_ids,
            )
            await db.commit()

        return RemoteDownloadMigrationSummary(
            scanned=len(candidates),
            planned=planned,
            copied=copied,
            skipped=skipped,
            disabled_subscriptions=disabled_subscriptions,
            copied_paths=copied_paths,
            skipped_items=skipped_items,
            errors=errors,
        )
    except Exception:
        await db.rollback()
        raise
