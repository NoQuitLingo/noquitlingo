from __future__ import annotations

import hashlib
import json
import os
import platform
import statistics
import subprocess
import sys
import time
import tomllib
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any


SCHEMA_VERSION = 1
REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_ARCHIVE_ROOT = REPO_ROOT / ".local" / "benchmarks"
CONFIG_FILENAME = "config.toml"
INDEX_FILENAME = "index.json"


class BenchmarkConfigurationError(RuntimeError):
    """Raised when a real-corpus benchmark is missing required local context."""


@dataclass(frozen=True)
class CommandResult:
    command: tuple[str, ...]
    returncode: int | None
    stdout: str
    stderr: str
    elapsed_seconds: float
    timed_out: bool


def stable_sha256(value: Any) -> str:
    encoded = json.dumps(
        value,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def build_input_manifest(
    inputs: Iterable[tuple[str, Path]],
) -> dict[str, Any]:
    files: list[dict[str, Any]] = []
    for logical_name, path in sorted(inputs, key=lambda item: item[0].casefold()):
        resolved = path.resolve()
        stat = resolved.stat()
        files.append(
            {
                "relative_path": logical_name.replace("\\", "/"),
                "suffix": resolved.suffix.lower(),
                "size": stat.st_size,
                "mtime_ns": stat.st_mtime_ns,
                "sha256": sha256_file(resolved),
            }
        )
    fingerprint = stable_sha256(files)
    return {
        "schema_version": SCHEMA_VERSION,
        "file_count": len(files),
        "total_bytes": sum(int(item["size"]) for item in files),
        "fingerprint": fingerprint,
        "files": files,
    }


def alternating_order(values: Sequence[str], round_index: int) -> tuple[str, ...]:
    ordered = tuple(values)
    if round_index % 2:
        return tuple(reversed(ordered))
    return ordered


def median(values: Iterable[float]) -> float:
    materialized = [float(value) for value in values]
    if not materialized:
        raise ValueError("median requires at least one value")
    return float(statistics.median(materialized))


def run_command(
    command: Sequence[str],
    *,
    timeout_seconds: float | None,
    cwd: Path = REPO_ROOT,
    env: Mapping[str, str] | None = None,
) -> CommandResult:
    started = time.perf_counter()
    process = subprocess.Popen(
        [str(part) for part in command],
        cwd=cwd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        env={**os.environ, "PYTHONIOENCODING": "utf-8", **dict(env or {})},
    )
    try:
        stdout, stderr = process.communicate(timeout=timeout_seconds)
    except subprocess.TimeoutExpired:
        process.kill()
        stdout, stderr = process.communicate()
        return CommandResult(
            command=tuple(str(part) for part in command),
            returncode=None,
            stdout=stdout,
            stderr=stderr,
            elapsed_seconds=time.perf_counter() - started,
            timed_out=True,
        )
    return CommandResult(
        command=tuple(str(part) for part in command),
        returncode=process.returncode,
        stdout=stdout,
        stderr=stderr,
        elapsed_seconds=time.perf_counter() - started,
        timed_out=False,
    )


def load_local_config(archive_root: Path) -> dict[str, Any]:
    path = archive_root / CONFIG_FILENAME
    if not path.is_file():
        return {}
    with path.open("rb") as stream:
        payload = tomllib.load(stream)
    if not isinstance(payload, dict):
        raise BenchmarkConfigurationError(f"Invalid benchmark configuration: {path}")
    return payload


def require_local_directory(
    *,
    explicit: Path | None,
    config: Mapping[str, Any],
    config_key: str,
    description: str,
) -> Path:
    configured = (config.get("inputs") or {}).get(config_key)
    selected = explicit or (Path(str(configured)) if configured else None)
    if selected is None:
        raise BenchmarkConfigurationError(
            f"Missing {description}. Ask the user for its local absolute path, then "
            f"pass it explicitly or set inputs.{config_key} in the ignored local "
            f"{CONFIG_FILENAME}."
        )
    resolved = selected.expanduser().resolve()
    if not resolved.is_dir():
        raise BenchmarkConfigurationError(
            f"Configured {description} is not an accessible directory. Ask the user "
            "for the correct local absolute path."
        )
    return resolved


def _git_output(arguments: Sequence[str]) -> str:
    result = subprocess.run(
        ["git", *arguments],
        cwd=REPO_ROOT,
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    return result.stdout.strip()


def revision_state(revision: str) -> dict[str, Any]:
    if revision not in {"current", "worktree"}:
        commit = _git_output(["rev-parse", f"{revision}^{{commit}}"])
        tree = _git_output(["rev-parse", f"{commit}^{{tree}}"])
        return {"kind": "commit", "requested_ref": revision, "commit": commit, "tree": tree}

    head = _git_output(["rev-parse", "HEAD"])
    patch = subprocess.run(
        ["git", "diff", "--binary", "HEAD"],
        cwd=REPO_ROOT,
        check=True,
        capture_output=True,
    ).stdout
    untracked_raw = subprocess.run(
        ["git", "ls-files", "--others", "--exclude-standard", "-z"],
        cwd=REPO_ROOT,
        check=True,
        capture_output=True,
    ).stdout
    untracked: list[dict[str, Any]] = []
    for raw_path in untracked_raw.split(b"\0"):
        if not raw_path:
            continue
        relative = raw_path.decode("utf-8", errors="surrogateescape")
        path = REPO_ROOT / relative
        if path.is_file():
            untracked.append(
                {"relative_path": relative.replace("\\", "/"), "sha256": sha256_file(path)}
            )
    patch_fingerprint = stable_sha256(
        {
            "tracked_patch_sha256": hashlib.sha256(patch).hexdigest(),
            "untracked": sorted(untracked, key=lambda item: item["relative_path"]),
        }
    )
    return {
        "kind": "worktree",
        "head": head,
        "dirty": bool(patch or untracked),
        "patch_sha256": patch_fingerprint,
    }


def harness_fingerprint() -> str:
    files = []
    for path in sorted(Path(__file__).parent.glob("*.py")):
        files.append(
            {
                "relative_path": path.name,
                "sha256": sha256_file(path),
            }
        )
    return stable_sha256(files)


def environment_fingerprint() -> dict[str, Any]:
    lock_path = REPO_ROOT / "uv.lock"
    return {
        "python": platform.python_version(),
        "implementation": platform.python_implementation(),
        "platform": platform.system(),
        "platform_release": platform.release(),
        "machine": platform.machine(),
        "processor": platform.processor(),
        "uv_lock_sha256": sha256_file(lock_path) if lock_path.is_file() else None,
    }


def benchmark_cache_key(
    *,
    suite: str,
    baseline: Mapping[str, Any],
    candidate: Mapping[str, Any],
    input_fingerprint: str,
    options: Mapping[str, Any],
) -> str:
    return stable_sha256(
        {
            "schema_version": SCHEMA_VERSION,
            "suite": suite,
            "baseline": dict(baseline),
            "candidate": dict(candidate),
            "input_fingerprint": input_fingerprint,
            "options": dict(options),
            "harness_fingerprint": harness_fingerprint(),
            "environment": environment_fingerprint(),
        }
    )


def read_index(archive_root: Path) -> dict[str, Any]:
    path = archive_root / INDEX_FILENAME
    if not path.is_file():
        return {"schema_version": SCHEMA_VERSION, "runs": []}
    payload = json.loads(path.read_text(encoding="utf-8"))
    if payload.get("schema_version") != SCHEMA_VERSION:
        raise BenchmarkConfigurationError(
            f"Unsupported benchmark index schema: {payload.get('schema_version')}"
        )
    payload.setdefault("runs", [])
    return payload


def write_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(value, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )


def find_reusable_run(
    archive_root: Path, *, suite: str, cache_key: str
) -> dict[str, Any] | None:
    for item in reversed(read_index(archive_root)["runs"]):
        if (
            item.get("suite") == suite
            and item.get("cache_key") == cache_key
            and item.get("status") == "completed"
        ):
            manifest_path = archive_root / str(item["manifest"])
            if manifest_path.is_file():
                return item
    return None


def create_run_directory(
    archive_root: Path, *, suite: str, cache_key: str
) -> tuple[str, Path]:
    timestamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    run_id = f"{timestamp}-{cache_key[:12]}"
    path = archive_root / "runs" / suite / run_id
    path.mkdir(parents=True, exist_ok=False)
    return run_id, path


def register_run(
    archive_root: Path,
    *,
    suite: str,
    run_id: str,
    cache_key: str,
    status: str,
    manifest_path: Path,
) -> None:
    index = read_index(archive_root)
    relative_manifest = manifest_path.relative_to(archive_root).as_posix()
    entry = {
        "suite": suite,
        "run_id": run_id,
        "cache_key": cache_key,
        "status": status,
        "manifest": relative_manifest,
    }
    index["runs"] = [
        item
        for item in index["runs"]
        if not (item.get("suite") == suite and item.get("run_id") == run_id)
    ]
    index["runs"].append(entry)
    archive_root.mkdir(parents=True, exist_ok=True)
    write_json(archive_root / INDEX_FILENAME, index)


def local_timestamp() -> str:
    return datetime.now(UTC).isoformat()


def python_command(script_name: str, *arguments: str) -> list[str]:
    return [sys.executable, str(Path(__file__).parent / script_name), *arguments]
