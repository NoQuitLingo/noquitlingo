from __future__ import annotations

from copy import deepcopy
import importlib.util
import json
import os
from pathlib import Path
import stat
import sys

import pytest


MODULE_PATH = (
    Path(__file__).resolve().parents[1]
    / "deploy"
    / "self-host"
    / "scripts"
    / "postgres17_cutover.py"
)
SPEC = importlib.util.spec_from_file_location("lumora_postgres17_cutover", MODULE_PATH)
assert SPEC is not None and SPEC.loader is not None
cutover = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = cutover
SPEC.loader.exec_module(cutover)


def _release(
    tmp_path: Path,
    version: str,
    major: int,
    *,
    revision: str = "e2b7c9d4f601",
) -> object:
    release = tmp_path / "releases" / version
    release.mkdir(parents=True)
    digit = "6" if major == 16 else "7"
    (release / "release-bootstrap.env").write_text(
        "\n".join(
            [
                f"RELEASE_VERSION={version}",
                "RELEASE_PLATFORM=linux/amd64",
                f"ALEMBIC_REVISION={revision}",
                f"DEFAULT_POSTGRES_IMAGE=lumoralingo/postgres:{major}-test",
                f"DEFAULT_POSTGRES_IMAGE_ID=sha256:{digit * 64}",
                f"POSTGRES_MAJOR={major}",
                f"APP_IMAGE_ID=sha256:{'1' * 64}",
                f"GATEWAY_IMAGE_ID=sha256:{'2' * 64}",
                "",
            ]
        ),
        encoding="utf-8",
    )
    return cutover.ReleaseInfo.load(release)


def _snapshot_output(*, server_version: str, extension_version: str) -> str:
    return "\n".join(
        [
            "META\talembic_revision\te2b7c9d4f601",
            f"META\tserver_version\t{server_version}",
            "META\tdata_checksums\toff",
            "META\tencoding\tUTF8",
            "META\tlc_collate\ten_US.utf8",
            "META\tlc_ctype\ten_US.utf8",
            "META\tlocale_provider\tc",
            "META\ttable_count\t1",
            "META\tindex_count\t2",
            "META\tconstraint_count\t1",
            "META\tinvalid_index_count\t0",
            "EXT\tpg_stat_statements\t" + extension_version,
            "EXT\tplpgsql\t1.0",
            "TABLE\tpublic.example\t2\t0123456789abcdef",
            (
                "SEQUENCE\tpublic.example_id_seq\t2\tt\t1\t1\t"
                "9223372036854775807\t1\t1\tf"
            ),
            "",
        ]
    )


def _root(tmp_path: Path) -> tuple[Path, Path]:
    root = tmp_path / "lumora"
    runtime = tmp_path / "runtime"
    (root / "shared").mkdir(parents=True)
    runtime.mkdir()
    data_root = root / "shared/data"
    backup_root = root / "shared/backups"
    data_root.mkdir()
    backup_root.mkdir()
    (root / "shared/.env").write_text(
        f"DATA_ROOT={data_root}\nBACKUP_ROOT={backup_root}\nUSE_HTTPS=false\n",
        encoding="utf-8",
    )
    return root, runtime


def _state(*, phase: str, traffic: bool) -> dict[str, object]:
    return {
        "state_version": 1,
        "phase": phase,
        "source": {"postgres_major": 16},
        "target": {"postgres_major": 17},
        "paths": {},
        "timestamps": {},
        "artifacts": {},
        "target_traffic_enabled": traffic,
    }


def test_release_pair_accepts_only_16_to_17_with_equal_revision(
    tmp_path: Path,
) -> None:
    source = _release(tmp_path, "v0.5.33", 16)
    target = _release(tmp_path, "v0.6.0", 17)

    cutover.validate_release_pair(source, target)

    wrong_major = deepcopy(target)
    object.__setattr__(wrong_major, "postgres_major", 16)
    with pytest.raises(cutover.CutoverError, match="target must declare PostgreSQL 17"):
        cutover.validate_release_pair(source, wrong_major)

    wrong_revision = deepcopy(target)
    object.__setattr__(wrong_revision, "alembic_revision", "other")
    with pytest.raises(cutover.CutoverError, match="revisions must be identical"):
        cutover.validate_release_pair(source, wrong_revision)


def test_snapshot_comparison_allows_only_engine_extension_version_change() -> None:
    source = cutover.parse_snapshot(
        _snapshot_output(server_version="16.11", extension_version="1.10")
    )
    target = cutover.parse_snapshot(
        _snapshot_output(server_version="17.11", extension_version="1.11")
    )

    cutover.compare_snapshots(source, target)
    assert cutover.invariant_digest(source) == cutover.invariant_digest(target)
    assert source["sequences"]["public.example_id_seq"]["is_called"] is True
    assert cutover.locale_initdb_arguments(source) == (
        "--locale-provider=libc --locale=en_US.utf8"
    )


def test_healthy_structure_check_allows_rows_and_sequence_values_to_advance() -> None:
    prepared = cutover.parse_snapshot(
        _snapshot_output(server_version="17.11", extension_version="1.11")
    )
    active = deepcopy(prepared)
    active["tables"]["public.example"]["row_count"] = 3
    active["tables"]["public.example"]["digest"] = "new-content"
    active["sequences"]["public.example_id_seq"]["last_value"] = 3

    cutover.compare_snapshot_structure(prepared, active)


def test_snapshot_comparison_rejects_row_content_drift() -> None:
    source = cutover.parse_snapshot(
        _snapshot_output(server_version="16.11", extension_version="1.10")
    )
    target = cutover.parse_snapshot(
        _snapshot_output(server_version="17.11", extension_version="1.11")
    )
    target["tables"]["public.example"]["digest"] = "different"

    with pytest.raises(cutover.CutoverError, match="tables"):
        cutover.compare_snapshots(source, target)


def test_atomic_state_write_is_mode_0600_and_secret_free(tmp_path: Path) -> None:
    state_path = tmp_path / "state" / "state.json"
    state = _state(phase="prepared", traffic=False)

    cutover.atomic_write_json(state_path, state)

    if os.name != "nt":
        assert stat.S_IMODE(state_path.stat().st_mode) == 0o600
    assert json.loads(state_path.read_text(encoding="utf-8")) == state
    assert "password" not in state_path.read_text(encoding="utf-8").lower()


def test_post_traffic_rollback_requires_explicit_data_loss_acknowledgment(
    tmp_path: Path,
) -> None:
    root, runtime = _root(tmp_path)
    state_path = root / cutover.STATE_RELATIVE_PATH
    cutover.atomic_write_json(state_path, _state(phase="healthy", traffic=True))
    operation = cutover.Postgres17Cutover(
        root=root,
        runtime_root=runtime,
        target_release_path=None,
        minimum_free_bytes=0,
    )

    with pytest.raises(cutover.CutoverError, match="--accept-data-loss"):
        operation.rollback(accept_data_loss=False)


def test_finalize_refuses_before_healthy_traffic_state(tmp_path: Path) -> None:
    root, runtime = _root(tmp_path)
    state_path = root / cutover.STATE_RELATIVE_PATH
    cutover.atomic_write_json(state_path, _state(phase="prepared", traffic=False))
    operation = cutover.Postgres17Cutover(
        root=root,
        runtime_root=runtime,
        target_release_path=None,
        minimum_free_bytes=0,
    )

    with pytest.raises(cutover.CutoverError, match="healthy, traffic-enabled"):
        operation.finalize()


def test_runtime_keeps_normal_major_guards_and_specific_cutover_interface() -> None:
    runtime = Path("deploy/self-host/lumora").read_text(encoding="utf-8")
    overlay = Path("deploy/self-host/compose.postgres17-cutover.yml").read_text(
        encoding="utf-8"
    )

    assert "PostgreSQL major changes are not supported by update" in runtime
    assert "Cross-major restore is not supported" in runtime
    assert "postgres17-cutover apply" in runtime
    assert "--accept-data-loss" in runtime
    assert "postgres17-staging" in overlay
    assert "CUTOVER_STAGING_DATA_PATH" in overlay
    assert "ports:" not in overlay


def test_active_baseline_contains_only_pg17_pins() -> None:
    builder = Path("scripts/build-self-host-release.ps1").read_text(encoding="utf-8")
    migration_gate = Path("scripts/self_host_migration_gate.py").read_text(
        encoding="utf-8"
    )

    assert "postgres:17-alpine@sha256:7456ef82" in builder
    assert "postgres:17-alpine@sha256:dfc27809" in builder
    assert "$postgresMajor = 17" in builder
    assert "postgres:16-alpine" not in builder
    assert "postgres:17-alpine@sha256:" in migration_gate
    assert "18cfe3ef5e681556" in migration_gate
    assert "postgres:16-alpine" not in migration_gate


@pytest.mark.skipif(os.name == "nt", reason="Symlink safety is exercised on Linux.")
def test_cutover_paths_reject_staging_symlink(tmp_path: Path) -> None:
    root, _ = _root(tmp_path)
    data_root = root / "shared/data"
    backup_root = root / "shared/backups"
    canonical = data_root / "postgres"
    canonical.mkdir()
    (canonical / "PG_VERSION").write_text("16\n", encoding="ascii")
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    (data_root / "postgres-17-staging").symlink_to(elsewhere, target_is_directory=True)
    paths = cutover.CutoverPaths.create(
        root,
        {"DATA_ROOT": str(data_root), "BACKUP_ROOT": str(backup_root)},
    )

    with pytest.raises(cutover.CutoverError, match="must not be symlinks"):
        paths.validate()
