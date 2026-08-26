"""Verify external speech-synthesis model trees against the pinned lock file."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
from typing import Any


SERVICE_ROOT = Path(__file__).resolve().parent
LOCK_PATH = SERVICE_ROOT / "models.lock.json"
MODEL_KEYS = ("cosyvoice3", "indextts2_5", "qwen3_tts_0_6b_base")
MANIFEST_ALGORITHM = "sha256-file-manifest-v1"
READ_SIZE = 8 * 1024 * 1024


def validate_models_dir(models_dir: Path) -> Path:
    """Require an unambiguous absolute host directory for immutable models."""

    if not models_dir.is_absolute():
        raise ValueError("The speech-synthesis models directory must be absolute")
    return models_dir


def calculate_snapshot_manifest(model_dir: Path) -> dict[str, int | str]:
    """Hash file path, size, and content digest for one immutable model tree."""

    if not model_dir.is_dir():
        raise FileNotFoundError(f"Model directory does not exist: {model_dir}")

    manifest_digest = hashlib.sha256()
    file_count = 0
    size_bytes = 0
    files = sorted(
        path
        for path in model_dir.rglob("*")
        if path.is_file() and ".cache" not in path.relative_to(model_dir).parts
    )
    for path in files:
        relative = path.relative_to(model_dir).as_posix()
        content_digest = hashlib.sha256()
        file_size = 0
        with path.open("rb") as source:
            while chunk := source.read(READ_SIZE):
                content_digest.update(chunk)
                file_size += len(chunk)
        manifest_digest.update(relative.encode("utf-8"))
        manifest_digest.update(b"\0")
        manifest_digest.update(str(file_size).encode("ascii"))
        manifest_digest.update(b"\0")
        manifest_digest.update(content_digest.hexdigest().encode("ascii"))
        manifest_digest.update(b"\n")
        file_count += 1
        size_bytes += file_size

    return {
        "algorithm": MANIFEST_ALGORITHM,
        "file_count": file_count,
        "size_bytes": size_bytes,
        "sha256": manifest_digest.hexdigest(),
    }


def calculate_all(models_root: Path, lock: dict[str, Any]) -> dict[str, object]:
    results: dict[str, object] = {}
    for key in MODEL_KEYS:
        entry = lock[key]
        local_path = entry.get("local_path")
        if not isinstance(local_path, str) or not local_path:
            raise ValueError(f"models.lock.json entry {key!r} has no local_path")
        results[key] = calculate_snapshot_manifest(models_root / local_path)
    return results


def verify_shared_reference_audio(models_root: Path, lock: dict[str, Any]) -> None:
    expected = lock["shared_reference_audio"]
    path = models_root / expected["target"]
    if not path.is_file():
        raise RuntimeError(f"Shared reference audio is not a file: {path}")
    size_bytes = path.stat().st_size
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    if size_bytes != expected["size_bytes"] or digest != expected["sha256"]:
        raise RuntimeError(
            "Shared reference audio verification failed: "
            f"expected size={expected['size_bytes']} sha256={expected['sha256']}; "
            f"actual size={size_bytes} sha256={digest}"
        )


def verify_all(models_root: Path, lock: dict[str, Any]) -> None:
    verify_shared_reference_audio(models_root, lock)
    actual = calculate_all(models_root, lock)
    mismatches = []
    for key in MODEL_KEYS:
        expected = lock[key].get("snapshot_manifest")
        if actual[key] != expected:
            mismatches.append(
                f"{key}: expected={json.dumps(expected, sort_keys=True)} "
                f"actual={json.dumps(actual[key], sort_keys=True)}"
            )
    if mismatches:
        raise RuntimeError(
            "Model snapshot verification failed:\n" + "\n".join(mismatches)
        )


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--models-dir",
        type=Path,
        required=True,
        help="Absolute host directory containing the pinned model trees",
    )
    parser.add_argument(
        "--print-manifests",
        action="store_true",
        help="Print calculated manifests instead of comparing them with the lock file.",
    )
    return parser.parse_args()


def main() -> None:
    args = _parse_args()
    models_root = validate_models_dir(args.models_dir)
    lock = json.loads(LOCK_PATH.read_text(encoding="utf-8"))
    if args.print_manifests:
        print(json.dumps(calculate_all(models_root, lock), indent=2))
        return
    verify_all(models_root, lock)
    print("Speech-synthesis model snapshots verified")


if __name__ == "__main__":
    main()
