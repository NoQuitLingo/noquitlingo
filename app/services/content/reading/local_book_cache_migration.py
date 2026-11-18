from __future__ import annotations

import shutil
from dataclasses import dataclass
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.orm import ContentSource, SourceItem
from app.services.content.core.content_payloads import source_item_content_options
from app.services.content.reading.local_book_cache_names import (
    build_local_book_cache_filename,
    build_local_book_cache_path,
    legacy_local_book_cache_path,
)
from app.services.content.reading.local_book_library import scan_local_book_library


BUILTIN_READING_SOURCE_ID = "builtin:reading:local"


@dataclass(frozen=True)
class LocalBookCacheMigrationResult:
    renamed_files: int = 0
    updated_items: int = 0


async def migrate_local_book_cache_names(
    db: AsyncSession,
    *,
    local_books_root: Path,
    converted_epub_dir: Path,
) -> LocalBookCacheMigrationResult:
    records = scan_local_book_library(local_books_root)
    records_by_id = {record.id: record for record in records}
    renamed_files = 0

    for record in records:
        if _rename_legacy_cache(record, converted_epub_dir):
            renamed_files += 1

    stmt = (
        select(SourceItem)
        .options(source_item_content_options())
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(ContentSource.source_id == BUILTIN_READING_SOURCE_ID)
        .where(SourceItem.item_type == "book")
    )
    result = await db.execute(stmt)
    updated_items = 0
    for item in result.scalars().all():
        detail = dict(item.detail_json) if isinstance(item.detail_json, dict) else {}
        local_book_id = detail.get("local_book_id")
        if not isinstance(local_book_id, str):
            continue
        record = records_by_id.get(local_book_id)
        if record is None:
            continue

        new_path = build_local_book_cache_path(record, converted_epub_dir)
        current_filename = detail.get("epub_filename")
        if isinstance(
            current_filename, str
        ) and current_filename != build_local_book_cache_filename(record):
            current_path = _cache_path_from_filename(
                current_filename, converted_epub_dir
            )
            if (
                current_path is not None
                and current_path.is_file()
                and not new_path.exists()
            ):
                _move_cache_with_log(current_path, new_path)
                renamed_files += 1

        if not new_path.is_file():
            continue

        new_filename = build_local_book_cache_filename(record)
        if current_filename == new_filename:
            continue
        detail["epub_filename"] = new_filename
        item.detail_json = detail
        updated_items += 1

    if renamed_files or updated_items:
        await db.commit()

    return LocalBookCacheMigrationResult(
        renamed_files=renamed_files,
        updated_items=updated_items,
    )


def _rename_legacy_cache(record, converted_epub_dir: Path) -> bool:
    legacy_path = legacy_local_book_cache_path(record, converted_epub_dir)
    new_path = build_local_book_cache_path(record, converted_epub_dir)
    if not legacy_path.is_file() or new_path.exists():
        return False
    _move_cache_with_log(legacy_path, new_path)
    return True


def _cache_path_from_filename(filename: str, converted_epub_dir: Path) -> Path | None:
    prefix = "local-cache/"
    if not filename.startswith(prefix):
        return None
    relative = Path(filename[len(prefix) :])
    if relative.is_absolute() or any(part == ".." for part in relative.parts):
        return None
    root = Path(converted_epub_dir).resolve()
    path = (root / relative).resolve()
    try:
        path.relative_to(root)
    except ValueError:
        return None
    return path


def _move_cache_with_log(source_path: Path, target_path: Path) -> None:
    target_path.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(source_path), str(target_path))

    source_log = source_path.with_suffix(".log")
    target_log = target_path.with_suffix(".log")
    if source_log.is_file() and not target_log.exists():
        shutil.move(str(source_log), str(target_log))
