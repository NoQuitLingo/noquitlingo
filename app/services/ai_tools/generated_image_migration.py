"""Explicit offline conversion of retained generated-image BLOBs, never generation.

The private, capped inventory binds the source DB, target, optional attempt, every
row field and exact bytes. Only one image is staged, in bounded SQL/file chunks.
Chunk hashes are transient converter guards, NOT a durable delivery-map format.
Quiescence is the operator's assertion, not a distributed maintenance lock.
Failed journals remain terminal; a new reviewed attempt creates new operations.
"""

from __future__ import annotations

import asyncio
from dataclasses import asdict, dataclass, field
from datetime import datetime
import hashlib
import hmac
import json
from pathlib import Path
import re
from uuid import UUID

import anyio
from sqlalchemy import LargeBinary, String, case, cast, func, literal, select, update

from app.core.db import AsyncSessionFactory, open_async_session
from app.db.pragmas import begin_sqlite_write
from app.db.upsert import with_for_update_if_supported
from app.models.ai_tools.cache_orm import GeneratedImage as Image
from app.models.core.managed_storage_orm import ManagedObject, ManagedObjectPublication
from app.services.ai_tools.generated_image_preparation import (
    IMAGE_WORKSPACE_BYTES,
    MAX_IMAGE_BYTES,
    GeneratedImagePreparationError,
    validate_generated_image,
)
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import FileIdentity, ObjectReceipt, StorageError
from app.services.core.process_isolation import run_in_fresh_process
from app.services.core.storage_work import drain_task

_CHUNK = 64 * 1024
_INVENTORY_BYTES = 8 * 1024**2
_RECORD_BYTES = 256 * 1024
_DIGEST = re.compile(r"[0-9a-f]{64}")
# Refuse excessive/malformed history for explicit repair; never truncate it.
_LIMITS = {
    "id": 36,
    "word": 100,
    "context_hash": 64,
    "sentence": 8192,
    "image_prompt": 8192,
    "managed_object_id": 32,
    "mime_type": 20,
    "model": 50,
    "created_at": 64,
}
_CATEGORIES = frozenset({"invalid", "changed"})
_CODES = _CATEGORIES | {
    "generated_image_migration.invalid_page_size",
    "generated_image_migration.invalid_attempt_id",
    "generated_image_migration.invalid_arguments",
    "generated_image_migration.approval_required",
    "generated_image_migration.busy",
    "generated_image_migration.workspace_required",
    "generated_image_migration.inventory_too_large",
    "generated_image_migration.invalid_inventory",
    "generated_image_migration.inventory_changed",
    "generated_image_migration.source_changed",
    "generated_image_migration.publication_failed",
    "generated_image_migration.operation_failed",
    "generated_image_migration.database_not_initialized",
    "generated_image_migration.schema_upgrade_required",
}


class GeneratedImageMigrationError(ValueError):
    """Finite operator-safe codes, never SQL, payload, native or provider text."""

    def __init__(self, code: str):
        if code not in _CODES:
            raise ValueError("Unknown generated image migration error code")
        super().__init__(code)
        self.code = code


@dataclass
class MigrationCounts:
    candidates: int = 0
    verified: int = 0
    invalid: int = 0
    changed: int = 0
    migrated: int = 0
    failed: int = 0
    remaining: int = 0

    @property
    def blocked(self) -> bool:
        return bool(self.invalid + self.changed + self.failed)


@dataclass
class MigrationReport:
    fingerprint: str = ""
    counts: MigrationCounts = field(default_factory=MigrationCounts)
    complete: bool = False

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass(frozen=True, repr=False)
class LegacyImage:
    # id/created_at retain their exact SQL string projection, not rewritten values.
    id: str
    word: str
    context_hash: str
    sentence: str
    image_prompt: str
    managed_object_id: None
    mime_type: str
    model: str
    created_at: str
    byte_size: int


@dataclass(frozen=True, repr=False)
class LegacySnapshot:
    identity: FileIdentity
    chunks: tuple[str, ...]


def _canonical_uuid(value: str) -> bool:
    try:
        return str(UUID(value)) == value
    except (ValueError, AttributeError, TypeError):
        return False


def _within_limit(column, maximum: int, db):
    value = cast(column, String)
    allowed = func.length(value) <= maximum
    if db.get_bind().dialect.name == "sqlite":
        # SQLite length(TEXT) stops at NUL. Bound stored bytes BEFORE hydration.
        allowed &= func.length(cast(value, LargeBinary)) <= maximum * 4
    return allowed


def _is_blob(db):
    return (
        func.typeof(Image.image_data) == "blob"
        if db.get_bind().dialect.name == "sqlite"
        else literal(True)
    )


def _columns(db):
    fields = []
    for name, maximum in _LIMITS.items():
        column = getattr(Image, name)
        value = cast(column, String) if name in {"id", "created_at"} else column
        fields.append(
            case((_within_limit(column, maximum, db), value), else_=None).label(name)
        )
    return [
        *fields,
        func.length(Image.image_data).label("byte_size"),
        _is_blob(db).label("is_blob"),
    ]


def _metadata(row) -> LegacyImage:
    if row is None:
        raise GeneratedImageMigrationError("changed")
    for name, maximum in _LIMITS.items():
        value = getattr(row, name)
        if name == "managed_object_id":
            if value is not None:
                raise GeneratedImageMigrationError("changed")
        elif (
            not isinstance(value, str)
            or not 0 < len(value) <= maximum
            or "\x00" in value
        ):
            raise GeneratedImageMigrationError("invalid")
    try:
        key = UUID(row.id)
        datetime.fromisoformat(row.created_at)
    except (ValueError, TypeError):
        raise GeneratedImageMigrationError("invalid") from None
    if (
        row.id not in {str(key), key.hex}
        or row.mime_type not in {"image/png", "image/jpeg", "image/webp"}
        or not row.is_blob
        or type(row.byte_size) is not int
        or not 0 < row.byte_size <= MAX_IMAGE_BYTES
    ):
        raise GeneratedImageMigrationError("invalid")
    return LegacyImage(
        **{name: getattr(row, name) for name in _LIMITS}, byte_size=row.byte_size
    )


def _encode(value) -> bytes:
    payload = (
        json.dumps(
            value, separators=(",", ":"), ensure_ascii=True, allow_nan=False
        ).encode()
        + b"\n"
    )
    if len(payload) > _RECORD_BYTES:
        raise GeneratedImageMigrationError(
            "generated_image_migration.invalid_inventory"
        )
    return payload


def _append_inventory(path: Path, payload: bytes) -> None:
    with path.open("ab") as output:
        if output.tell() + len(payload) > _INVENTORY_BYTES:
            raise GeneratedImageMigrationError(
                "generated_image_migration.inventory_too_large"
            )
        for offset in range(0, len(payload), _CHUNK):
            output.write(payload[offset : offset + _CHUNK])


def _read_inventory(path: Path, offset: int):
    with path.open("rb") as source:
        source.seek(offset)
        line = source.readline(_RECORD_BYTES + 1)
        if not line:
            return None, source.tell()
        if len(line) > _RECORD_BYTES or not line.endswith(b"\n"):
            raise GeneratedImageMigrationError(
                "generated_image_migration.invalid_inventory"
            )
        try:
            image, snapshot = json.loads(line)
            record = (
                LegacyImage(**image),
                LegacySnapshot(
                    FileIdentity(**snapshot["identity"]), tuple(snapshot["chunks"])
                ),
            )
        except (ValueError, KeyError, TypeError):
            raise GeneratedImageMigrationError(
                "generated_image_migration.invalid_inventory"
            ) from None
        return record, source.tell()


def _write_chunk(output, chunk: bytes, digest) -> str:
    output.write(chunk)
    digest.update(chunk)
    return hashlib.sha256(chunk).hexdigest()


async def _finish(operation):
    """Shield/drain the whole SQL phase, including provisional checkout and exit."""
    with anyio.CancelScope(shield=True):
        task = asyncio.create_task(operation)
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            try:
                await drain_task(task)
            except Exception:
                pass
            raise


class GeneratedImageMigration:
    def __init__(
        self,
        files: ManagedFiles,
        session_factory: AsyncSessionFactory,
        *,
        page_size: int = 128,
        attempt_id: str | None = None,
        source_identity: str | None = None,
    ):
        if type(page_size) is not int or not 1 <= page_size <= 256:
            raise GeneratedImageMigrationError(
                "generated_image_migration.invalid_page_size"
            )
        if attempt_id is not None and not _canonical_uuid(attempt_id):
            raise GeneratedImageMigrationError(
                "generated_image_migration.invalid_attempt_id"
            )
        if source_identity is not None and (
            not isinstance(source_identity, str) or not 0 < len(source_identity) <= 4096
        ):
            raise GeneratedImageMigrationError(
                "generated_image_migration.invalid_arguments"
            )
        self._source_hash = (
            hashlib.sha256(source_identity.encode()).hexdigest()
            if source_identity is not None
            else None
        )
        self._attempt_id = attempt_id
        self.files, self._sessions = files, session_factory
        self.page_size = page_size
        self._running = False

    async def run(
        self,
        *,
        apply: bool = False,
        expected_fingerprint: str | None = None,
        acknowledge_offline: bool = False,
    ) -> MigrationReport:
        if apply and (
            not acknowledge_offline
            or not isinstance(expected_fingerprint, str)
            or not _DIGEST.fullmatch(expected_fingerprint)
        ):
            raise GeneratedImageMigrationError(
                "generated_image_migration.approval_required"
            )
        if not apply and (expected_fingerprint is not None or acknowledge_offline):
            raise GeneratedImageMigrationError(
                "generated_image_migration.invalid_arguments"
            )
        if self._running:
            raise GeneratedImageMigrationError("generated_image_migration.busy")
        self._running = True
        task = asyncio.create_task(self._run(apply, expected_fingerprint))
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            task.cancel()
            with anyio.CancelScope(shield=True):
                try:
                    await drain_task(task)
                except (asyncio.CancelledError, Exception):
                    pass
            raise
        except GeneratedImageMigrationError:
            raise
        except Exception:
            raise GeneratedImageMigrationError(
                "generated_image_migration.operation_failed"
            ) from None
        finally:
            self._running = False

    async def _source_identity(self) -> str:
        if self._source_hash is not None:
            return self._source_hash
        async with self._sessions() as db:
            bind = db.get_bind()
            url = getattr(bind, "engine", bind).url
            # Do not stringify a credentialed URL or include arbitrary query values.
            return hashlib.sha256(
                _encode((url.drivername, url.host, url.port, url.database))
            ).hexdigest()

    async def _bounds(self) -> tuple[str | None, int]:
        async with open_async_session(self._sessions) as db:
            count = await db.scalar(
                select(func.count())
                .select_from(Image)
                .where(Image.managed_object_id.is_(None))
            )
            upper = await db.scalar(
                select(
                    case(
                        (
                            _within_limit(Image.id, _LIMITS["id"], db),
                            cast(Image.id, String),
                        ),
                        else_=None,
                    )
                )
                .where(Image.managed_object_id.is_(None))
                .order_by(Image.id.desc())
                .limit(1)
            )
            if count:
                try:
                    UUID(upper)
                except (ValueError, TypeError, AttributeError):
                    raise GeneratedImageMigrationError(
                        "generated_image_migration.invalid_inventory"
                    ) from None
            return upper, count

    async def _page(self, after: str | None, upper: str) -> list:
        async with open_async_session(self._sessions) as db:
            statement = select(*_columns(db)).where(
                Image.id <= UUID(upper), Image.managed_object_id.is_(None)
            )
            if after is not None:
                statement = statement.where(Image.id > UUID(after))
            return list(
                (
                    await db.execute(statement.order_by(Image.id).limit(self.page_size))
                ).all()
            )

    async def _current(self, image: LegacyImage) -> None:
        async with open_async_session(self._sessions) as db:
            row = (
                await db.execute(
                    select(*_columns(db)).where(
                        Image.id == UUID(image.id), Image.managed_object_id.is_(None)
                    )
                )
            ).one_or_none()
            self._check_metadata(row, image)

    @staticmethod
    def _check_metadata(row, image):
        try:
            matches = _metadata(row) == image
        except GeneratedImageMigrationError:
            matches = False
        if not matches:
            raise GeneratedImageMigrationError(
                "generated_image_migration.source_changed"
            )

    @staticmethod
    async def _chunk(db, image: LegacyImage, offset: int, count: int) -> bytes:
        if not 0 < count <= _CHUNK or offset < 0 or offset + count > image.byte_size:
            raise GeneratedImageMigrationError(
                "generated_image_migration.invalid_inventory"
            )
        # CASE guards SQLite's dynamically typed legacy column BEFORE hydration.
        value = await db.scalar(
            select(
                case(
                    (
                        _is_blob(db)
                        & (func.length(Image.image_data) == image.byte_size)
                        & (func.length(Image.image_data) <= MAX_IMAGE_BYTES),
                        func.substr(Image.image_data, offset + 1, count),
                    ),
                    else_=None,
                )
            ).where(Image.id == UUID(image.id), Image.managed_object_id.is_(None))
        )
        if not isinstance(value, bytes) or len(value) != count:
            raise GeneratedImageMigrationError(
                "generated_image_migration.source_changed"
            )
        return value

    async def _read_chunk(self, image, offset, count):
        async with open_async_session(self._sessions) as db:
            return await self._chunk(db, image, offset, count)

    async def _snapshot(self, image: LegacyImage, workspace) -> LegacySnapshot:
        await _finish(self._current(image))
        path = workspace.root / "generated.image"
        digest, chunks = hashlib.sha256(), []
        async with self.files.work.resource(
            lambda: path.open("xb"), close=lambda output: output.close()
        ) as output:
            for offset in range(0, image.byte_size, _CHUNK):
                chunk = await _finish(
                    self._read_chunk(
                        image, offset, min(_CHUNK, image.byte_size - offset)
                    )
                )
                try:
                    chunks.append(
                        await self.files.work.run(_write_chunk, output, chunk, digest)
                    )
                finally:
                    chunk = None
        await _finish(self._current(image))
        identity = FileIdentity(image.byte_size, digest.hexdigest())
        try:
            prepared = await run_in_fresh_process(
                validate_generated_image,
                path,
                timeout_seconds=30,
                max_rss_bytes=768 * 1024**2,
                workspace=workspace,
            )
        except GeneratedImagePreparationError:
            raise GeneratedImageMigrationError("invalid") from None
        if prepared.identity != identity:
            raise GeneratedImageMigrationError("changed")
        if prepared.mime_type != image.mime_type:
            # Declared MIME is historical metadata, not permission to rewrite it.
            raise GeneratedImageMigrationError("invalid")
        return LegacySnapshot(identity, tuple(chunks))

    def _inventory_digest(self, source_hash: str):
        storage = self.files.storage
        destination = (
            (storage.local.location,)
            if storage.default == "local"
            else (storage.s3.config.endpoint_url, storage.s3.config.bucket)
        )
        return hashlib.sha256(
            _encode(
                (
                    "generated-image-migration-v1",
                    source_hash,
                    storage.default,
                    destination,
                    self._attempt_id,
                )
            )
        )

    async def _run(self, apply: bool, expected: str | None) -> MigrationReport:
        if self.files.workspaces is None:
            raise GeneratedImageMigrationError(
                "generated_image_migration.workspace_required"
            )
        report = MigrationReport()
        upper, _ = await _finish(self._bounds())
        digest = self._inventory_digest(await _finish(self._source_identity()))
        after = None
        async with self.files.workspaces.acquire(_INVENTORY_BYTES) as inventory:
            path = inventory.root / "inventory.jsonl"
            await self.files.work.run(_append_inventory, path, b"")
            while upper is not None and (
                rows := await _finish(self._page(after, upper))
            ):
                for row in rows:
                    report.counts.candidates += 1
                    try:
                        image = _metadata(row)
                        async with self.files.workspaces.acquire(
                            IMAGE_WORKSPACE_BYTES
                        ) as workspace:
                            snapshot = await self._snapshot(image, workspace)
                    except GeneratedImageMigrationError as exc:
                        category = (
                            "changed"
                            if exc.code == "generated_image_migration.source_changed"
                            else exc.code
                        )
                        if category not in _CATEGORIES:
                            raise
                        setattr(
                            report.counts,
                            category,
                            getattr(report.counts, category) + 1,
                        )
                        digest.update(_encode((tuple(row), category)))
                        continue
                    report.counts.verified += 1
                    line = _encode((asdict(image), asdict(snapshot)))
                    digest.update(line)
                    await self.files.work.run(_append_inventory, path, line)
                after = rows[-1].id
                if after is None:
                    raise GeneratedImageMigrationError(
                        "generated_image_migration.invalid_inventory"
                    )
            report.fingerprint = digest.hexdigest()
            _, report.counts.remaining = await _finish(self._bounds())
            if not apply:
                return report
            if not hmac.compare_digest(expected, report.fingerprint):
                raise GeneratedImageMigrationError(
                    "generated_image_migration.inventory_changed"
                )
            if report.counts.blocked:
                return report
            offset = 0
            while True:
                record, offset = await self.files.work.run(
                    _read_inventory, path, offset
                )
                if record is None:
                    break
                try:
                    await self._relocate(*record)
                except (GeneratedImageMigrationError, StorageError):
                    report.counts.failed += 1
                else:
                    report.counts.migrated += 1
            _, report.counts.remaining = await _finish(self._bounds())
            report.complete = not report.counts.blocked and report.counts.remaining == 0
            return report

    def _operation_key(self, image: LegacyImage, snapshot: LegacySnapshot) -> str:
        operation = (
            f"generated-image-migration:{UUID(image.id).hex}:{snapshot.identity.sha256}"
        )
        if self._attempt_id is not None:
            operation += f":{UUID(self._attempt_id).hex}"
        return operation

    async def _operation(self, operation: str):
        async with open_async_session(self._sessions) as db:
            row = (
                await db.execute(
                    select(
                        ManagedObjectPublication.object_id,
                        ManagedObjectPublication.state,
                        ManagedObject.state.label("object_state"),
                    )
                    .join(
                        ManagedObject,
                        ManagedObject.id == ManagedObjectPublication.object_id,
                    )
                    .where(ManagedObjectPublication.operation_key == operation)
                )
            ).one_or_none()
            return tuple(row) if row else None

    async def _abandon(self, operation: str) -> None:
        async with self._sessions() as db:
            if db.get_bind().dialect.name == "sqlite":
                await begin_sqlite_write(db)
            await self.files.abandon_publication(db, operation)
            await db.commit()

    async def _relocate(self, image: LegacyImage, snapshot: LegacySnapshot) -> None:
        operation = self._operation_key(image, snapshot)
        try:
            async with self.files.workspaces.acquire(
                IMAGE_WORKSPACE_BYTES
            ) as workspace:
                if await self._snapshot(image, workspace) != snapshot:
                    raise GeneratedImageMigrationError(
                        "generated_image_migration.source_changed"
                    )
                known = await _finish(self._operation(operation))
                if known:
                    object_id, state, object_state = known
                    if object_state in {"pending", "failed"}:
                        await self.files.reconcile(object_id)
                    if state == "failed":
                        raise GeneratedImageMigrationError(
                            "generated_image_migration.publication_failed"
                        )
                published = await self.files.publish(
                    workspace.root / "generated.image",
                    operation_key=operation,
                    content_type=image.mime_type,
                )
                if (published.receipt.size_bytes, published.receipt.sha256) != (
                    snapshot.identity.size_bytes,
                    snapshot.identity.sha256,
                ):
                    raise GeneratedImageMigrationError(
                        "generated_image_migration.source_changed"
                    )
                await _finish(
                    self._activate(image, snapshot, published.object_id, operation)
                )
        finally:
            # Never detach a typed reference: a failed commit response may have committed.
            # Native/provider work drains before workspace cleanup and this exact release.
            await _finish(self._abandon(operation))

    async def _activate(self, image, snapshot, object_id: str, operation: str) -> None:
        async with self._sessions() as db:
            if db.get_bind().dialect.name == "sqlite":
                await begin_sqlite_write(db)  # BEFORE any checkout/SELECT.
            row = (
                await db.execute(
                    with_for_update_if_supported(
                        select(*_columns(db)).where(
                            Image.id == UUID(image.id),
                            Image.managed_object_id.is_(None),
                        ),
                        db,
                    )
                )
            ).one_or_none()
            self._check_metadata(row, image)
            if (
                snapshot.identity.size_bytes != image.byte_size
                or len(snapshot.chunks) != (image.byte_size + _CHUNK - 1) // _CHUNK
            ):
                raise GeneratedImageMigrationError(
                    "generated_image_migration.invalid_inventory"
                )
            # Only SQL + bounded hashes under this row lock. Never file/native/provider IO.
            for index, approved in enumerate(snapshot.chunks):
                offset = index * _CHUNK
                chunk = await self._chunk(
                    db, image, offset, min(_CHUNK, image.byte_size - offset)
                )
                try:
                    if not hmac.compare_digest(
                        hashlib.sha256(chunk).hexdigest(), approved
                    ):
                        raise GeneratedImageMigrationError(
                            "generated_image_migration.source_changed"
                        )
                finally:
                    chunk = None
            obj = await db.scalar(
                with_for_update_if_supported(
                    select(ManagedObject)
                    .where(ManagedObject.id == object_id)
                    .execution_options(populate_existing=True),
                    db,
                )
            )
            expected = (snapshot.identity.size_bytes, snapshot.identity.sha256)
            if (
                obj is None
                or obj.state not in {"ready", "retired"}
                or (obj.size_bytes, obj.sha256) != expected
            ):
                raise GeneratedImageMigrationError(
                    "generated_image_migration.publication_failed"
                )
            receipt = ObjectReceipt.from_dict(obj.receipt_json)
            # Cross-domain equal-byte dedup must not rewrite/reject the image's MIME.
            if (receipt.size_bytes, receipt.sha256) != expected:
                raise GeneratedImageMigrationError(
                    "generated_image_migration.publication_failed"
                )
            publication = await db.get(ManagedObjectPublication, operation)
            if (
                publication is None
                or publication.object_id != object_id
                or publication.state not in {"ready", "released"}
                or publication.content_type != image.mime_type
            ):
                raise GeneratedImageMigrationError(
                    "generated_image_migration.publication_failed"
                )
            await self.files.attach(
                db,
                object_id,
                owner_kind="generated_image",
                owner_id=str(UUID(image.id)),
                role="image",
            )
            await db.execute(
                update(Image)
                .where(Image.id == UUID(image.id))
                .values(image_data=None, managed_object_id=object_id)
                .execution_options(synchronize_session=False)
            )
            await self.files.release_publication(db, operation)
            await db.commit()
