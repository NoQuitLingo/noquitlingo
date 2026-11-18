"""Explicit fresh intake, not discovery or historical identity migration.

An operator reviews a bounded manifest and its byte fingerprint before running
this against a stopped App. The existing upload owner performs all validation,
publication, deduplication and private inclusion. Acquisition files are read-only.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
from pathlib import Path
import stat
from types import SimpleNamespace
from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import select

from app.core.db import open_async_session
from app.models.auth.user_orm import User
from app.models.content.content_upload_schemas import ContentUploadSessionCreate
from app.services.content.upload.audiobook_validation import (
    normalize_audiobook_relative_path,
)
from app.services.content.upload.module import ContentUploadModuleError
from app.services.core.managed_storage import FileIdentity, StorageError, fingerprint
from app.services.core.storage_work import drain_task


class BulkImportError(RuntimeError):
    def __init__(self, code: str):
        self.code = "content_import." + code
        super().__init__(self.code)


class BulkInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    path: str = Field(min_length=1, max_length=4096)
    relative_path: str = Field(min_length=1, max_length=1024)


class BulkItem(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    kind: Literal["reading", "comic", "audiobook"]
    input_kind: Literal["file", "zip", "folder"] = "file"
    name: str = Field(min_length=1, max_length=260)
    files: list[BulkInput] = Field(min_length=1, max_length=2048)

    @model_validator(mode="after")
    def shape(self) -> Self:
        if self.kind != "audiobook" and (
            self.input_kind != "file" or len(self.files) != 1
        ):
            raise ValueError("one file required")
        if self.input_kind != "folder" and len(self.files) != 1:
            raise ValueError("one file required")
        names = [
            normalize_audiobook_relative_path(value.relative_path)
            for value in self.files
        ]
        if len({name.casefold() for name in names}) != len(names):
            raise ValueError("duplicate input name")
        return self


class BulkManifest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    version: Literal[1]
    owner_id: int = Field(gt=0)
    items: list[BulkItem] = Field(min_length=1, max_length=1024)


def input_path(root: Path, relative: str) -> Path:
    # No absolute paths, traversal, symlinks or Windows junctions. Do not inspect
    # arbitrary folder contents: every acquisition file is explicitly selected.
    try:
        name = normalize_audiobook_relative_path(relative)
        path = root
        for component in Path(name).parts:
            path = path / component
            info = path.lstat()
            if (
                stat.S_ISLNK(info.st_mode)
                or getattr(info, "st_file_attributes", 0) & 0x400
            ):
                raise BulkImportError("invalid_source")
        if not stat.S_ISREG(info.st_mode) or not path.resolve().is_relative_to(root):
            raise BulkImportError("invalid_source")
        if any(
            part == ".env" or part.startswith((".env.", ".dev.vars"))
            for part in Path(name).parts
        ):
            raise BulkImportError("invalid_source")
        return path
    except BulkImportError:
        raise
    except Exception:
        raise BulkImportError("invalid_source") from None


def inventory(
    root: Path, manifest: BulkManifest
) -> tuple[str, list[list[FileIdentity]]]:
    root = root.resolve(strict=True)
    identities = [
        [fingerprint(input_path(root, entry.path)) for entry in item.files]
        for item in manifest.items
    ]
    payload = {
        "manifest": manifest.model_dump(),
        "root": str(root),
        "bytes": [
            [{"size": value.size_bytes, "sha256": value.sha256} for value in row]
            for row in identities
        ],
    }
    digest = hashlib.sha256(
        json.dumps(
            payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False
        ).encode()
    ).hexdigest()
    return digest, identities


class VerifiedInput:
    """Compare the bytes actually received, before intake can commit intent."""

    def __init__(self, path: Path, identity: FileIdentity):
        self.file = path.open("rb")
        self.identity = identity
        self.before = os.fstat(self.file.fileno())
        self.digest = hashlib.sha256()
        self.size = 0
        self.verified = False

    def read(self, size: int) -> bytes:
        if size < 1 or size > 4 * 1024**2:
            raise BulkImportError("invalid_read")
        value = self.file.read(size)
        self.digest.update(value)
        self.size += len(value)
        if self.size > self.identity.size_bytes:
            raise BulkImportError("source_changed")
        if not value:
            after = os.fstat(self.file.fileno())
            if (
                self.size != self.identity.size_bytes
                or self.digest.hexdigest() != self.identity.sha256
                or self.before.st_size != after.st_size
                or self.before.st_mtime_ns != after.st_mtime_ns
                or self.before.st_ctime_ns != after.st_ctime_ns
            ):
                raise BulkImportError("source_changed")
            self.verified = True
        return value

    def close(self):
        self.file.close()


class BulkImport:
    def __init__(self, module, files, sessions):
        # This entrypoint must not compete with the App's background owners.
        if module._schedule_background:
            raise BulkImportError("offline_owner_required")
        self.module, self.files, self.sessions = module, files, sessions

    async def _owner(self, owner: int):
        async with open_async_session(self.sessions) as db:
            active = await db.scalar(
                select(User.id).where(
                    User.id == owner,
                    User.is_active.is_(True),
                    User.deleted_at.is_(None),
                )
            )
        if active is None:
            raise BulkImportError("owner_unavailable")

    async def run(
        self,
        root: Path,
        manifest: BulkManifest,
        *,
        expected_fingerprint: str | None = None,
    ) -> dict:
        await self._owner(manifest.owner_id)
        digest, rows = await self.files.work.run(inventory, root, manifest)
        result = {
            "fingerprint": digest,
            "items": len(rows),
            "files": sum(len(row) for row in rows),
            "bytes": sum(value.size_bytes for row in rows for value in row),
            "results": [],
        }
        if expected_fingerprint is None:
            return result
        if digest != expected_fingerprint:
            raise BulkImportError("inventory_changed")
        root = root.resolve(strict=True)
        for ordinal, (item, identities) in enumerate(
            zip(manifest.items, rows, strict=True)
        ):
            await self._owner(manifest.owner_id)
            # A canceled operator call drains this admitted item. It does not
            # start the next one or erase committed upload recovery evidence.
            task = asyncio.create_task(
                self._import(root, str(manifest.owner_id), item, identities)
            )
            try:
                upload = await asyncio.shield(task)
            except asyncio.CancelledError:
                await drain_task(task)
                raise
            except (BulkImportError, ContentUploadModuleError, StorageError) as exc:
                result["results"].append(
                    {"ordinal": ordinal, "status": "failed", "error": exc.code}
                )
                break
            result["results"].append(
                {
                    "ordinal": ordinal,
                    "upload_id": upload.upload_id,
                    "status": upload.status,
                    "reused": upload.reused,
                    "source_item_id": upload.source_item_id,
                    "error": upload.error.code if upload.error else None,
                }
            )
            if upload.status != "ready":
                break  # Terminal failures require a new reviewed operator run.
        result["complete"] = len(result["results"]) == len(rows) and all(
            row["status"] == "ready" for row in result["results"]
        )
        return result

    def _reader(self, root, entry, identity):
        def open_input():
            return VerifiedInput(input_path(root, entry.path), identity)

        return self.files.work.resource(open_input, close=lambda reader: reader.close())

    async def _import(self, root, owner, item, identities):
        if item.kind == "reading":
            async with self._reader(root, item.files[0], identities[0]) as reader:
                upload = await self.module.accept(
                    user_id=owner,
                    upload=SimpleNamespace(
                        filename=item.files[0].relative_path, file=reader
                    ),
                )
                if not reader.verified:
                    raise BulkImportError("source_changed")
            if upload.status not in {"ready", "failed", "removed"}:
                await self.module._process_asset(upload.asset_id)
            return await self.module.get(
                user_id=owner, upload_id=upload.upload_id, reused=upload.reused
            )
        session = await self.module.create_session(
            user_id=owner,
            request=ContentUploadSessionCreate(
                content_kind=item.kind,
                input_kind=item.input_kind,
                name=item.name,
                files=[
                    {
                        "relative_path": entry.relative_path,
                        "size_bytes": identity.size_bytes,
                    }
                    for entry, identity in zip(item.files, identities, strict=True)
                ],
            ),
        )
        try:
            for entry, identity, target in zip(
                item.files, identities, session.files, strict=True
            ):
                async with self._reader(root, entry, identity) as reader:
                    offset = 0
                    while chunk := await self.files.work.run(
                        reader.read, min(session.max_chunk_bytes, 1024**2)
                    ):
                        written = await self.module.append_session_chunk(
                            user_id=owner,
                            session_id=session.session_id,
                            file_id=target.file_id,
                            offset=offset,
                            payload=chunk,
                        )
                        offset = written.received_size_bytes
            await self.module.complete_session(
                user_id=owner, session_id=session.session_id
            )
        except BaseException:
            # Only unfinished reception is cancellable. Completion uncertainty
            # stays with the existing durable session owner, never input deletion.
            current = await self.module.get_session(
                user_id=owner, session_id=session.session_id
            )
            if current.status == "receiving":
                await self.module.cancel_session(
                    user_id=owner, session_id=session.session_id
                )
            raise
        await self.module._finalize_session(session.session_id)
        current = await self.module.get_session(
            user_id=owner, session_id=session.session_id
        )
        if current.upload is None:
            raise BulkImportError("intake_failed")
        return current.upload
