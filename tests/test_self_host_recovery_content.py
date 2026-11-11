"""Complete recovery must prove byte coverage before SQL can be rebound."""

import asyncio
from contextlib import asynccontextmanager
import gzip
import importlib.util
import json
from pathlib import Path
import tarfile
from types import SimpleNamespace

import pytest


spec = importlib.util.spec_from_file_location(
    "self_host_recovery", Path("deploy/self-host/scripts/recovery.py")
)
recovery = importlib.util.module_from_spec(spec)
spec.loader.exec_module(recovery)


def complete_backup(tmp_path):
    backup = tmp_path / "lumoralingo-fixture.sql.gz"
    backup.write_bytes(gzip.compress(b"SELECT 1;\n"))
    clip = tmp_path / (backup.name + ".podcast-clips.tar.gz")
    with tarfile.open(clip, "w:gz"):
        pass
    root = tmp_path / (backup.name + ".content")
    root.mkdir()
    object_id = "a" * 32
    payload = root / "objects" / object_id
    payload.parent.mkdir()
    payload.write_bytes(b"actual retained managed bytes")
    legacy = root / "legacy" / "staging" / "content-uploads" / "part"
    legacy.parent.mkdir(parents=True)
    legacy.write_bytes(b"unfinished upload bytes")
    identity = recovery.fingerprint(payload)
    binding = {
        "backend": "s3",
        "location": "https://storage.invalid",
        "bucket": "fixture",
        "key": "lumoralingo/objects/" + object_id,
        "content_type": "application/octet-stream",
        "etag": "fixture-etag",
        "version_id": None,
        **identity,
    }
    inventory = [
        {
            "id": object_id,
            "state": "ready",
            "required": True,
            "backend": "s3",
            "intent_json": binding,
            "receipt_json": binding,
            **identity,
        }
    ]
    content = {
        "version": 1,
        "sql_sha256": recovery.fingerprint(backup)["sha256"],
        "release_version": "v0.6.64",
        "alembic_revision": "f04a812cd456",
        "managed_inventory": inventory,
        "objects": [
            {"object_id": object_id, "path": "objects/" + object_id, **identity}
        ],
        "legacy": [
            {"path": "staging/content-uploads/part", **recovery.fingerprint(legacy)}
        ],
    }
    recovery.save(root / "manifest.json", content)
    data = {
        "manifest_version": 3,
        "backup_format": "postgres-plus-content-v1",
        "filename": backup.name,
        **recovery.fingerprint(backup),
        "release_version": content["release_version"],
        "alembic_revision": content["alembic_revision"],
        "created_at": "2026-11-10T00:00:00Z",
        "label": "fixture",
        "database": "fixture",
        "postgres_version": "17.11",
        "postgres_major": 17,
        "clip_archive_filename": clip.name,
        "clip_archive_size_bytes": clip.stat().st_size,
        "clip_archive_sha256": recovery.fingerprint(clip)["sha256"],
        "content_manifest_filename": backup.name + ".content/manifest.json",
        "content_manifest_size_bytes": (root / "manifest.json").stat().st_size,
        "content_manifest_sha256": recovery.fingerprint(root / "manifest.json")[
            "sha256"
        ],
    }
    recovery.save(backup.with_name(backup.name + ".manifest.json"), data)
    return backup, root, payload, legacy


@pytest.mark.parametrize("override", [None, "app", "content-restore", "backup-cron"])
def test_mount_validation_tracks_effective_app_storage(override):
    content = "/var/lib/lumoralingo/content"
    document = {
        "services": {
            "app": {
                "environment": {"CONTENT_ROOT": content},
                "volumes": [
                    {
                        "type": "bind",
                        "source": "/data/app",
                        "target": "/var/lib/lumoralingo",
                    }
                ],
            },
            "content-export": {
                "volumes": [
                    {"type": "bind", "source": "/data/app/content", "target": content}
                ]
            },
            "content-restore": {
                "volumes": [
                    {
                        "type": "bind",
                        "source": "/data/app",
                        "target": "/var/lib/lumoralingo",
                    }
                ]
            },
            "backup-cron": {
                "volumes": [
                    {
                        "type": "bind",
                        "source": "/data/app/content/review/podcast-clips",
                        "target": "/podcast-clips",
                    }
                ]
            },
        }
    }
    if override:
        document["services"][override]["volumes"][0].update(
            type="volume", source="different-data"
        )
        with pytest.raises(recovery.RecoveryError, match="content_mount_mismatch"):
            recovery.validate_mounts(document)
    else:
        assert recovery.validate_mounts(document)["status"] == "content_mounts_verified"


@pytest.mark.parametrize("archive", ["sql", "clip"])
def test_preflight_reserves_sql_and_separate_clip_archive(
    tmp_path, monkeypatch, archive
):
    source = tmp_path / "content"
    source.mkdir()
    if archive == "clip":
        clip = source / "review/podcast-clips/clip.mp3"
        clip.parent.mkdir(parents=True)
        clip.write_bytes(b"x" * (4 * 1024**2))
    database_bytes = 512 * 1024**2 if archive == "sql" else 0

    class Connection:
        @asynccontextmanager
        async def transaction(self, **_):
            yield

        async def fetchval(self, query):
            return database_bytes if "pg_database_size" in query else 0

        async def close(self):
            pass

    async def connect():
        return Connection()

    async def inventory(_):
        return []

    monkeypatch.setattr(recovery, "connect", connect)
    monkeypatch.setattr(recovery, "managed_inventory", inventory)
    # Both destinations fit the old content-only allowance. They cannot cover
    # SQL or the separate clip copy without assuming compression savings.
    free = (300 if archive == "sql" else 262) * 1024**2
    monkeypatch.setattr(
        recovery.shutil, "disk_usage", lambda _: SimpleNamespace(free=free)
    )
    with pytest.raises(recovery.RecoveryError, match="destination_capacity"):
        asyncio.run(recovery.preflight(source, tmp_path))
    monkeypatch.setattr(
        recovery.shutil, "disk_usage", lambda _: SimpleNamespace(free=2 * 1024**3)
    )
    assert (
        asyncio.run(recovery.preflight(source, tmp_path))["status"]
        == "source_paths_verified"
    )


def test_complete_backup_binds_sql_and_pending_legacy_bytes(tmp_path):
    backup, root, _, _ = complete_backup(tmp_path)
    _, content, verified_root = recovery.validate_complete(backup)
    assert verified_root == root
    assert len(content["objects"]) == 1
    assert content["legacy"][0]["size_bytes"] == len(b"unfinished upload bytes")


@pytest.mark.parametrize(
    "broken", ["missing_managed", "corrupt_managed", "corrupt_legacy"]
)
def test_missing_or_corrupt_bytes_fail_before_database_connection(
    tmp_path, monkeypatch, broken
):
    backup, _, managed, legacy = complete_backup(tmp_path)
    if broken == "missing_managed":
        managed.unlink()
    else:
        path = legacy if broken == "corrupt_legacy" else managed
        original = path.read_bytes()
        path.write_bytes(b"X" * len(original))
    connected = False

    async def unexpected_connection():
        nonlocal connected
        connected = True
        raise AssertionError("corrupt bytes reached SQL restore")

    monkeypatch.setattr(recovery, "connect", unexpected_connection)
    with pytest.raises(recovery.RecoveryError):
        asyncio.run(recovery.restore(backup, tmp_path / "destination"))
    assert connected is False
    assert not (tmp_path / "destination").exists()


def test_sql_only_manifest_cannot_be_used_as_complete(tmp_path):
    backup, _, _, _ = complete_backup(tmp_path)
    path = backup.with_name(backup.name + ".manifest.json")
    data = json.loads(path.read_text())
    data.update(manifest_version=2, backup_format="postgres-plus-podcast-clips-v1")
    for key in (
        "content_manifest_filename",
        "content_manifest_size_bytes",
        "content_manifest_sha256",
    ):
        data.pop(key)
    recovery.save(path, data)
    with pytest.raises(recovery.RecoveryError, match="complete_manifest_required"):
        recovery.validate_complete(backup)


@pytest.mark.parametrize(
    "field,value",
    [
        ("manifest_version", True),
        ("postgres_major", "17"),
        ("release_version", "../outside"),
        ("created_at", "2026-11-10"),
        ("backup_format", "unknown"),
        ("unexpected", 1),
    ],
)
def test_complete_backup_keeps_strict_sql_metadata_contract(tmp_path, field, value):
    backup, _, _, _ = complete_backup(tmp_path)
    path = backup.with_name(backup.name + ".manifest.json")
    data = json.loads(path.read_text())
    data[field] = value
    recovery.save(path, data)
    with pytest.raises(recovery.RecoveryError, match="sql_manifest"):
        recovery.validate_complete(backup)


@pytest.mark.parametrize("binding_field", ["intent_json", "receipt_json"])
def test_malformed_nonrequired_binding_fails_before_database_connection(
    tmp_path, monkeypatch, binding_field
):
    backup, root, _, _ = complete_backup(tmp_path)
    content = json.loads((root / "manifest.json").read_text())
    row = dict(
        content["managed_inventory"][0], id="b" * 32, state="failed", required=False
    )
    row[binding_field] = {"invalid": True}
    content["managed_inventory"].append(row)
    recovery.save(root / "manifest.json", content)
    path = backup.with_name(backup.name + ".manifest.json")
    data = json.loads(path.read_text())
    identity = recovery.fingerprint(root / "manifest.json")
    data.update(
        content_manifest_size_bytes=identity["size_bytes"],
        content_manifest_sha256=identity["sha256"],
    )
    recovery.save(path, data)

    async def unexpected_connection():
        pytest.fail("malformed non-required binding reached SQL")

    monkeypatch.setattr(recovery, "connect", unexpected_connection)
    with pytest.raises(recovery.RecoveryError, match="invalid_binding"):
        asyncio.run(recovery.restore(backup, tmp_path / "destination"))


def test_legacy_inventory_refuses_unknown_roots_and_key_paths_without_reading(
    tmp_path, monkeypatch
):
    (tmp_path / "unknown").mkdir()
    with pytest.raises(recovery.RecoveryError, match="unknown_content_root"):
        recovery.legacy_inventory(tmp_path)
    (tmp_path / "unknown").rmdir()
    (tmp_path / "staging").mkdir()
    (tmp_path / "staging" / "unread.pem").touch()
    monkeypatch.setattr(
        recovery, "fingerprint", lambda _: pytest.fail("private-key path was read")
    )
    with pytest.raises(recovery.RecoveryError, match="private_key_path"):
        recovery.legacy_inventory(tmp_path)


def test_clip_link_is_rejected_before_extraction(tmp_path):
    backup, _, _, _ = complete_backup(tmp_path)
    clip = backup.with_name(backup.name + ".podcast-clips.tar.gz")
    with tarfile.open(clip, "w:gz") as archive:
        member = tarfile.TarInfo("clip.mp3")
        member.type = tarfile.SYMTYPE
        member.linkname = "../../outside"
        archive.addfile(member)
    path = backup.with_name(backup.name + ".manifest.json")
    data = json.loads(path.read_text())
    data.update(
        clip_archive_size_bytes=clip.stat().st_size,
        clip_archive_sha256=recovery.fingerprint(clip)["sha256"],
    )
    recovery.save(path, data)
    with pytest.raises(recovery.RecoveryError, match="clip_archive_member"):
        recovery.validate_complete(backup)


def test_content_manifest_cannot_escape_backup_directory(tmp_path):
    backup, _, _, _ = complete_backup(tmp_path)
    path = backup.with_name(backup.name + ".manifest.json")
    data = json.loads(path.read_text())
    data["content_manifest_filename"] = "../outside/manifest.json"
    recovery.save(path, data)
    with pytest.raises(recovery.RecoveryError, match="content_manifest_path"):
        recovery.validate_complete(backup)
