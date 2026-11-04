"""Opt-in future review publication with commit-time exact-resource pooling.

Full incoming uploads and conservative logical-byte reservations are unchanged.
Only declared resources from NEW closed uploads are pooled. Never point this
protocol at historical incoming trees or extend an assembled/served bundle.
"""

from __future__ import annotations

import os
from pathlib import Path
import re
import shutil

from scripts.benchmarks.review_resource_pool import (
    ResourcePool,
    ResourcePoolError,
    _absolute,
    _normal,
    _read_control,
    _relative,
    _verify,
    _write_json,
    create_incoming,
    seal_incoming,
)

SCHEMA = "epub-review-resource-publication-v1"
FLOOR = 8 * 1024**3
MAX_FILE_BYTES = 2 * 1024**3
MAX_RESOURCE_BYTES = 64 * 1024**2


def _directories(path: Path) -> None:
    missing = []
    cursor = path
    while not os.path.lexists(cursor):
        missing.append(cursor)
        cursor = cursor.parent
    _normal(cursor, directory=True)
    for directory in reversed(missing):
        directory.mkdir(exist_ok=True)
        _normal(directory, directory=True)
    _normal(path, directory=True)


def _fresh_targets(bundle: Path, rows: list[dict]) -> None:
    if os.path.lexists(bundle / "manifest.json"):
        raise ResourcePoolError("Never extend an assembled/served bundle")
    for row in rows:
        destination = bundle / row["relative"]
        cursor = destination.parent
        while not cursor.exists():
            if os.path.lexists(cursor):
                raise ResourcePoolError("Dangling publication ancestor")
            cursor = cursor.parent
        _normal(cursor, directory=True)
        if os.path.lexists(destination):
            raise ResourcePoolError("Published paths are create-only")


def publish(
    spec_path: Path,
    expected_sha256: str,
    operation: str,
    *,
    control: Path,
    bundle: Path,
    pool_root: Path,
    uploaders_stopped: bool = False,
    free_floor_bytes: int = FLOOR,
) -> dict:
    """Prepare or commit one new exclusively owned batch; no automatic replay.

    ``resource`` flags come from the caller's enrolled asset inventory, not an
    extension heuristic. They change storage only, never media safety or evidence
    meaning. ``uploaders_stopped`` must follow actual transport/process closure;
    chmod cannot revoke an uploader's already-open writable handle.
    """
    if (
        operation not in {"prepare", "commit"}
        or type(free_floor_bytes) is not int
        or free_floor_bytes < 0
    ):
        raise ResourcePoolError("Invalid publication operation/floor")
    control, bundle, pool_root = map(_absolute, (control, bundle, pool_root))
    spec_path = _absolute(spec_path)
    _normal(control, directory=True)
    if not spec_path.is_relative_to(control / "batches"):
        raise ResourcePoolError("Publication spec is outside control")
    spec = _read_control(spec_path, expected_sha256)
    batch = spec.get("batch", "")
    if (
        spec.get("schema") != SCHEMA
        or not re.fullmatch(r"(?:seed|part-[0-9]{3}|presentation-[0-9]{3})", batch)
        or spec.get("remote_bundle") != str(bundle)
        or spec.get("local_successes_are_staging_replicas_only") is not True
        or spec_path.parent != control / "batches" / batch
    ):
        raise ResourcePoolError("Invalid future-publication contract")
    rows = spec.get("files")
    if not isinstance(rows, list) or not 0 < len(rows) <= 50_000:
        raise ResourcePoolError("Publication requires a bounded file inventory")
    names, declared_bytes = set(), 0
    for row in rows:
        relative = _relative(row["relative"]).as_posix()
        if relative == "manifest.json" or relative.casefold() in names:
            raise ResourcePoolError("Conflicting/sealing publication path")
        names.add(relative.casefold())
        size = row["bytes"]
        if (
            type(row.get("resource")) is not bool
            or type(size) is not int
            or not 0 <= size <= MAX_FILE_BYTES
            or not re.fullmatch(r"[0-9a-f]{64}", row["sha256"])
        ):
            raise ResourcePoolError("Invalid declared file identity")
        if row["resource"] and size > MAX_RESOURCE_BYTES:
            raise ResourcePoolError("Declared resource exceeds its existing bound")
        declared_bytes += size
    # Intentionally retain the old worst-case FULL logical reservation: dedup
    # neither relaxes per-book quotas nor releases global retained-store capacity.
    if shutil.disk_usage(control).free < free_floor_bytes + declared_bytes:
        raise ResourcePoolError("Full declared-byte reserve/free-space floor")
    for left, right in ((control, bundle), (control, pool_root), (bundle, pool_root)):
        if left.is_relative_to(right) or right.is_relative_to(left):
            raise ResourcePoolError("Publication roots must be disjoint")
    _directories(bundle)
    _fresh_targets(bundle, rows)
    incoming = control / "incoming" / batch
    folder = spec_path.parent
    bindings = {"control": str(control), "bundle": str(bundle), "pool": str(pool_root)}
    if operation == "prepare":
        if os.path.lexists(folder / "prepared.json"):
            raise ResourcePoolError("Publication batch was already prepared")
        _directories(incoming.parent)
        create_incoming(incoming)
        if os.path.lexists(pool_root):
            pool = ResourcePool(pool_root)
        else:
            _normal(pool_root.parent, directory=True)
            pool = ResourcePool.create(pool_root)  # Serialized owner bootstrap.
        if (
            len(
                {
                    _normal(root, directory=True).st_dev
                    for root in (incoming, bundle, pool.root)
                }
            )
            != 1
        ):
            raise ResourcePoolError("Publication hardlinks require one volume")
        for row in rows:
            _directories((incoming / row["relative"]).parent)
        result = {
            "schema": SCHEMA,
            "batch": batch,
            "prepared": True,
            "spec_sha256": expected_sha256,
            "bindings": bindings,
            "files": len(rows),
            "bytes": declared_bytes,
            "incoming": str(incoming),
            "full_logical_reservation_unchanged": True,
        }
        _write_json(folder / "prepared.json", result)
        return result
    if uploaders_stopped is not True:
        raise ResourcePoolError(
            "Transport/process closure proof is required before commit"
        )
    prepared = _read_control(folder / "prepared.json")
    if prepared["spec_sha256"] != expected_sha256 or prepared["bindings"] != bindings:
        raise ResourcePoolError("Prepared publication bindings changed")
    with (folder / "commit-started").open("xb"):
        pass  # Failure/partial new publication is retained, never auto-replayed.
    pool = ResourcePool(pool_root)
    if (
        len(
            {
                _normal(root, directory=True).st_dev
                for root in (incoming, bundle, pool.root)
            }
        )
        != 1
    ):
        raise ResourcePoolError("Publication hardlinks require one volume")
    expected = {row["relative"]: (row["sha256"], row["bytes"]) for row in rows}
    seal_incoming(
        incoming, expected, uploaders_stopped=True, max_file_bytes=MAX_FILE_BYTES
    )
    links = []
    for row in rows:
        if row["resource"]:
            link = pool.intern(
                incoming / row["relative"],
                new_incoming_root=incoming,
                expected_sha256=row["sha256"],
                expected_size=row["bytes"],
            )
            links.append(
                {
                    "relative": row["relative"],
                    "sha256": row["sha256"],
                    "object_created": link.object_created,
                    "incoming_relinked": link.incoming_relinked,
                }
            )
    _fresh_targets(bundle, rows)
    for row in rows:
        source, destination = incoming / row["relative"], bundle / row["relative"]
        _verify(source, row["sha256"], row["bytes"])
        _directories(destination.parent)
        os.link(source, destination)  # Atomic create-only, no copy fallback.
    for row in rows:
        _verify(bundle / row["relative"], row["sha256"], row["bytes"])
    result = {
        "schema": SCHEMA,
        "batch": batch,
        "committed": True,
        "spec_sha256": expected_sha256,
        "bindings": bindings,
        "files": len(rows),
        "bytes": declared_bytes,
        "all_actual_file_hashes_and_sizes_equal": True,
        "retained_incoming_immutable": True,
        "native_evidence_unchanged": True,
        "logical_paths_and_enrollment_unchanged": True,
        "full_logical_reservation_unchanged": True,
        "pooled_resources": links,
        "not_fidelity_approval": True,
    }
    _write_json(folder / "committed.json", result)
    return result
