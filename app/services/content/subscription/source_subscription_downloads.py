import asyncio
import hashlib
import os
import re
import time
from pathlib import Path
from typing import Dict, List, Optional
from urllib.parse import urlparse
from uuid import uuid4

import httpx
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.datetime_utils import normalize_instant_for_ordering, utc_now
from app.models.content.source_subscription_schemas import (
    DownloadRecordItem,
    DownloadVerifyResponse,
    LearningMode,
    ModeCapabilityState,
)
from app.models.orm import ContentSource, DownloadRecord, SourceItem
from app.services.content.core.resource_paths import content_paths


SHARED_DOWNLOAD_USER_ID = "__lumoralingo_shared_download__"
SHARED_DOWNLOAD_WAIT_SECONDS = 180.0
SHARED_DOWNLOAD_POLL_SECONDS = 0.5
SHARED_DOWNLOAD_STALE_SECONDS = 900.0


def _parse_mode_capabilities(
    raw: Optional[Dict],
) -> Dict[LearningMode, ModeCapabilityState]:
    result: Dict[LearningMode, ModeCapabilityState] = {}
    if not isinstance(raw, dict):
        return result
    for mode in LearningMode:
        raw_value = raw.get(mode.value)
        if raw_value in {
            ModeCapabilityState.NATIVE.value,
            ModeCapabilityState.DERIVABLE.value,
            ModeCapabilityState.UNSUPPORTED.value,
        }:
            result[mode] = ModeCapabilityState(raw_value)
    return result


def _extract_native_resource_size(item: SourceItem) -> Optional[int]:
    resources = item.resources_json if isinstance(item.resources_json, dict) else {}
    native = resources.get("native")
    if not isinstance(native, list) or not native:
        return None
    first = native[0]
    if not isinstance(first, dict):
        return None
    size = first.get("size_bytes")
    return int(size) if isinstance(size, int) else None


def _extract_native_download_url(item: SourceItem) -> Optional[str]:
    resources = item.resources_json if isinstance(item.resources_json, dict) else {}
    native = resources.get("native")
    if not isinstance(native, list) or not native:
        return None
    first = native[0]
    if not isinstance(first, dict):
        return None
    url = first.get("download_url")
    if isinstance(url, str) and url.strip():
        return url.strip()

    detail = item.detail_json if isinstance(item.detail_json, dict) else {}
    fallback = detail.get("audio_url") or detail.get("download_url")
    if isinstance(fallback, str) and fallback.strip():
        return fallback.strip()
    return None


def _to_download_item(
    record: DownloadRecord, source_id: str, item: SourceItem
) -> DownloadRecordItem:
    mode = None
    if record.mode:
        try:
            mode = LearningMode(record.mode)
        except ValueError:
            mode = None
    return DownloadRecordItem(
        download_id=record.id,
        source_id=source_id,
        item_db_id=item.id,
        item_id=item.item_id,
        title=item.title,
        mode=mode,
        storage_backend=record.storage_backend,
        local_path=record.local_path,
        status=record.status,
        progress_bytes=record.progress_bytes,
        total_bytes=record.total_bytes,
        last_verified_at=record.last_verified_at,
        last_error=record.last_error,
        created_at=record.created_at,
        updated_at=record.updated_at,
    )


def _apply_fast_file_check(record: DownloadRecord) -> bool:
    """Return True when record state changed."""
    if record.status not in {"completed", "missing"}:
        return False
    if not record.local_path:
        return False

    path = Path(record.local_path)
    if not path.exists():
        if record.status != "missing" or record.last_error != "Local file not found":
            record.status = "missing"
            record.last_error = "Local file not found"
            return True
        return False

    if record.total_bytes is not None:
        size = path.stat().st_size
        if size != record.total_bytes:
            if record.status != "missing" or record.last_error != "File size mismatch":
                record.status = "missing"
                record.last_error = "File size mismatch"
                return True
            return False

    if record.status == "missing":
        record.status = "completed"
        record.last_error = None
        return True

    return False


def _safe_file_stem(value: str) -> str:
    stem = re.sub(r"[^a-zA-Z0-9._-]+", "_", value).strip("._-")
    return stem or "item"


def _resolve_download_path(
    user_id: str,
    item: SourceItem,
    mode_value: str,
    audio_url: str,
) -> Path:
    if item.item_type == "book":
        relative = Path(item.item_id)
        if relative.is_absolute() or any(part == ".." for part in relative.parts):
            raise ValueError("Invalid item_id path for book resource")
        epub_root = content_paths.downloaded_reading.resolve()
        target = (epub_root / relative).resolve()
        try:
            if not target.is_relative_to(epub_root):
                raise ValueError("Invalid item_id path for book resource")
        except ValueError:
            raise ValueError("Invalid item_id path for book resource")
        target.parent.mkdir(parents=True, exist_ok=True)
        return target

    parsed = urlparse(audio_url)
    ext = Path(parsed.path).suffix or ".mp3"
    base_dir = content_paths.downloaded_podcasts / user_id
    base_dir.mkdir(parents=True, exist_ok=True)
    stem = _safe_file_stem(item.item_id)[:64]
    return base_dir / f"{item.id}_{stem}_{mode_value}{ext}"


def _compute_sha256(file_path: Path) -> str:
    digest = hashlib.sha256()
    with open(file_path, "rb") as file_obj:
        while True:
            chunk = file_obj.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return f"sha256:{digest.hexdigest()}"


def _record_points_to_valid_file(record: DownloadRecord) -> bool:
    if not record.local_path:
        return False
    path = Path(record.local_path)
    if not path.exists():
        return False
    if record.total_bytes is not None and path.stat().st_size != record.total_bytes:
        return False
    return True


def _sync_download_record_from_shared(
    target: DownloadRecord,
    shared: DownloadRecord,
) -> None:
    target.local_path = shared.local_path
    target.status = shared.status
    target.progress_bytes = shared.progress_bytes
    target.total_bytes = shared.total_bytes
    target.etag = shared.etag
    target.checksum = shared.checksum
    target.last_error = shared.last_error


def _is_shared_download_stale(record: DownloadRecord) -> bool:
    if record.status != "downloading":
        return False
    if record.updated_at is None:
        return False
    age = (
        utc_now() - normalize_instant_for_ordering(record.updated_at)
    ).total_seconds()
    return age > SHARED_DOWNLOAD_STALE_SECONDS


async def _get_or_create_download_record(
    db: AsyncSession,
    user_id: str,
    item: SourceItem,
    mode_value: str,
    local_path: str,
    total_size: Optional[int],
) -> DownloadRecord:
    stmt = select(DownloadRecord).where(
        DownloadRecord.user_id == user_id,
        DownloadRecord.item_db_id == item.id,
        DownloadRecord.storage_backend == "server_fs",
        DownloadRecord.mode == mode_value,
    )
    result = await db.execute(stmt)
    existing = result.scalar_one_or_none()
    if existing is not None:
        return existing

    record = DownloadRecord(
        user_id=user_id,
        source_db_id=item.source_db_id,
        item_db_id=item.id,
        mode=mode_value,
        storage_backend="server_fs",
        local_path=local_path,
        status="queued",
        progress_bytes=0,
        total_bytes=total_size,
    )
    db.add(record)
    try:
        await db.commit()
        await db.refresh(record)
        return record
    except IntegrityError:
        await db.rollback()
        result = await db.execute(stmt)
        existing = result.scalar_one_or_none()
        if existing is None:
            raise
        return existing


async def _try_claim_shared_download(
    db: AsyncSession,
    shared_record_id: int,
) -> bool:
    claimable_statuses = ["queued", "failed", "missing", "deleted"]
    claim_token = f"claim:{uuid4().hex}"
    await db.execute(
        update(DownloadRecord)
        .where(DownloadRecord.id == shared_record_id)
        .where(DownloadRecord.user_id == SHARED_DOWNLOAD_USER_ID)
        .where(DownloadRecord.status.in_(claimable_statuses))
        .values(
            status="downloading",
            progress_bytes=0,
            last_error=claim_token,
        )
    )
    await db.commit()
    check = await db.execute(
        select(DownloadRecord.status, DownloadRecord.last_error).where(
            DownloadRecord.id == shared_record_id,
            DownloadRecord.user_id == SHARED_DOWNLOAD_USER_ID,
        )
    )
    row = check.first()
    if row is None:
        return False
    status, last_error = row
    return status == "downloading" and last_error == claim_token


async def _wait_for_shared_download(
    db: AsyncSession,
    shared_record_id: int,
) -> Optional[DownloadRecord]:
    deadline = time.monotonic() + SHARED_DOWNLOAD_WAIT_SECONDS
    while time.monotonic() < deadline:
        result = await db.execute(
            select(DownloadRecord).where(
                DownloadRecord.id == shared_record_id,
                DownloadRecord.user_id == SHARED_DOWNLOAD_USER_ID,
            )
        )
        shared = result.scalar_one_or_none()
        if shared is None:
            return None
        if shared.status in {"completed", "failed", "missing", "deleted"}:
            return shared
        await asyncio.sleep(SHARED_DOWNLOAD_POLL_SECONDS)

    result = await db.execute(
        select(DownloadRecord).where(
            DownloadRecord.id == shared_record_id,
            DownloadRecord.user_id == SHARED_DOWNLOAD_USER_ID,
        )
    )
    return result.scalar_one_or_none()


async def _download_native_resource(
    url: str,
    target_path: Path,
) -> tuple[int, Optional[int], Optional[str]]:
    proxies = settings.PROXY_URL if settings.PROXY_URL else None
    downloaded = 0
    total_bytes: Optional[int] = None
    etag: Optional[str] = None

    async with httpx.AsyncClient(
        timeout=300.0,
        follow_redirects=True,
        proxy=proxies,
        verify=settings.OUTBOUND_SSL_VERIFY,
    ) as client:
        async with client.stream("GET", url) as response:
            response.raise_for_status()
            etag = response.headers.get("etag")
            content_length = response.headers.get("content-length")
            if content_length and content_length.isdigit():
                total_bytes = int(content_length)

            with open(target_path, "wb") as file_obj:
                async for chunk in response.aiter_bytes(chunk_size=64 * 1024):
                    if not chunk:
                        continue
                    file_obj.write(chunk)
                    downloaded += len(chunk)

    return downloaded, total_bytes, etag


async def start_native_download(
    db: AsyncSession,
    user_id: str,
    item_db_id: int,
    mode: Optional[LearningMode],
) -> DownloadRecord:
    item = await db.get(SourceItem, item_db_id)
    if item is None:
        raise ValueError("Shelf item not found")

    capabilities = _parse_mode_capabilities(item.capabilities_json)
    if mode is not None:
        target_mode = mode
        if capabilities.get(target_mode) != ModeCapabilityState.NATIVE:
            raise ValueError("Download is only available for native modes")
    else:
        target_mode = next(
            (
                candidate
                for candidate in LearningMode
                if capabilities.get(candidate) == ModeCapabilityState.NATIVE
            ),
            None,
        )
        if target_mode is None:
            raise ValueError("No native downloadable mode found for this item")

    download_url = _extract_native_download_url(item)
    if not download_url:
        raise ValueError("Shelf item has no downloadable native resource")

    mode_value = target_mode.value
    target_path = _resolve_download_path(
        SHARED_DOWNLOAD_USER_ID, item, mode_value, download_url
    )
    total_size = _extract_native_resource_size(item)

    shared_record = await _get_or_create_download_record(
        db,
        user_id=SHARED_DOWNLOAD_USER_ID,
        item=item,
        mode_value=mode_value,
        local_path=str(target_path),
        total_size=total_size,
    )
    record = await _get_or_create_download_record(
        db,
        user_id=user_id,
        item=item,
        mode_value=mode_value,
        local_path=str(target_path),
        total_size=total_size,
    )

    changed = False
    if record.local_path != str(target_path):
        record.local_path = str(target_path)
        changed = True
    if record.total_bytes is None and total_size is not None:
        record.total_bytes = total_size
        changed = True
    if shared_record.local_path != str(target_path):
        shared_record.local_path = str(target_path)
        changed = True
    if shared_record.total_bytes is None and total_size is not None:
        shared_record.total_bytes = total_size
        changed = True

    if shared_record.status == "completed" and not _record_points_to_valid_file(
        shared_record
    ):
        shared_record.status = "missing"
        shared_record.last_error = "Local file not found"
        changed = True

    if _is_shared_download_stale(shared_record):
        shared_record.status = "failed"
        shared_record.last_error = "Stale shared download lock expired"
        changed = True

    if (
        _record_points_to_valid_file(shared_record)
        and shared_record.status == "completed"
    ):
        _sync_download_record_from_shared(record, shared_record)
        await db.commit()
        await db.refresh(record)
        return record

    if record.status in {"failed", "missing", "deleted"}:
        record.last_error = None
        changed = True

    if changed:
        await db.commit()

    claimed = await _try_claim_shared_download(db, shared_record.id)
    if claimed:
        record.status = "downloading"
        record.progress_bytes = 0
        record.last_error = None
        await db.commit()

        temp_path = target_path.with_suffix(target_path.suffix + f".part.{uuid4().hex}")
        target_path.parent.mkdir(parents=True, exist_ok=True)

        try:
            downloaded, downloaded_total, etag = await _download_native_resource(
                download_url,
                temp_path,
            )
            os.replace(temp_path, target_path)
            checksum = _compute_sha256(target_path)

            shared_result = await db.execute(
                select(DownloadRecord).where(DownloadRecord.id == shared_record.id)
            )
            shared_final = shared_result.scalar_one_or_none()
            if shared_final is None:
                raise RuntimeError("Shared download record missing")

            shared_final.status = "completed"
            shared_final.local_path = str(target_path)
            shared_final.progress_bytes = downloaded
            if downloaded_total is not None:
                shared_final.total_bytes = downloaded_total
            shared_final.etag = etag
            shared_final.checksum = checksum
            shared_final.last_error = None

            _sync_download_record_from_shared(record, shared_final)
            await db.commit()
            await db.refresh(record)
            return record
        except Exception as exc:
            if temp_path.exists():
                temp_path.unlink(missing_ok=True)
            shared_result = await db.execute(
                select(DownloadRecord).where(DownloadRecord.id == shared_record.id)
            )
            shared_final = shared_result.scalar_one_or_none()
            if shared_final is not None:
                shared_final.status = "failed"
                shared_final.last_error = str(exc)
            record.status = "failed"
            record.last_error = str(exc)
            await db.commit()
            await db.refresh(record)
            return record

    record.status = "downloading"
    record.progress_bytes = 0
    record.last_error = None
    await db.commit()

    shared_final = await _wait_for_shared_download(db, shared_record.id)
    refreshed_result = await db.execute(
        select(DownloadRecord).where(DownloadRecord.id == record.id)
    )
    refreshed_record = refreshed_result.scalar_one_or_none()
    if refreshed_record is None:
        raise ValueError("Download record not found")

    if (
        shared_final is not None
        and shared_final.status == "completed"
        and _record_points_to_valid_file(shared_final)
    ):
        _sync_download_record_from_shared(refreshed_record, shared_final)
    elif shared_final is not None:
        refreshed_record.status = "failed"
        refreshed_record.last_error = (
            shared_final.last_error or "Shared download did not complete successfully"
        )
    else:
        refreshed_record.status = "failed"
        refreshed_record.last_error = "Shared download timed out"

    await db.commit()
    await db.refresh(refreshed_record)
    return refreshed_record


async def list_download_records(
    db: AsyncSession,
    user_id: str,
) -> List[DownloadRecordItem]:
    stmt = (
        select(DownloadRecord, SourceItem, ContentSource)
        .join(SourceItem, SourceItem.id == DownloadRecord.item_db_id)
        .join(ContentSource, ContentSource.id == DownloadRecord.source_db_id)
        .where(DownloadRecord.user_id == user_id)
        .where(DownloadRecord.status != "deleted")
        .order_by(DownloadRecord.updated_at.desc())
    )
    result = await db.execute(stmt)
    rows = result.all()
    changed = False
    for record, _, _ in rows:
        if _apply_fast_file_check(record):
            changed = True
    if changed:
        await db.commit()
        result = await db.execute(stmt)
        rows = result.all()
    return [
        _to_download_item(record, source.source_id, item)
        for record, item, source in rows
    ]


async def get_download_record(
    db: AsyncSession,
    user_id: str,
    download_id: int,
) -> DownloadRecordItem:
    stmt = (
        select(DownloadRecord, SourceItem, ContentSource)
        .join(SourceItem, SourceItem.id == DownloadRecord.item_db_id)
        .join(ContentSource, ContentSource.id == DownloadRecord.source_db_id)
        .where(DownloadRecord.id == download_id)
        .where(DownloadRecord.user_id == user_id)
    )
    result = await db.execute(stmt)
    row = result.first()
    if row is None:
        raise ValueError("Download record not found")
    record, item, source = row
    if _apply_fast_file_check(record):
        await db.commit()
        result = await db.execute(stmt)
        row = result.first()
        if row is None:
            raise ValueError("Download record not found")
        record, item, source = row
    return _to_download_item(record, source.source_id, item)


async def verify_download_record(
    db: AsyncSession,
    user_id: str,
    download_id: int,
    strict: bool = False,
) -> DownloadVerifyResponse:
    stmt = select(DownloadRecord).where(
        DownloadRecord.id == download_id,
        DownloadRecord.user_id == user_id,
    )
    result = await db.execute(stmt)
    record = result.scalar_one_or_none()
    if record is None:
        raise ValueError("Download record not found")

    if record.local_path:
        path = Path(record.local_path)
        if not path.exists():
            record.status = "missing"
            record.last_error = "Local file not found"
            await db.commit()
            return DownloadVerifyResponse(
                download_id=record.id,
                status=record.status,
                message="File missing.",
            )

        size = path.stat().st_size
        if record.total_bytes is not None and size != record.total_bytes:
            record.status = "missing"
            record.last_error = "File size mismatch"
            await db.commit()
            return DownloadVerifyResponse(
                download_id=record.id,
                status=record.status,
                message="File size mismatch.",
            )

        if strict and record.checksum:
            actual_checksum = _compute_sha256(path)
            if actual_checksum != record.checksum:
                record.status = "missing"
                record.last_error = "Checksum mismatch"
                await db.commit()
                return DownloadVerifyResponse(
                    download_id=record.id,
                    status=record.status,
                    message="Checksum mismatch.",
                )

    record.last_verified_at = utc_now()
    if record.status == "missing":
        record.status = "completed"
        record.last_error = None
    await db.commit()
    return DownloadVerifyResponse(
        download_id=record.id,
        status=record.status,
        message="Verification completed.",
    )


async def delete_download_record(
    db: AsyncSession,
    user_id: str,
    download_id: int,
) -> bool:
    stmt = select(DownloadRecord).where(
        DownloadRecord.id == download_id,
        DownloadRecord.user_id == user_id,
    )
    result = await db.execute(stmt)
    record = result.scalar_one_or_none()
    if record is None:
        return False
    record.status = "deleted"
    await db.commit()
    return True
