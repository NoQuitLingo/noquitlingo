"""Current managed bytes must follow the owner-resolved Local-Only restore root."""

from contextlib import closing
from dataclasses import replace
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import zipfile

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db import local_recovery_archive as archive
from app.db import local_recovery_coordinator as coordinator
from app.db.pragmas import install_sqlite_pragmas
from app.models.core.managed_storage_orm import ManagedObject
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import (
    FilesystemObjectStore,
    ManagedStorage,
)
from tests.test_local_recovery_archive import recovery_source as _recovery_source

recovery_source = _recovery_source


def _journal(path):
    with closing(sqlite3.connect(path)) as db:
        db.row_factory = sqlite3.Row
        return {
            row["id"]: dict(row) for row in db.execute("SELECT * FROM managed_objects")
        }


def _owner(database, content):
    url = f"sqlite+aiosqlite:///{database.as_posix()}"
    engine = create_async_engine(url)
    install_sqlite_pragmas(engine, database_url=url)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    files = ManagedFiles(
        sessions,
        ManagedStorage(FilesystemObjectStore(content / ".managed-objects")),
    )
    return engine, sessions, files


def _directory_alias(path, target):
    try:
        path.symlink_to(target, target_is_directory=True)
    except OSError:
        if os.name != "nt":
            raise
        subprocess.run(
            ["cmd", "/c", "mklink", "/J", str(path), str(target)],
            check=True,
            capture_output=True,
        )
        assert path.is_junction()


@pytest.mark.parametrize("ancestor_alias", [False, True])
@pytest.mark.asyncio
async def test_full_restore_rebinds_only_local_locations_and_reads_original_bytes(
    recovery_source, ancestor_alias
):
    source, parent = recovery_source
    content = source["roots"]["content"]
    if ancestor_alias:
        alias = parent / "ancestor-alias"
        _directory_alias(alias, content.parent)
        content = alias / content.name
        source["roots"]["content"] = content
    original = content / "book.epub"
    engine, sessions, files = _owner(source["business_database"], content)
    try:
        published = await files.publish(original, operation_key="recovery-book")
        async with sessions() as db:
            await files.attach(
                db,
                published.object_id,
                owner_kind="content_publication",
                owner_id="retained-publication",
                role="source",
            )
            await files.release_publication(db, "recovery-book")
            remote = replace(
                published.receipt,
                backend="s3",
                location="https://s3.example.com",
                bucket="private-fixture",
                version_id="exact-version",
            )
            db.add(
                ManagedObject(
                    id="c" * 32,
                    sha256=remote.sha256,
                    size_bytes=remote.size_bytes,
                    backend="s3",
                    state="ready",
                    intent_json=remote.to_dict(),
                    receipt_json=remote.to_dict(),
                )
            )
            await db.commit()
    finally:
        await files.aclose()
        await engine.dispose()
    before = _journal(source["business_database"])
    archive.create_recovery_archive(**source)
    target = parent / "new-device"
    target.mkdir()
    preview = coordinator.stage_local_recovery(target, source["destination"])
    coordinator.install_local_recovery(target, preview["stage_id"])
    settings = json.loads((target / "desktop-settings.json").read_text())
    restored_content = Path(settings["desktopContentDownloadDir"])
    restored_database = target / "local/noquitlingo.sqlite"
    after = _journal(restored_database)
    assert after[remote_id := "c" * 32] == before[remote_id]
    expected = dict(before[published.object_id])
    for field in ("intent_json", "receipt_json"):
        ref = json.loads(expected[field])
        ref["location"] = str(restored_content / ".managed-objects")
        assert json.loads(after[published.object_id][field]) == ref
        expected[field] = after[published.object_id][field]
    assert after[published.object_id] == expected
    assert _journal(source["business_database"]) == before
    engine, _, files = _owner(restored_database, restored_content)
    try:
        actual = await files.read_range(
            published.object_id, start=0, end=published.receipt.size_bytes - 1
        )
        assert actual == original.read_bytes()
        replay = await files.publish(original, operation_key="recovery-book")
        assert replay.object_id == published.object_id
        assert replay.receipt.key == published.receipt.key
    finally:
        await files.aclose()
        await engine.dispose()
    with closing(sqlite3.connect(restored_database)) as db:
        assert db.execute("SELECT user_id, body FROM content_notes").fetchone() == (
            "local:profile_fixture",
            "Private authored note",
        )
        assert db.execute(
            "SELECT sync_state FROM desktop_local_mutations"
        ).fetchone() == ("pending",)


@pytest.mark.parametrize("state", ["pending", "failed", "deleting", "deleted"])
@pytest.mark.asyncio
async def test_missing_nonready_object_keeps_recovery_evidence(recovery_source, state):
    source, parent = recovery_source
    content = source["roots"]["content"]
    engine, sessions, files = _owner(source["business_database"], content)
    try:
        published = await files.publish(content / "book.epub", operation_key="gone")
        await files.work.run(files.storage.delete, published.receipt)
        async with sessions() as db:
            row = await db.get(ManagedObject, published.object_id)
            row.state = state
            row.dedupe_key = None
            if state == "pending":
                row.receipt_json = None
            await db.commit()
    finally:
        await files.aclose()
        await engine.dispose()
    before = _journal(source["business_database"])[published.object_id]
    restored = parent / "restored"
    coordinator._rebase_managed_object_locations(
        source["business_database"],
        {
            "path_style": "windows" if content.drive else "posix",
            "original_path": str(content),
        },
        restored,
        verified_files={},
    )
    after = _journal(source["business_database"])[published.object_id]
    for field in ("intent_json", "receipt_json"):
        if before[field] is None or json.loads(before[field]) is None:
            assert after[field] == before[field]
        else:
            expected = json.loads(before[field])
            expected["location"] = str(restored / ".managed-objects")
            assert json.loads(after[field]) == expected
    assert after["state"] == state and after["id"] == before["id"]


@pytest.mark.parametrize(
    "case,code",
    [
        ("outside", "external_content"),
        ("identity", "invalid_database"),
        ("missing", "missing_content"),
        ("corrupt", "checksum_mismatch"),
    ],
)
@pytest.mark.asyncio
async def test_invalid_local_reference_never_installs_active_state(
    recovery_source, case, code
):
    source, parent = recovery_source
    content = source["roots"]["content"]
    engine, sessions, files = _owner(source["business_database"], content)
    try:
        published = await files.publish(content / "book.epub", operation_key="book")
        if case == "missing":
            await files.work.run(files.storage.delete, published.receipt)
        elif case == "corrupt":
            stored = content / ".managed-objects" / published.receipt.key
            stored.write_bytes(b"x" * published.receipt.size_bytes)
        else:
            async with sessions() as db:
                row = await db.get(ManagedObject, published.object_id)
                changed = dict(row.receipt_json)
                if case == "outside":
                    changed["location"] = str(parent / "outside")
                else:
                    changed["sha256"] = "0" * 64
                row.receipt_json = changed
                await db.commit()
    finally:
        await files.aclose()
        await engine.dispose()
    before = _journal(source["business_database"])
    archive.create_recovery_archive(**source)
    target = parent / "target"
    target.mkdir()
    settings = target / "desktop-settings.json"
    settings.write_bytes(b'{"retained":"machine setting"}')
    preview = coordinator.stage_local_recovery(target, source["destination"])
    with pytest.raises(archive.RecoveryArchiveError, match=code):
        coordinator.install_local_recovery(target, preview["stage_id"])
    assert not (target / "local/noquitlingo.sqlite").exists()
    assert settings.read_bytes() == b'{"retained":"machine setting"}'
    assert _journal(source["business_database"]) == before
    coordinator.discard_local_recovery(target, preview["stage_id"])


@pytest.mark.parametrize(
    "style,old_root",
    [("windows", "C:\\old-device\\content"), ("posix", "/old-device/content")],
)
@pytest.mark.asyncio
async def test_current_local_receipts_are_portable_between_path_styles(
    recovery_source, style, old_root
):
    source, parent = recovery_source
    content = source["roots"]["content"]
    engine, sessions, files = _owner(source["business_database"], content)
    try:
        published = await files.publish(content / "book.epub", operation_key="book")
        async with sessions() as db:
            row = await db.get(ManagedObject, published.object_id)
            path_type = (
                archive.PureWindowsPath if style == "windows" else archive.PurePosixPath
            )
            changed = {
                **row.intent_json,
                "location": str(path_type(old_root) / ".managed-objects"),
            }
            row.intent_json = changed
            row.receipt_json = changed
            await db.commit()
    finally:
        await files.aclose()
        await engine.dispose()
    coordinator._rebase_managed_object_locations(
        source["business_database"],
        {"path_style": style, "original_path": old_root},
        parent / "restored-content",
        verified_files={
            f".managed-objects/{published.receipt.key}": (
                published.receipt.sha256,
                published.receipt.size_bytes,
            )
        },
    )
    after = _journal(source["business_database"])[published.object_id]
    expected = {
        **changed,
        "location": str(parent / "restored-content/.managed-objects"),
    }
    assert json.loads(after["intent_json"]) == expected
    assert json.loads(after["receipt_json"]) == expected


@pytest.mark.parametrize("linked", ["content", "scratch"])
@pytest.mark.asyncio
async def test_canonical_backup_root_still_rejects_linked_owned_roots(
    recovery_source, linked
):
    source, parent = recovery_source
    content = source["roots"]["content"]
    if linked == "content":
        alias = parent / "linked-content"
        _directory_alias(alias, content)
        source["roots"]["content"] = alias
    else:
        _directory_alias(content / ".managed-work", parent)
    with pytest.raises(archive.RecoveryArchiveError, match="link_not_allowed"):
        archive.create_recovery_archive(**source)
    assert not source["destination"].exists()


@pytest.mark.asyncio
async def test_backup_with_live_scratch_locks_keeps_only_durable_content(
    recovery_source,
):
    from app.services.core.storage_scratch import ScratchSession

    source, parent = recovery_source
    content = source["roots"]["content"]
    nested = content / "library/.managed-work/authored.txt"
    nested.parent.mkdir(parents=True)
    nested.write_bytes(b"An imported directory name is not a runtime cache")
    managed = content / ".managed-objects/lumoralingo/objects" / ("a" * 32)
    managed.parent.mkdir(parents=True)
    managed.write_bytes(b"Durable managed source")
    session = ScratchSession(content / ".managed-work/preparations", "preparation")
    try:
        marker = session.root.parent / f".{session.root.name}.scratch-v1"
        before = marker.stat()
        archive.create_recovery_archive(**source)
        assert marker.exists() and marker.stat().st_ino == before.st_ino
        with zipfile.ZipFile(source["destination"]) as saved:
            assert not any(
                n.startswith("files/content/.managed-work/") for n in saved.namelist()
            )
            assert (
                saved.read("files/content/library/.managed-work/authored.txt")
                == nested.read_bytes()
            )
            assert (
                saved.read(
                    f"files/content/.managed-objects/lumoralingo/objects/{'a' * 32}"
                )
                == managed.read_bytes()
            )
        staged = archive.stage_recovery_archive(source["destination"], parent)
        restored = Path(staged["staging_path"]) / "files/content"
        assert not (restored / ".managed-work").exists()
        assert (
            restored / ".managed-objects/lumoralingo/objects" / ("a" * 32)
        ).read_bytes() == managed.read_bytes()
    finally:
        session.close()
