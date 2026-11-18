"""Explicit offline conversion of reviewed path-only transcript publications.

The private journal owns one finite, serial maintenance run, not an ASR queue or
runtime repair path. Original files, public identities and account choices remain
unchanged. SQL document preparation precedes short item-first activation; only the
reviewed document link can be rolled back, under an exact unchanged-state fence.
"""

from __future__ import annotations

import asyncio
from contextlib import ExitStack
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
from sqlalchemy import func, select, update

from app.db.pragmas import begin_sqlite_write
from app.db.upsert import with_for_update_if_supported
from app.models.auth.user_orm import User
from app.models.content.audiobook_orm import (
    AudiobookFeed,
    AudiobookPreparedTranscript as Publication,
    AudiobookSubscription,
)
from app.models.content.audiobook_transcript_orm import (
    AudiobookTranscriptSelection as Selection,
)
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.library_entry_orm import LibraryEntry
from app.services.content.audiobook.normalized_transcripts import (
    TranscriptDocumentReference,
    TranscriptIdentity,
    _document_reference,
)
from app.services.content.audiobook.retained_transcript_preparation import (
    prepare_retained_transcript,
)
from app.services.content.audiobook.transcript_publication import (
    abandon_transcript_preparation,
    persist_transcript_file,
)
from app.services.content.audiobook.transcript_relocation import (
    RetainedTranscript,
    normalize_retained_transcript,
    read_retained_transcript,
)
from app.services.content.core.reader_sql_snapshot import (
    discard_reader_failure_frames,
    read_reader_rows,
)
from app.services.core.managed_storage import fingerprint
from app.services.core.process_isolation import run_in_fresh_process
from app.services.core.storage_work import drain_task

_MAX_JOURNAL = 16 * 1024**2


class TranscriptMigrationError(ValueError):
    def __init__(self, code: str):
        self.code = "transcript_migration." + code
        super().__init__(self.code)


class RetainedTranscriptInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    item_id: int = Field(gt=0)
    publication_id: str = Field(min_length=1, max_length=128)
    path: str = Field(min_length=1, max_length=4096)
    policy: Literal["rss-srt-v1", "local-subtitle-v1"]
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    size_bytes: int = Field(ge=0)


class TranscriptMigrationManifest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    version: Literal[1]
    owner_id: int = Field(gt=0)
    items: list[RetainedTranscriptInput] = Field(min_length=1, max_length=256)

    @model_validator(mode="after")
    def unique(self) -> Self:
        if len({item.publication_id for item in self.items}) != len(self.items):
            raise ValueError("duplicate publication")
        return self


def _encode(value):
    return json.dumps(
        value, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False
    ).encode("ascii")


def _digest(value):
    return hashlib.sha256(_encode(value)).hexdigest()


def _root(path):
    path = Path(os.path.abspath(path))
    for part in (*reversed(path.parents), path):
        info = part.lstat()
        if (
            not stat.S_ISDIR(info.st_mode)
            or getattr(info, "st_file_attributes", 0) & 0x400
        ):
            raise TranscriptMigrationError("unsafe_source")
    return path


def _input(root, selected):
    # Lazy import avoids the upload module's import/publication cycle. This is the
    # existing explicit-input path policy, including dotenv and traversal refusal.
    from app.services.content.upload.bulk_import import input_path

    root = _root(root)
    path = input_path(root, selected.path)
    before = path.stat()
    if before.st_nlink != 1:
        raise TranscriptMigrationError("unsafe_source")
    measured = fingerprint(path)
    after = input_path(root, selected.path).stat()

    def controls(info):
        return (
            info.st_dev,
            info.st_ino,
            info.st_size,
            info.st_mtime_ns,
            info.st_ctime_ns,
        )

    if (
        controls(before) != controls(after)
        or measured.size_bytes != selected.size_bytes
        or measured.sha256 != selected.sha256
    ):
        raise TranscriptMigrationError("source_changed")
    return path


def _publication(value):
    value = dict(value)
    identity = TranscriptIdentity(**value.pop("identity"))
    for key in ("created_at", "updated_at"):
        value[key] = datetime.fromisoformat(value[key])
    return RetainedTranscript(identity=identity, **value)


def _publication_json(value):
    result = asdict(value)
    for key in ("created_at", "updated_at"):
        result[key] = result[key].isoformat()
    return result


def _after(row):
    result = deepcopy(row["before"])
    result["publication"]["document_id"] = row["document"]["id"]
    return result


class TranscriptMigration:
    def __init__(self, files, sessions):
        self.files, self.sessions = files, sessions

    async def _snapshot(self, db, selected, owner_id, memory):
        if db.get_bind().dialect.name == "sqlite":
            await begin_sqlite_write(db)
        await db.execute(
            with_for_update_if_supported(
                select(SourceItem.id).where(SourceItem.id == selected.item_id), db
            )
        )
        if (
            await db.scalar(
                select(User.id).where(
                    User.id == owner_id,
                    User.is_active.is_(True),
                    User.deleted_at.is_(None),
                )
            )
            is None
        ):
            raise TranscriptMigrationError("owner_unavailable")
        publication = await read_retained_transcript(db, selected.publication_id)
        if publication is None:
            raise TranscriptMigrationError("publication_unavailable")
        identity = publication.identity
        statements = {
            "item": select(SourceItem.__table__).where(
                SourceItem.id == selected.item_id
            ),
            "source": select(ContentSource.__table__).where(
                ContentSource.id
                == (
                    select(SourceItem.source_db_id)
                    .where(SourceItem.id == selected.item_id)
                    .scalar_subquery()
                )
            ),
            "units": select(SourceItemUnit.__table__).where(
                SourceItemUnit.source_item_id == selected.item_id,
                SourceItemUnit.source_type == "audiobook",
                SourceItemUnit.detail_json["track_id"].as_string() == identity.track_id,
            ),
            "choices": select(Selection.__table__).where(
                Selection.book_id == identity.book_id,
                Selection.track_id == identity.track_id,
                Selection.source_revision == identity.source_revision,
            ),
        }
        if selected.policy == "rss-srt-v1":
            statements["feed"] = select(AudiobookFeed.__table__).where(
                AudiobookFeed.source_item_id == selected.item_id
            )
            statements["members"] = select(AudiobookSubscription.__table__).where(
                AudiobookSubscription.feed_id.in_(
                    select(AudiobookFeed.id).where(
                        AudiobookFeed.source_item_id == selected.item_id
                    )
                )
            )
        else:
            statements["members"] = select(LibraryEntry.__table__).where(
                LibraryEntry.source_item_id == selected.item_id
            )
        result = {"publication": _publication_json(publication)}
        for key, statement in statements.items():
            names = list(statement.selected_columns.keys())
            raw = await read_reader_rows(
                db,
                statement,
                read_cache=self.files.read_cache,
                owners=memory,
                json_columns=[
                    i for i, name in enumerate(names) if name.endswith("_json")
                ],
            )
            # JSON remains raw SQL text; do not decode content/metadata under SQL.
            rows = [
                dict(
                    zip(
                        names,
                        (
                            value.isoformat() if isinstance(value, datetime) else value
                            for value in values
                        ),
                        strict=True,
                    )
                )
                for values in raw.rows
            ]
            rows.sort(key=lambda row: str(row.get("id", row.get("user_id", ""))))
            result[key] = rows
        if (
            len(result["item"]) != 1
            or len(result["source"]) != 1
            or len(result["units"]) != 1
            or result["item"][0]["item_id"] != identity.book_id
            or result["item"][0]["item_type"] != "audiobook_book"
            or result["source"][0]["source_type"] != "audiobook"
            or result["source"][0]["source_id"]
            != (
                "builtin:audiobook:rss"
                if selected.policy == "rss-srt-v1"
                else "builtin:audiobook:local"
            )
            or (selected.policy == "rss-srt-v1" and len(result["feed"]) != 1)
        ):
            raise TranscriptMigrationError("scope_changed")
        url = db.get_bind().url
        result["target"] = {
            "driver": url.drivername,
            "host": url.host,
            "port": url.port,
            "database": str(Path(url.database).absolute())
            if db.get_bind().dialect.name == "sqlite"
            and url.database not in (None, ":memory:")
            else url.database,
            "schema": await db.scalar(select(func.current_schema()))
            if db.get_bind().dialect.name == "postgresql"
            else "main",
        }
        return result

    async def _observe(self, selected, owner_id, memory):
        try:
            async with self.sessions() as db:
                return await self._snapshot(db, selected, owner_id, memory)
        except BaseException as error:
            discard_reader_failure_frames(error)
            raise

    async def _journal(self, journal, method, *args):
        return await self.files.work.run(getattr(journal, method), *args)

    async def inventory(self, root, manifest, journal):
        with ExitStack() as memory:
            try:
                return await self._inventory(root, manifest, journal, memory)
            except BaseException as error:
                discard_reader_failure_frames(error)
                raise

    async def _inventory(self, root, manifest, journal, memory):
        if await self.files.work.run((journal.root / "state.json").exists):
            raise TranscriptMigrationError("journal_not_empty")
        root = await self.files.work.run(_root, root)
        state = {
            "version": 1,
            "kind": "retained-transcripts",
            "run_id": uuid4().hex,
            "root": str(root),
            "manifest": manifest.model_dump(mode="json"),
            "items": [],
        }
        for selected in manifest.items:
            await self.files.work.run(_input, root, selected)
            before = await self._observe(selected, manifest.owner_id, memory)
            publication = before["publication"]
            if (
                publication["document_id"] is not None
                or publication["storage_key"] is None
            ):
                raise TranscriptMigrationError("already_normalized")
            if (
                selected.policy == "rss-srt-v1"
                and publication["transcript_revision"] != selected.sha256
            ):
                raise TranscriptMigrationError("source_changed")
            state["items"].append({"before": before, "phase": "reviewed"})
        state["fingerprint"] = await self.files.work.run(_digest, state)
        await self._journal(journal, "write", state)
        return self.report(state)

    @staticmethod
    def report(state):
        phases = [row["phase"] for row in state["items"]]
        return {
            "fingerprint": state["fingerprint"],
            "items": len(phases),
            "completed": phases.count("completed"),
            "failed": phases.count("failed"),
            "rolled_back": phases.count("rolled_back"),
            "complete": all(phase == "completed" for phase in phases),
        }

    async def run(
        self, journal, *, expected_fingerprint, acknowledge_offline, rollback=False
    ):
        if not acknowledge_offline:
            raise TranscriptMigrationError("offline_approval_required")
        task = asyncio.create_task(self._run(journal, expected_fingerprint, rollback))
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            task.cancel()
            try:
                await drain_task(task)
            except BaseException as error:
                discard_reader_failure_frames(error)
            raise

    async def _run(self, journal, expected, rollback):
        size = await self.files.work.run(
            lambda: (journal.root / "state.json").stat().st_size
        )
        if not 0 < size <= _MAX_JOURNAL:
            raise TranscriptMigrationError("invalid_journal")
        with self.files.read_cache.reserve(size * 64 + 1024**2):
            try:
                return await self._run_admitted(journal, expected, rollback)
            except BaseException as error:
                discard_reader_failure_frames(error)
                raise

    async def _run_admitted(self, journal, expected, rollback):
        state = await self._journal(journal, "read")
        if (
            not isinstance(state, dict)
            or state.get("version") != 1
            or state.get("kind") != "retained-transcripts"
        ):
            raise TranscriptMigrationError("invalid_journal")
        reviewed = {
            key: state[key] for key in ("version", "kind", "run_id", "root", "manifest")
        }
        reviewed["items"] = [
            {"before": row["before"], "phase": "reviewed"} for row in state["items"]
        ]
        if (
            await self.files.work.run(_digest, reviewed) != expected
            or state.get("fingerprint") != expected
        ):
            raise TranscriptMigrationError("inventory_changed")
        manifest = TranscriptMigrationManifest.model_validate(state["manifest"])
        if len(manifest.items) != len(state["items"]):
            raise TranscriptMigrationError("invalid_journal")
        positions = (
            range(len(manifest.items) - 1, -1, -1)
            if rollback
            else range(len(manifest.items))
        )
        for position in positions:
            task = asyncio.create_task(
                self._item(journal, state, manifest, position, rollback)
            )
            try:
                await asyncio.shield(task)
            except asyncio.CancelledError:
                # Finish one issued item's work/commit/journal before closing
                # its ownership. Never start the next item after cancellation.
                await drain_task(task)
                raise
        return self.report(state)

    async def _prepare(self, selected, state, row, operation):
        if self.files.workspaces is None:
            raise TranscriptMigrationError("workspace_required")
        source = await self.files.work.run(_input, Path(state["root"]), selected)
        maximum = selected.size_bytes * 32 + 64 * 1024
        async with self.files.workspaces.acquire(maximum) as workspace:
            prepared = await run_in_fresh_process(
                partial(
                    prepare_retained_transcript,
                    source,
                    workspace.root / "transcript.json",
                    expected_sha256=selected.sha256,
                    expected_size=selected.size_bytes,
                    expected_segments=row["before"]["publication"]["segment_count"],
                    policy=selected.policy,
                    maximum_output=maximum,
                ),
                workspace=workspace,
                timeout_seconds=600,
                max_rss_bytes=1024**3,
            )
            return await persist_transcript_file(
                self.files, self.sessions, operation_key=operation, prepared=prepared
            )

    async def _write(self, selected, state, row, *, rollback=False):
        with ExitStack() as memory:
            try:
                await self._write_admitted(selected, state, row, rollback, memory)
            except BaseException as error:
                discard_reader_failure_frames(error)
                raise

    async def _write_admitted(self, selected, state, row, rollback, memory):
        async with self.sessions() as db:
            current = await self._snapshot(
                db, selected, state["manifest"]["owner_id"], memory
            )
            expected = _after(row) if rollback else row["before"]
            if current != expected:
                raise TranscriptMigrationError("database_changed")
            document = TranscriptDocumentReference(**row["document"])
            if await _document_reference(db, document.id) != document:
                raise TranscriptMigrationError("document_changed")
            if rollback:
                await db.execute(
                    update(Publication)
                    .where(
                        Publication.id == selected.publication_id,
                        Publication.document_id == document.id,
                    )
                    .values(document_id=None)
                )
            else:
                await normalize_retained_transcript(
                    db,
                    expected=_publication(row["before"]["publication"]),
                    document=document,
                )
            await db.commit()

    async def _abandon(self, operation):
        async with self.sessions() as db:
            if db.get_bind().dialect.name == "sqlite":
                await begin_sqlite_write(db)
            await abandon_transcript_preparation(db, operation_key=operation)
            await db.commit()

    async def _item(self, journal, state, manifest, position, rollback):
        # A failed Task must drop newly transported SQL snapshots before its
        # reservation retires; the outer journal's separate charge stays live.
        with ExitStack() as memory:
            try:
                await self._item_admitted(
                    journal, state, manifest, position, rollback, memory
                )
            except BaseException as error:
                discard_reader_failure_frames(error)
                raise

    async def _item_admitted(
        self, journal, state, manifest, position, rollback, memory
    ):
        row, selected = state["items"][position], manifest.items[position]
        phase = row.get("phase")
        if phase not in {
            "reviewed",
            "preparing",
            "prepared",
            "completed",
            "failed",
            "rolling_back",
            "rolled_back",
        }:
            raise TranscriptMigrationError("invalid_journal")
        if not rollback and phase in {"failed", "rolling_back", "rolled_back"}:
            raise TranscriptMigrationError("attempt_terminal")
        operation = f"transcript-migration:{state['run_id']}:{position}"
        current = await self._observe(selected, manifest.owner_id, memory)
        before = row["before"]
        after = _after(row) if "document" in row else None
        if current not in (before, after):
            raise TranscriptMigrationError("database_changed")
        if rollback:
            if phase == "rolled_back":
                if current != before:
                    raise TranscriptMigrationError("database_changed")
                return
            if current == after:
                await self.files.work.run(_input, Path(state["root"]), selected)
                row["phase"] = "rolling_back"
                await self._journal(journal, "write", state)
                await self._write(selected, state, row, rollback=True)
            elif phase == "completed":
                raise TranscriptMigrationError("database_changed")
            await self._abandon(operation)
            row["phase"] = "rolled_back"
            await self._journal(journal, "write", state)
            return
        if current == after:
            async with self.sessions() as db:
                if await _document_reference(
                    db, row["document"]["id"]
                ) != TranscriptDocumentReference(**row["document"]):
                    raise TranscriptMigrationError("document_changed")
            row["phase"] = "completed"
            await self._journal(journal, "write", state)
            return
        if phase == "completed":
            raise TranscriptMigrationError("database_changed")
        try:
            # Mutable progress is not proof that an arbitrary document belongs
            # to the reviewed file. A prepared-but-uncommitted replay derives
            # the exact reference again; committed replay above needs no file.
            previous = row.get("document") if phase == "prepared" else None
            await self._abandon(
                operation
            )  # Only this journal's exact interrupted scratch.
            row["phase"] = "preparing"
            await self._journal(journal, "write", state)
            document = asdict(await self._prepare(selected, state, row, operation))
            if previous is not None and previous != document:
                raise TranscriptMigrationError("document_changed")
            row["document"] = document
            row["phase"] = "prepared"
            await self._journal(journal, "write", state)
            await self.files.work.run(_input, Path(state["root"]), selected)
            await self._write(selected, state, row)
        except Exception:
            # Commit may have succeeded before its acknowledgement failed.
            # Keep the exact prepared document for explicit replay in that case.
            current = await self._observe(selected, manifest.owner_id, memory)
            if "document" not in row or current != _after(row):
                row["phase"] = "failed"
                await self._journal(journal, "write", state)
            raise
        row["phase"] = "completed"
        await self._journal(journal, "write", state)
