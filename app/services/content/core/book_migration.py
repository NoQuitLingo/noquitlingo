"""Offline, explicit retained-book relocation; never discovery or reindexing.

The private journal binds reviewed SQL/input/target identities. Existing managed
object intents own provider recovery; only exact operations from this run may be
reconciled. A failed run is terminal. Original files and learning are read-only.
EPUB/PDF/Comic/Audiobook use reviewed adapters; this is not a schema rollback.
"""

from __future__ import annotations

import asyncio
from contextlib import ExitStack, asynccontextmanager
from copy import deepcopy
from dataclasses import asdict
from datetime import datetime
from functools import partial
import hashlib
import json
import os
from pathlib import Path
import stat
from typing import Literal, Self
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import delete, select, update

from app.core.datetime_utils import utc_now
from app.core.db import open_async_session
from app.db.pragmas import begin_sqlite_write
from app.db.upsert import with_for_update_if_supported
from app.models.auth.user_orm import User
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.audiobook_orm import AudiobookPreparedTranscript
from app.models.content.audiobook_transcript_orm import AudiobookTranscriptSelection
from app.models.content.content_publication_orm import (
    ContentPublication,
    ContentPublicationResource,
    ContentPublicationUnit,
)
from app.models.content.content_publication_schemas import ContentPublicationSpec
from app.models.content.cover_variant_schemas import COVER_SOURCE_MAX_BYTES
from app.models.content.library_entry_orm import LibraryEntry
from app.models.core.managed_storage_orm import ManagedObject, ManagedObjectPublication
from app.services.content.audiobook.audiobook_import import (
    AUDIOBOOK_MANIFEST_MAX_BYTES,
    AUDIOBOOK_MANIFEST_NAME,
    publish_audiobook_candidate,
)
from app.services.content.audiobook.audiobook_relocation import (
    audiobook_relocation_inputs,
    build_audiobook_relocation_candidate,
)
from app.services.content.audiobook.audiobook_relocation_activation import (
    prepare_audiobook_controls,
    apply_audiobook_controls,
    activate_audiobook_controls,
    rollback_audiobook_controls,
)
from app.services.content.comic.comic_import import (
    COMIC_CANDIDATE_NAME,
    COMIC_DIRECTORY_MAX_BYTES,
    publish_comic_candidate,
)
from app.services.content.comic.comic_relocation import build_comic_relocation_candidate
from app.services.content.core.content_publications import (
    _fingerprint as publication_fingerprint,
    activate_content_publication,
    prepare_content_publication,
)
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.library_entries import include_verified_item
from app.services.content.core.reader_sql_snapshot import (
    discard_reader_failure_frames,
    read_reader_rows,
)
from app.services.content.reading.epub_import_publication import publish_epub_candidate
from app.services.content.reading.epub_import_builder import (
    INDEX_NAME,
    MAP_NAME,
    RESOURCE_NAME,
    MAX_INDEX_BYTES,
    MAX_RESOURCE_BYTES,
)
from app.services.content.reading.epub_relocation import build_epub_relocation_candidate
from app.services.content.reading.pdf_import import (
    PDF_MANIFEST_NAME,
    PDF_MANIFEST_MAX_BYTES,
    build_pdf_import_candidate,
    publish_pdf_candidate,
)
from app.services.content.upload.bulk_import import input_path
from app.services.content.upload.reading_preparation import READING_PREPARATION_BYTES
from app.services.core.managed_storage import FileIdentity, ObjectReceipt, fingerprint
from app.services.core.process_isolation import run_in_fresh_process
from app.services.core.storage_work import drain_task

_MAX_JOURNAL = 16 * 1024 * 1024
_JSON_FIELDS = {
    "item": {"detail_json", "resources_json", "capabilities_json"},
    "units": {"detail_json", "capabilities_json"},
    "source": {"detail_json"},
    "entries": set(),
    "transcripts": set(),
    "selections": set(),
}


class BookMigrationError(ValueError):
    def __init__(self, code: str):
        self.code = "book_migration." + code
        super().__init__(self.code)


class RetainedBook(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    kind: Literal["epub", "pdf", "comic", "audiobook"]
    item_id: int = Field(gt=0)
    original: str | None = Field(default=None, min_length=1, max_length=4096)
    render: str | None = Field(default=None, min_length=1, max_length=4096)
    canonical: str | None = Field(default=None, min_length=1, max_length=4096)
    page_map: str | None = Field(default=None, min_length=1, max_length=4096)
    audio_map: str | None = Field(default=None, min_length=1, max_length=4096)
    cover: str | None = Field(default=None, min_length=1, max_length=4096)

    @model_validator(mode="after")
    def inputs(self) -> Self:
        if self.cover is not None and self.kind not in {"epub", "pdf"}:
            raise ValueError("only Reading supports a standalone cover")
        if self.kind == "audiobook":
            if self.audio_map is None or any(
                value is not None
                for value in (self.original, self.render, self.canonical, self.page_map)
            ):
                raise ValueError("only a reviewed component map is used for Audiobook")
            return self
        if self.original is None or self.audio_map is not None:
            raise ValueError("original required; only Audiobook uses a component map")
        if self.kind == "epub":
            if (
                self.render is None
                or self.canonical is None
                or self.page_map is not None
            ):
                raise ValueError("retained render and canonical required")
        elif self.render is not None or self.canonical is not None:
            raise ValueError("only EPUB has render and canonical inputs")
        elif (self.kind == "comic") != (self.page_map is not None):
            raise ValueError("only Comic requires a retained page map")
        return self


class BookMigrationManifest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    version: Literal[1]
    owner_id: int = Field(gt=0)
    items: list[RetainedBook] = Field(min_length=1, max_length=256)

    @model_validator(mode="after")
    def unique(self) -> Self:
        if len({item.item_id for item in self.items}) != len(self.items):
            raise ValueError("duplicate item")
        return self


def _encode(value) -> bytes:
    return json.dumps(
        value,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=True,
        allow_nan=False,
    ).encode("ascii")


def _digest(value) -> str:
    return hashlib.sha256(_encode(value)).hexdigest()


def _scalar(value):
    return value.isoformat() if isinstance(value, datetime) else value


def _root(path: Path) -> Path:
    path = Path(os.path.abspath(path))
    for part in (*reversed(path.parents), path):
        info = part.lstat()
        if (
            not stat.S_ISDIR(info.st_mode)
            or getattr(info, "st_file_attributes", 0) & 0x400
        ):
            raise BookMigrationError("unsafe_source")
    return path


def _inputs(
    root: Path, item: RetainedBook, maximum_map_bytes=AUDIOBOOK_MANIFEST_MAX_BYTES
) -> dict:
    root = _root(root)
    if item.kind == "audiobook":
        return audiobook_relocation_inputs(
            root, input_path(root, item.audio_map), maximum_map_bytes=maximum_map_bytes
        )
    result = {}
    roles = {
        "epub": ("original", "render", "canonical"),
        "pdf": ("original",),
        "comic": ("original", "page_map"),
    }[item.kind]
    if item.cover is not None:
        roles += ("cover",)
    for role in roles:
        path = input_path(root, getattr(item, role))
        before = path.stat()
        if role == "cover" and not 0 < before.st_size <= COVER_SOURCE_MAX_BYTES:
            raise BookMigrationError("invalid_cover")
        if before.st_nlink != 1:
            raise BookMigrationError("unsafe_source")
        identity = fingerprint(path)
        after = input_path(root, getattr(item, role)).stat()
        if (before.st_dev, before.st_ino, before.st_mtime_ns, before.st_ctime_ns) != (
            after.st_dev,
            after.st_ino,
            after.st_mtime_ns,
            after.st_ctime_ns,
        ):
            raise BookMigrationError("source_changed")
        result[role] = asdict(identity)
    return result


def _metadata_charge(output: Path, kind: str) -> int:
    measured = 0
    names = (
        (
            (INDEX_NAME, MAX_INDEX_BYTES),
            (MAP_NAME, MAX_RESOURCE_BYTES),
            (RESOURCE_NAME, MAX_RESOURCE_BYTES),
        )
        if kind == "epub"
        else (
            ((PDF_MANIFEST_NAME, PDF_MANIFEST_MAX_BYTES),)
            if kind == "pdf"
            else ((AUDIOBOOK_MANIFEST_NAME, AUDIOBOOK_MANIFEST_MAX_BYTES),)
            if kind == "audiobook"
            else ((COMIC_CANDIDATE_NAME, COMIC_DIRECTORY_MAX_BYTES),)
        )
    )
    for name, maximum in names:
        size = (output / name).stat().st_size
        if not 0 < size <= maximum:
            raise BookMigrationError("invalid_candidate")
        measured += size
    return measured * 32 + 256 * 1024


def _target(files) -> dict:
    storage = files.storage
    if storage.default == "local":
        return {"backend": "local", "location": storage.local.location, "bucket": ""}
    return {
        "backend": "s3",
        "location": storage.s3.config.endpoint_url,
        "bucket": storage.s3.config.bucket,
        "region": storage.s3.config.region,
    }


def _decoded(rows, key):
    return [
        {
            name: json.loads(value)
            if name in _JSON_FIELDS[key] and value is not None
            else value
            for name, value in row.items()
        }
        for row in rows
    ]


def _shape(before, inputs, kind):
    item = _decoded(before["item"], "item")[0]
    source = _decoded(before["source"], "source")[0]
    detail = item["detail_json"] or {}
    if kind == "audiobook":
        if (
            source["source_id"] != "builtin:audiobook:local"
            or source["source_type"] != "audiobook"
            or source["status"] != "active"
            or item["item_type"] != "audiobook_book"
            or item["status"] not in {"active", "inactive"}
            or detail.get("index_status") != "indexed"
            or detail.get("storage_mode") not in (None, "")
            or detail.get("book_id") != item["item_id"]
        ):
            raise BookMigrationError("unsupported_inventory")
        entries = [
            row
            for row in _decoded(before["units"], "units")
            if row["source_type"] == "audiobook"
            and (row["status"] == "active" or item["status"] == "inactive")
        ]
        if not entries or len({row["unit_index"] for row in entries}) != len(entries):
            raise BookMigrationError("unsupported_inventory")
        return item, entries, "retained-audiobook"
    comic = kind == "comic"
    source_type = "visual-reading" if comic else "reading"
    revision = detail.get("document_revision") if comic else item["checksum"]
    if (
        source["source_id"] != f"builtin:{source_type}:local"
        or source["source_type"] != source_type
        or source["status"] != "active"
        or item["item_type"] != ("comic_book" if comic else "book")
        or item["status"] not in {"active", "inactive"}
        or detail.get("format" if comic else "source_format")
        not in {
            "epub": {"epub", "mobi", "azw", "azw3"},
            "pdf": {"pdf"},
            "comic": {"cbz", "zip", "cbr", "rar", "epub"},
        }[kind]
        or detail.get("storage_mode") == "managed"
        or (not comic and not detail.get("local_book_id"))
        or (kind == "epub" and not item["active_epub_artifact_key"])
        or revision != "sha256:" + inputs["original"]["sha256"]
        or (comic and item["checksum"] not in (None, revision))
    ):
        raise BookMigrationError("unsupported_inventory")
    # Preserve inactive historical units, but only current-version members belong
    # to the active delivery map. No row is rewritten or reactivated.
    units = _decoded(before["units"], "units")
    entries = [
        {
            key: value
            for key, value in row.items()
            if key not in {"id", "source_item_id", "created_at", "updated_at"}
        }
        for row in units
        if row["source_type"] == kind
        and (row["detail_json"] or {}).get(
            "artifact_key" if kind == "epub" else "document_revision"
        )
        == (item["active_epub_artifact_key"] if kind == "epub" else revision)
        and (row["status"] == "active" or item["status"] == "inactive")
    ]
    if kind in {"pdf", "comic"} and (
        detail.get("index_status") != "indexed"
        or (
            kind == "pdf"
            and (
                detail.get("indexed_pdf_item_id") != item["item_id"]
                or detail.get("indexed_pdf_revision") != revision
            )
        )
        or len(entries) != 1
        or entries[0]["unit_index"] != 0
        or entries[0]["source_id"] != f"{kind}:{item['item_id']}:0"
        or entries[0]["progress_unit"] != "page"
        or type(entries[0]["progress_total"]) is not int
        or entries[0]["progress_total"] <= 0
        or entries[0]["detail_json"].get("page_count") != entries[0]["progress_total"]
        or detail.get("page_count") != entries[0]["progress_total"]
    ):
        raise BookMigrationError("unsupported_inventory")
    filename = (detail.get("epub_filename") if kind == "epub" else None) or detail.get(
        "filename"
    )
    if not entries or not isinstance(filename, str) or not filename:
        raise BookMigrationError("unsupported_inventory")
    return item, entries, filename


def _expected_after(record, owner_id, instant):
    result = deepcopy(record["before"])
    item = _decoded(result["item"], "item")[0]
    if item["status"] == "active":
        if "audiobook" in record:
            result = apply_audiobook_controls(result, record["audiobook"])
            item = _decoded(result["item"], "item")[0]
        detail = {**item["detail_json"], "storage_mode": "managed"}
        # SQL JSON encoders may choose different whitespace. Snapshots normalize
        # only these JSON strings, preserving every actual JSON value/type.
        result["item"][0]["detail_json"] = _encode(detail).decode()
        owner = next(
            (e for e in result["entries"] if e["user_id"] == str(owner_id)), None
        )
        if owner is None:
            result["entries"].append(
                {
                    "user_id": str(owner_id),
                    "source_item_id": item["id"],
                    "status": "active",
                    "created_at": instant,
                    "updated_at": instant,
                    "removed_at": None,
                }
            )
            result["entries"].sort(key=lambda row: row["user_id"])
        elif owner["status"] != "active":
            raise BookMigrationError("owner_withdrawn")
    return result


class BookMigration:
    """One offline run; durable journal is private data, public reports are counts."""

    def __init__(self, files, sessions):
        self.files, self.sessions = files, sessions

    async def _owner(self, db, owner):
        if (
            await db.scalar(
                select(User.id).where(
                    User.id == owner,
                    User.is_active.is_(True),
                    User.deleted_at.is_(None),
                )
            )
            is None
        ):
            raise BookMigrationError("owner_unavailable")

    async def _snapshot(self, db, item_id, owners):
        item = SourceItem.__table__
        statements = {
            # The catalog is derived from detail_json; it changes automatically
            # when storage_mode changes and is not an independent journal control.
            "item": select(
                *(c for c in item.c if c.name != "catalog_metadata_json")
            ).where(item.c.id == item_id),
            "source": select(ContentSource.__table__).where(
                ContentSource.id
                == select(SourceItem.source_db_id)
                .where(SourceItem.id == item_id)
                .scalar_subquery()
            ),
            "units": select(SourceItemUnit.__table__)
            .where(SourceItemUnit.source_item_id == item_id)
            .order_by(SourceItemUnit.id),
            "entries": select(LibraryEntry.__table__)
            .where(LibraryEntry.source_item_id == item_id)
            .order_by(LibraryEntry.user_id),
        }
        result = {}

        async def collect(key, statement):
            columns = list(statement.selected_columns.keys())
            raw = await read_reader_rows(
                db,
                statement,
                read_cache=self.files.read_cache,
                owners=owners,
                json_columns=[
                    i for i, name in enumerate(columns) if name in _JSON_FIELDS[key]
                ],
            )
            result[key] = [
                dict(zip(columns, map(_scalar, row), strict=True)) for row in raw.rows
            ]
            result[key].sort(
                key=lambda row: (
                    (row["user_id"], row["track_id"], row["source_revision"])
                    if key == "selections"
                    else row["user_id"]
                    if key == "entries"
                    else row["id"]
                )
            )

        for key, statement in statements.items():
            await collect(key, statement)
        if len(result["item"]) != 1 or len(result["source"]) != 1:
            raise BookMigrationError("item_unavailable")
        if result["item"][0]["item_type"] == "audiobook_book":
            book = result["item"][0]["item_id"]
            await collect(
                "transcripts",
                select(AudiobookPreparedTranscript.__table__)
                .where(AudiobookPreparedTranscript.book_id == book)
                .order_by(AudiobookPreparedTranscript.id),
            )
            await collect(
                "selections",
                select(AudiobookTranscriptSelection.__table__)
                .where(AudiobookTranscriptSelection.book_id == book)
                .order_by(
                    AudiobookTranscriptSelection.user_id,
                    AudiobookTranscriptSelection.track_id,
                    AudiobookTranscriptSelection.source_revision,
                ),
            )
        # Small, admitted SQL controls only: no provider, file, worker or parser
        # wait under the short SQL transaction. Decode no content bodies.
        for key, rows in result.items():
            for row in rows:
                for name in _JSON_FIELDS[key]:
                    if row[name] is not None:
                        row[name] = _encode(json.loads(row[name])).decode()
        return result

    async def _locked(self, db, item_id):
        if db.get_bind().dialect.name == "sqlite":
            await begin_sqlite_write(db)
        await db.execute(
            with_for_update_if_supported(
                select(SourceItem.id).where(SourceItem.id == item_id),
                db,
            )
        )

    async def _journal_call(self, journal, method, *args):
        return await self.files.work.run(getattr(journal, method), *args)

    async def _input_snapshot(self, root, selected, owners=None):
        if selected.kind != "audiobook":
            return await self.files.work.run(_inputs, root, selected)
        path = await self.files.work.run(input_path, root, selected.audio_map)
        size = await self.files.work.run(lambda: path.stat().st_size)
        if not 0 < size <= AUDIOBOOK_MANIFEST_MAX_BYTES:
            raise BookMigrationError("invalid_candidate")
        # Inventory retains its small receipt graph through the journal write.
        # During apply the outer admitted journal already owns that graph; this
        # temporary extra lane covers decoding the reviewed map in the worker.
        with ExitStack() as transient:
            (owners if owners is not None else transient).enter_context(
                self.files.read_cache.reserve(size * 32 + 256 * 1024)
            )
            return await self.files.work.run(_inputs, root, selected, size)

    async def inventory(self, root, manifest, journal):
        """Create a dry-run receipt only; no provider calls, grants or DB writes."""
        if await self.files.work.run((journal.root / "state.json").exists):
            raise BookMigrationError("journal_not_empty")
        root = await self.files.work.run(_root, root)
        state = {
            "version": 1,
            "run_id": uuid4().hex,
            "root": str(root),
            "manifest": manifest.model_dump(mode="json"),
            "target": _target(self.files),
            "instant": utc_now().isoformat(),
            "items": [],
        }
        with ExitStack() as owners:
            for selected in manifest.items:
                inputs = await self._input_snapshot(root, selected, owners)
                async with open_async_session(self.sessions) as db:
                    await self._owner(db, manifest.owner_id)
                    before = await self._snapshot(db, selected.item_id, owners)
                    if await db.scalar(
                        select(ContentPublication.id)
                        .where(
                            ContentPublication.source_item_id == selected.item_id,
                            True
                            if selected.kind == "audiobook"
                            else ContentPublication.state.in_(("active", "prepared")),
                        )
                        .limit(1)
                    ):
                        raise BookMigrationError("already_managed")
                _shape(before, inputs, selected.kind)
                record = {"before": before, "inputs": inputs, "phase": "reviewed"}
                # Validate explicit owner choice without reviving a removed entry.
                _expected_after(record, manifest.owner_id, state["instant"])
                state["items"].append(record)
            state["fingerprint"] = _digest(state)
            await self._journal_call(journal, "write", state)
        return self.report(state)

    @staticmethod
    def report(state):
        phases = [row["phase"] for row in state["items"]]
        return {
            "fingerprint": state["fingerprint"],
            "items": len(phases),
            "completed": phases.count("completed"),
            "retained_inactive": sum(
                row["phase"] == "completed"
                and row["before"]["item"][0]["status"] == "inactive"
                for row in state["items"]
            ),
            "rolled_back": phases.count("rolled_back"),
            "failed": phases.count("failed"),
            "complete": all(phase == "completed" for phase in phases),
        }

    async def run(
        self, journal, *, expected_fingerprint, acknowledge_offline, rollback=False
    ):
        if not acknowledge_offline:
            raise BookMigrationError("offline_approval_required")
        task = asyncio.create_task(self._run(journal, expected_fingerprint, rollback))
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            # Drain an issued item/commit/journal write before releasing the lock
            # or workspace; never start a new item after cancellation.
            task.cancel()
            try:
                await drain_task(task)
            except (Exception, asyncio.CancelledError):
                pass
            raise

    async def _run(self, journal, expected, rollback):
        size = await self.files.work.run(
            lambda: (journal.root / "state.json").stat().st_size
        )
        if not 0 < size <= _MAX_JOURNAL:
            raise BookMigrationError("invalid_journal")
        # Journal before/after copies, JSON decoding and detached candidate maps
        # share the same admitted memory budget, not a per-run unbounded cache.
        with ExitStack() as memory:
            memory.enter_context(self.files.read_cache.reserve(size * 64 + 1024 * 1024))
            try:
                return await self._run_admitted(journal, expected, rollback, memory)
            except BaseException as exc:
                discard_reader_failure_frames(exc)
                raise

    async def _run_admitted(self, journal, expected, rollback, memory):
        state = await self._journal_call(journal, "read")
        if not isinstance(state, dict) or state.get("version") != 1:
            raise BookMigrationError("invalid_journal")
        # Reconstruct the immutable reviewed identity, not mutable progress fields.
        reviewed = {
            key: state[key]
            for key in ("version", "run_id", "root", "manifest", "target", "instant")
        }
        reviewed["items"] = [
            {"before": row["before"], "inputs": row["inputs"], "phase": "reviewed"}
            for row in state["items"]
        ]
        if _digest(reviewed) != expected or state.get("fingerprint") != expected:
            raise BookMigrationError("inventory_changed")
        if state["target"] != _target(self.files):
            raise BookMigrationError("target_changed")
        manifest = BookMigrationManifest.model_validate(state["manifest"])
        if len(manifest.items) != len(state["items"]):
            raise BookMigrationError("invalid_journal")
        root = Path(state["root"])
        positions = (
            range(len(manifest.items) - 1, -1, -1)
            if rollback
            else range(len(manifest.items))
        )
        for position in positions:
            selected, row = manifest.items[position], state["items"][position]
            operation = f"book-migration:{state['run_id']}:{selected.item_id}"
            if row.get("phase") not in {
                "reviewed",
                "preparing",
                "prepared",
                "completed",
                "failed",
                "rolling_back",
                "rolled_back",
            }:
                raise BookMigrationError("invalid_journal")
            if row["phase"] == "rolling_back" and not rollback:
                raise BookMigrationError("rollback_incomplete")
            if row["phase"] == "failed" and not rollback:
                raise BookMigrationError("attempt_failed")
            if row["phase"] == "rolled_back":
                if rollback:
                    continue
                raise BookMigrationError("attempt_rolled_back")
            if await self._input_snapshot(root, selected) != row["inputs"]:
                raise BookMigrationError("source_changed")
            # One admitted item is shielded, including SQL commit and durable
            # progress. Cancellation stops only after this exact item drains.
            task = asyncio.create_task(
                self._item(
                    journal,
                    state,
                    position,
                    selected,
                    operation,
                    rollback,
                    memory,
                )
            )
            try:
                await asyncio.shield(task)
            except asyncio.CancelledError:
                await drain_task(task)
                raise
        return self.report(state)

    async def _controls(self, state, selected, record, operation):
        with ExitStack() as owners:
            async with open_async_session(self.sessions) as db:
                await self._owner(db, state["manifest"]["owner_id"])
                current = await self._snapshot(db, selected.item_id, owners)
                publication = await db.scalar(
                    select(ContentPublication).where(
                        ContentPublication.operation_key == operation,
                    )
                )
                info = (
                    None
                    if publication is None
                    else {
                        "id": publication.id,
                        "fingerprint": publication.fingerprint,
                        "state": publication.state,
                        "item_id": publication.source_item_id,
                    }
                )
                foreign = await db.scalar(
                    select(ContentPublication.id)
                    .where(
                        ContentPublication.source_item_id == selected.item_id,
                        True
                        if selected.kind == "audiobook"
                        else ContentPublication.state.in_(("active", "prepared")),
                        ContentPublication.operation_key != operation,
                    )
                    .limit(1)
                )
            if foreign:
                raise BookMigrationError("publication_changed")
            return _digest(current), info

    async def _item(
        self, journal, state, position, selected, operation, rollback, memory
    ):
        row = state["items"][position]
        after = _expected_after(row, state["manifest"]["owner_id"], state["instant"])
        current, publication = await self._controls(state, selected, row, operation)
        if rollback:
            await self._rollback(
                journal, state, row, selected, operation, current, publication, after
            )
            return
        if publication is not None:
            self._matching_publication(row, selected, publication)
            if current != _digest(after):
                raise BookMigrationError("database_changed")
            await self._verify_targets(row)
            row["phase"] = "completed"
            await self._journal_call(journal, "write", state)
            return
        if current != _digest(row["before"]) or row["phase"] == "completed":
            raise BookMigrationError("database_changed")
        if self.files.workspaces is None:
            raise BookMigrationError("workspace_required")
        try:
            await self._reconcile(operation, selected.kind)
            root = Path(state["root"])
            row["phase"] = "preparing"
            await self._journal_call(journal, "write", state)
            async with self.files.workspaces.acquire(
                AUDIOBOOK_MANIFEST_MAX_BYTES
                if selected.kind == "audiobook"
                else READING_PREPARATION_BYTES
            ) as workspace:
                async with self._candidate(
                    root, selected, row, operation, workspace, memory
                ) as candidate:
                    if await self._input_snapshot(root, selected) != row["inputs"]:
                        raise BookMigrationError("source_changed")
                    if (
                        selected.kind == "audiobook"
                        and row["before"]["item"][0]["status"] == "active"
                    ):
                        row["audiobook"] = await self.files.work.run(
                            prepare_audiobook_controls,
                            row["before"],
                            candidate,
                            run_id=state["run_id"],
                            instant=state["instant"],
                        )
                    row["spec"] = candidate.spec.model_dump(mode="json")
                    row["receipts"] = await self._receipts(candidate.spec)
                    row["phase"] = "prepared"
                    await self._journal_call(journal, "write", state)
                    await self._activate(
                        state, row, selected, operation, candidate.spec
                    )
                    row["phase"] = "completed"
                    await self._journal_call(journal, "write", state)
        except Exception:
            # A failed post-commit journal write is recoverable from the exact
            # prepared spec and DB operation, not a reason to label commit failed.
            current, publication = await self._controls(state, selected, row, operation)
            if publication is None:
                row["phase"] = "failed"
                row["failure"] = "book_migration.item_failed"
                await self._journal_call(journal, "write", state)
            raise

    @asynccontextmanager
    async def _candidate(self, root, selected, row, operation, workspace, memory):
        item, entries, filename = _shape(row["before"], row["inputs"], selected.kind)
        original = (
            await self.files.work.run(input_path, root, selected.original)
            if selected.kind != "audiobook"
            else None
        )
        output = workspace.root / "candidate"
        cover_path = (
            await self.files.work.run(input_path, root, selected.cover)
            if selected.cover is not None
            else None
        )
        if selected.kind == "epub":
            render = await self.files.work.run(input_path, root, selected.render)
            canonical = await self.files.work.run(input_path, root, selected.canonical)
            await run_in_fresh_process(
                partial(
                    build_epub_relocation_candidate,
                    artifact_key=item["active_epub_artifact_key"],
                    filename=filename,
                    entries=tuple(entries),
                    parse_quality_status=(item["detail_json"] or {}).get(
                        "parse_quality_status"
                    ),
                    parse_report=(item["detail_json"] or {}).get("parse_report") or {},
                    cover_path=cover_path,
                ),
                canonical,
                render,
                output,
                workspace=workspace,
                timeout_seconds=600,
                max_rss_bytes=1024 * 1024 * 1024,
            )
            media = {
                "epub": "application/epub+zip",
                "mobi": "application/x-mobipocket-ebook",
                "azw": "application/vnd.amazon.ebook",
                "azw3": "application/vnd.amazon.ebook",
            }[item["detail_json"]["source_format"]]
            scope = publish_epub_candidate(
                self.files,
                self.sessions,
                operation_key=operation,
                original_path=original,
                original_identity=FileIdentity(**row["inputs"]["original"]),
                original_media_type=media,
                render_path=render,
                output_dir=output,
            )
        elif selected.kind == "pdf":
            summary = await run_in_fresh_process(
                partial(
                    build_pdf_import_candidate,
                    item_id=item["item_id"],
                    filename=filename,
                    title=entries[0]["title"],
                    cover_path=cover_path,
                ),
                original,
                output,
                workspace=workspace,
                timeout_seconds=600,
                max_rss_bytes=1024 * 1024 * 1024,
            )
            if (
                summary.revision != item["checksum"]
                or summary.page_count != entries[0]["progress_total"]
            ):
                raise BookMigrationError("page_identity_changed")
            scope = publish_pdf_candidate(
                self.files,
                self.sessions,
                operation_key=operation,
                source=original,
                output_dir=output,
                summary=summary,
            )
        elif selected.kind == "audiobook":
            map_path = await self.files.work.run(input_path, root, selected.audio_map)
            summary = await run_in_fresh_process(
                partial(
                    build_audiobook_relocation_candidate,
                    book_id=item["item_id"],
                    source_revision=item["checksum"],
                    title=item["title"],
                    entries=tuple(entries),
                ),
                root,
                map_path,
                output,
                workspace=workspace,
                timeout_seconds=600,
                max_rss_bytes=1024 * 1024 * 1024,
            )
            scope = publish_audiobook_candidate(
                self.files,
                self.sessions,
                operation_key=operation,
                work_dir=output,
                summary=summary,
                source_root=root,
                component_paths={
                    key: receipt["path"]
                    for key, receipt in row["inputs"]["components"].items()
                },
            )
        else:
            page_map = await self.files.work.run(input_path, root, selected.page_map)
            detail = item["detail_json"]
            summary = await run_in_fresh_process(
                partial(
                    build_comic_relocation_candidate,
                    item_id=item["item_id"],
                    filename=filename,
                    title=entries[0]["title"],
                    revision=detail["document_revision"],
                    page_count=entries[0]["progress_total"],
                    cover_asset_path=detail.get("cover_asset_path"),
                    comic_metadata=detail.get("metadata") or {},
                ),
                original,
                page_map,
                output,
                workspace=workspace,
                timeout_seconds=600,
                max_rss_bytes=1024 * 1024 * 1024,
            )
            scope = publish_comic_candidate(
                self.files,
                self.sessions,
                operation_key=operation,
                source=original,
                output_dir=output,
                summary=summary,
            )
        charge = await self.files.work.run(_metadata_charge, output, selected.kind)
        memory.enter_context(self.files.read_cache.reserve(charge))
        async with scope as candidate:
            if {(unit.source_id, unit.unit_index) for unit in candidate.spec.units} != {
                (entry["source_id"], entry["unit_index"]) for entry in entries
            }:
                raise BookMigrationError("unit_identity_changed")
            yield candidate

    async def _reconcile(self, operation, kind):
        prefix = f"{kind}-import:{operation}:"
        async with open_async_session(self.sessions) as db:
            rows = list(
                await db.execute(
                    select(
                        ManagedObjectPublication.object_id,
                        ManagedObjectPublication.state,
                    ).where(ManagedObjectPublication.operation_key.startswith(prefix))
                )
            )
        # Exact immutable operation prefix, never reconcile another upload/run.
        if any(state == "failed" for _, state in rows):
            raise BookMigrationError("attempt_failed")
        for object_id in sorted({oid for oid, status in rows if status == "pending"}):
            await self.files.reconcile(object_id)

    async def _abandon(self, operation, kind):
        async with self.sessions() as db:
            if db.get_bind().dialect.name == "sqlite":
                await begin_sqlite_write(db)
            keys = list(
                await db.scalars(
                    select(ManagedObjectPublication.operation_key)
                    .where(
                        ManagedObjectPublication.operation_key.startswith(
                            f"{kind}-import:{operation}:"
                        ),
                    )
                    .order_by(
                        ManagedObjectPublication.object_id,
                        ManagedObjectPublication.operation_key,
                    )
                )
            )
            for key in keys:
                await self.files.abandon_publication(db, key)
            await db.commit()

    async def _receipts(self, spec):
        async with open_async_session(self.sessions) as db:
            rows = await db.execute(
                select(ManagedObject.id, ManagedObject.receipt_json)
                .where(
                    ManagedObject.id.in_(
                        {resource.object_id for resource in spec.resources}
                    )
                )
                .order_by(ManagedObject.id)
            )
            result = {oid: receipt for oid, receipt in rows}
        if len(result) != len({r.object_id for r in spec.resources}) or any(
            not r for r in result.values()
        ):
            raise BookMigrationError("incomplete_publication")
        return result

    async def _verify_targets(self, row):
        spec = ContentPublicationSpec.model_validate_json(_encode(row["spec"]))
        current = await self._receipts(spec)
        if current != row["receipts"]:
            raise BookMigrationError("receipt_changed")
        for value in current.values():
            await self.files.work.run(
                self.files.storage.verify, ObjectReceipt.from_dict(value)
            )

    def _matching_publication(self, row, selected, publication, *, retired=False):
        spec = ContentPublicationSpec.model_validate_json(_encode(row.get("spec")))
        expected_state = (
            "retired"
            if retired
            else (
                "active"
                if row["before"]["item"][0]["status"] == "active"
                else "prepared"
            )
        )
        if (
            publication["item_id"] != selected.item_id
            or publication["fingerprint"]
            != publication_fingerprint(selected.item_id, spec)
            or publication["state"] != expected_state
        ):
            raise BookMigrationError("publication_changed")

    async def _activate(self, state, row, selected, operation, spec):
        with ExitStack() as owners:
            async with self.sessions() as db:
                await self._locked(db, selected.item_id)
                await self._owner(db, state["manifest"]["owner_id"])
                if await self._snapshot(db, selected.item_id, owners) != row["before"]:
                    raise BookMigrationError("database_changed")
                if await db.scalar(
                    select(ContentPublication.id)
                    .where(
                        ContentPublication.source_item_id == selected.item_id,
                        True
                        if selected.kind == "audiobook"
                        else ContentPublication.state.in_(("active", "prepared")),
                    )
                    .limit(1)
                ):
                    raise BookMigrationError("publication_changed")
                publication = await prepare_content_publication(
                    db,
                    item_id=selected.item_id,
                    operation_key=operation,
                    spec=spec,
                )
                if row["before"]["item"][0]["status"] == "active":
                    if selected.kind == "audiobook":
                        await activate_audiobook_controls(
                            db, row["before"], row["audiobook"]
                        )
                    await include_verified_item(
                        db,
                        user_id=str(state["manifest"]["owner_id"]),
                        item_id=selected.item_id,
                        now=datetime.fromisoformat(state["instant"]),
                    )
                    await activate_content_publication(
                        db,
                        item_id=selected.item_id,
                        publication_id=publication,
                        user_id=None,
                    )
                    item = await get_source_item_content(db, selected.item_id)
                    await db.execute(
                        update(SourceItem)
                        .where(SourceItem.id == selected.item_id)
                        .values(
                            detail_json={**item.detail_json, "storage_mode": "managed"},
                            updated_at=item.updated_at,
                        )
                    )
                # Inactive index/entries stay untouched; the complete prepared
                # publication retains liveness until reviewed activation/rollback.
                await db.commit()

    async def _rollback(
        self, journal, state, row, selected, operation, current, publication, after
    ):
        if publication is None:
            if current != _digest(row["before"]):
                raise BookMigrationError("database_changed")
            await self._abandon(operation, selected.kind)
            row["phase"] = "rolled_back"
            await self._journal_call(journal, "write", state)
            return
        if publication["state"] == "retired":
            self._matching_publication(row, selected, publication, retired=True)
            if row["phase"] != "rolling_back" or current != _digest(row["before"]):
                raise BookMigrationError("database_changed")
        else:
            self._matching_publication(row, selected, publication)
            if current != _digest(after):
                raise BookMigrationError("database_changed")
            row["phase"] = "rolling_back"
            await self._journal_call(journal, "write", state)
            with ExitStack() as owners:
                async with self.sessions() as db:
                    await self._locked(db, selected.item_id)
                    await self._owner(db, state["manifest"]["owner_id"])
                    if await self._snapshot(db, selected.item_id, owners) != after:
                        raise BookMigrationError("database_changed")
                    pub = await db.get(
                        ContentPublication, publication["id"], populate_existing=True
                    )
                    if (
                        pub is None
                        or pub.state != publication["state"]
                        or pub.operation_key != operation
                    ):
                        raise BookMigrationError("publication_changed")
                    pub.state, pub.retired_at = "retired", utc_now()
                    ids = list(
                        await db.scalars(
                            select(ContentPublicationResource.object_id)
                            .where(
                                ContentPublicationResource.publication_id == pub.id,
                            )
                            .distinct()
                            .order_by(ContentPublicationResource.object_id)
                        )
                    )
                    for object_id in ids:
                        await self.files.detach(
                            db,
                            object_id,
                            owner_kind="content_publication",
                            owner_id=pub.id,
                            role="object:" + object_id,
                        )
                    item = await db.get(SourceItem, selected.item_id)
                    before_item = _decoded(row["before"]["item"], "item")[0]
                    await db.execute(
                        update(SourceItem)
                        .where(SourceItem.id == item.id)
                        .values(
                            detail_json=before_item["detail_json"],
                            updated_at=item.updated_at,
                        )
                    )
                    if selected.kind == "audiobook":
                        if "audiobook" in row:
                            await rollback_audiobook_controls(
                                db, row["before"], row["audiobook"]
                            )
                        # Any publication is managed evidence for Audiobook. Remove
                        # only this run's freshly created map after detaching its
                        # objects; keeping a retired row would block legacy reads.
                        # The private journal retains the exact receipts for audit.
                        await db.execute(
                            delete(ContentPublicationUnit).where(
                                ContentPublicationUnit.publication_id == pub.id
                            )
                        )
                        await db.execute(
                            delete(ContentPublicationResource).where(
                                ContentPublicationResource.publication_id == pub.id
                            )
                        )
                        await db.execute(
                            delete(ContentPublication).where(
                                ContentPublication.id == pub.id
                            )
                        )
                    owner = str(state["manifest"]["owner_id"])
                    if not any(
                        entry["user_id"] == owner for entry in row["before"]["entries"]
                    ):
                        await db.execute(
                            delete(LibraryEntry).where(
                                LibraryEntry.source_item_id == item.id,
                                LibraryEntry.user_id == owner,
                            )
                        )
                    await db.commit()
        row["phase"] = "rolled_back"
        await self._journal_call(journal, "write", state)
