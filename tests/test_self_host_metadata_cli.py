from __future__ import annotations

import gzip
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile


CLI = Path("scripts/self_host_metadata.py")


def _run(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(CLI), *args],
        text=True,
        encoding="utf-8",
        errors="replace",
        capture_output=True,
        check=False,
    )


def _release_manifest() -> dict[str, object]:
    return {
        "manifest_version": 2,
        "runtime_contract": "single-host-v1",
        "release": {
            "version": "v0.2.0",
            "source_commit": "a" * 40,
            "source_dirty": True,
            "created_at": "2026-07-15T00:00:00Z",
            "platform": "linux/amd64",
        },
        "runtime": {"minimum_noquitlingo_version": "1.0.0"},
        "images": {
            "app": {
                "ref": "lumoralingo/app:v0.2.0-amd64",
                "image_id": f"sha256:{'1' * 64}",
            },
            "gateway": {
                "ref": "lumoralingo/gateway:v0.2.0-amd64",
                "image_id": f"sha256:{'2' * 64}",
            },
            "postgres": {
                "ref": "lumoralingo/postgres:17-test",
                "image_id": f"sha256:{'3' * 64}",
                "major": 17,
            },
        },
        "database": {"alembic_revision": "e3b7c1d9a5f2"},
    }


def _write_release(tmp_path: Path) -> tuple[Path, Path]:
    manifest = tmp_path / "release-manifest.json"
    manifest.write_text(json.dumps(_release_manifest()), encoding="utf-8")
    bootstrap = tmp_path / "release-bootstrap.env"
    bootstrap.write_text(
        "\n".join(
            [
                "RUNTIME_CONTRACT=single-host-v1",
                "MINIMUM_NOQUITLINGO_VERSION=1.0.0",
                "RELEASE_VERSION=v0.2.0",
                "RELEASE_PLATFORM=linux/amd64",
                "APP_IMAGE_REF=lumoralingo/app:v0.2.0-amd64",
                f"APP_IMAGE_ID=sha256:{'1' * 64}",
                "GATEWAY_IMAGE_REF=lumoralingo/gateway:v0.2.0-amd64",
                f"GATEWAY_IMAGE_ID=sha256:{'2' * 64}",
                "DEFAULT_POSTGRES_IMAGE=lumoralingo/postgres:17-test",
                f"DEFAULT_POSTGRES_IMAGE_ID=sha256:{'3' * 64}",
                "POSTGRES_MAJOR=17",
                "ALEMBIC_REVISION=e3b7c1d9a5f2",
                "",
            ]
        ),
        encoding="utf-8",
    )
    return manifest, bootstrap


def test_release_manifest_and_bootstrap_validate_together(tmp_path: Path) -> None:
    manifest, bootstrap = _write_release(tmp_path)

    result = _run(
        "validate-release",
        "--manifest",
        str(manifest),
        "--bootstrap",
        str(bootstrap),
    )

    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "ok"


def test_release_validation_rejects_bootstrap_identity_drift(tmp_path: Path) -> None:
    manifest, bootstrap = _write_release(tmp_path)
    bootstrap.write_text(
        bootstrap.read_text(encoding="utf-8").replace(
            "APP_IMAGE_ID=sha256:" + "1" * 64,
            "APP_IMAGE_ID=sha256:" + "9" * 64,
        ),
        encoding="utf-8",
    )

    result = _run(
        "validate-release",
        "--manifest",
        str(manifest),
        "--bootstrap",
        str(bootstrap),
    )

    assert result.returncode != 0
    assert "APP_IMAGE_ID" in result.stderr


def test_release_field_returns_a_validated_scalar(tmp_path: Path) -> None:
    manifest, _ = _write_release(tmp_path)

    result = _run(
        "release-field",
        "--manifest",
        str(manifest),
        "--field",
        "database.alembic_revision",
    )

    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "e3b7c1d9a5f2"


def test_release_field_returns_source_dirty_boolean(tmp_path: Path) -> None:
    manifest, _ = _write_release(tmp_path)

    result = _run(
        "release-field",
        "--manifest",
        str(manifest),
        "--field",
        "release.source_dirty",
    )

    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "true"


def _write_backup_manifest(backup: Path) -> Path:
    digest = hashlib.sha256(backup.read_bytes()).hexdigest()
    manifest = backup.with_name(f"{backup.name}.manifest.json")
    manifest.write_text(
        json.dumps(
            {
                "manifest_version": 1,
                "backup_format": "postgres-plain-sql-gzip-v1",
                "filename": backup.name,
                "size_bytes": backup.stat().st_size,
                "sha256": digest,
                "created_at": "2026-07-15T00:00:00Z",
                "label": "update",
                "database": "lumoralingo",
                "release_version": "v0.2.0",
                "alembic_revision": "e3b7c1d9a5f2",
                "postgres_version": "17.11",
                "postgres_major": 17,
            }
        ),
        encoding="utf-8",
    )
    return manifest


def _write_clip_backup_manifest(backup: Path, clip_archive: Path) -> Path:
    manifest = backup.with_name(f"{backup.name}.manifest.json")
    manifest.write_text(
        json.dumps(
            {
                "manifest_version": 2,
                "backup_format": "postgres-plus-podcast-clips-v1",
                "filename": backup.name,
                "size_bytes": backup.stat().st_size,
                "sha256": hashlib.sha256(backup.read_bytes()).hexdigest(),
                "clip_archive_filename": clip_archive.name,
                "clip_archive_size_bytes": clip_archive.stat().st_size,
                "clip_archive_sha256": hashlib.sha256(
                    clip_archive.read_bytes()
                ).hexdigest(),
                "created_at": "2026-07-15T00:00:00Z",
                "label": "update",
                "database": "lumoralingo",
                "release_version": "v0.2.0",
                "alembic_revision": "e3b7c1d9a5f2",
                "postgres_version": "17.11",
                "postgres_major": 17,
            }
        ),
        encoding="utf-8",
    )
    return manifest


def test_backup_validation_accepts_valid_gzip_and_identity(tmp_path: Path) -> None:
    backup = tmp_path / "lumoralingo-20260715T000000Z-update.sql.gz"
    with gzip.open(backup, "wb") as stream:
        stream.write(b"SELECT 1;\n")
    manifest = _write_backup_manifest(backup)

    result = _run(
        "validate-backup",
        "--backup",
        str(backup),
        "--manifest",
        str(manifest),
    )

    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "ok"

    identity = _run(
        "backup-field",
        "--backup",
        str(backup),
        "--manifest",
        str(manifest),
        "--field",
        "release_version",
    )
    assert identity.returncode == 0, identity.stderr
    assert identity.stdout.strip() == "v0.2.0"


def test_backup_validation_rejects_tampered_content(tmp_path: Path) -> None:
    backup = tmp_path / "lumoralingo-20260715T000000Z-update.sql.gz"
    with gzip.open(backup, "wb") as stream:
        stream.write(b"SELECT 1;\n")
    manifest = _write_backup_manifest(backup)
    tampered = bytearray(backup.read_bytes())
    tampered[len(tampered) // 2] ^= 1
    backup.write_bytes(tampered)

    result = _run(
        "validate-backup",
        "--backup",
        str(backup),
        "--manifest",
        str(manifest),
    )

    assert result.returncode != 0
    assert "SHA-256" in result.stderr


def test_backup_validation_rejects_non_gzip_content(tmp_path: Path) -> None:
    backup = tmp_path / "lumoralingo-20260715T000000Z-update.sql.gz"
    backup.write_bytes(b"not-a-gzip-stream")
    manifest = _write_backup_manifest(backup)

    result = _run(
        "validate-backup",
        "--backup",
        str(backup),
        "--manifest",
        str(manifest),
    )

    assert result.returncode != 0
    assert "gzip validation failed" in result.stderr


def test_backup_v2_validates_podcast_clip_archive(tmp_path: Path) -> None:
    backup = tmp_path / "lumoralingo-20260715T000000Z-update.sql.gz"
    with gzip.open(backup, "wb") as stream:
        stream.write(b"SELECT 1;\n")
    clip_source = tmp_path / "clip-source"
    clip_file = clip_source / "owner" / "abc.m4a"
    clip_file.parent.mkdir(parents=True)
    clip_file.write_bytes(b"canonical-clip")
    clip_archive = tmp_path / f"{backup.name}.podcast-clips.tar.gz"
    with tarfile.open(clip_archive, "w:gz") as archive:
        archive.add(clip_source, arcname=".")
    manifest = _write_clip_backup_manifest(backup, clip_archive)

    result = _run(
        "validate-backup",
        "--backup",
        str(backup),
        "--manifest",
        str(manifest),
    )
    archive_field = _run(
        "backup-field",
        "--backup",
        str(backup),
        "--manifest",
        str(manifest),
        "--field",
        "clip_archive_filename",
    )

    assert result.returncode == 0, result.stderr
    assert archive_field.returncode == 0, archive_field.stderr
    assert archive_field.stdout.strip() == clip_archive.name


def test_backup_v2_rejects_tampered_clip_archive(tmp_path: Path) -> None:
    backup = tmp_path / "lumoralingo-20260715T000000Z-update.sql.gz"
    with gzip.open(backup, "wb") as stream:
        stream.write(b"SELECT 1;\n")
    clip_archive = tmp_path / f"{backup.name}.podcast-clips.tar.gz"
    with tarfile.open(clip_archive, "w:gz"):
        pass
    manifest = _write_clip_backup_manifest(backup, clip_archive)
    clip_archive.write_bytes(clip_archive.read_bytes() + b"tampered")

    result = _run(
        "validate-backup",
        "--backup",
        str(backup),
        "--manifest",
        str(manifest),
    )

    assert result.returncode != 0
    assert "Clip archive" in result.stderr


def test_backup_v2_rejects_unsafe_clip_archive_path(tmp_path: Path) -> None:
    backup = tmp_path / "lumoralingo-20260715T000000Z-update.sql.gz"
    with gzip.open(backup, "wb") as stream:
        stream.write(b"SELECT 1;\n")
    clip_archive = tmp_path / f"{backup.name}.podcast-clips.tar.gz"
    with tarfile.open(clip_archive, "w:gz") as archive:
        payload = b"escape"
        member = tarfile.TarInfo("../escape.m4a")
        member.size = len(payload)
        archive.addfile(member, io.BytesIO(payload))
    manifest = _write_clip_backup_manifest(backup, clip_archive)

    result = _run(
        "validate-backup",
        "--backup",
        str(backup),
        "--manifest",
        str(manifest),
    )

    assert result.returncode != 0
    assert "unsafe path" in result.stderr


def test_environment_validation_rejects_placeholders(tmp_path: Path) -> None:
    env_file = tmp_path / "noquitlingo.env"
    env_file.write_text(
        "\n".join(
            [
                "DB_USER=lumoralingo",
                "DB_PASSWORD=change-me-password",
                "DB_NAME=lumoralingo",
                "SECRET_KEY=change-me-secret",
                "USE_HTTPS=false",
                "",
            ]
        ),
        encoding="utf-8",
    )

    result = _run("validate-env", "--env-file", str(env_file))

    assert result.returncode != 0
    assert "placeholder" in result.stderr.lower()
