from __future__ import annotations

import argparse
import hashlib
import importlib
import json
import os
import re
import subprocess
import sys
import threading
import time
import traceback
import types
from collections import deque
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from types import ModuleType
from typing import Any

import psutil


_REPO_ROOT = Path(__file__).resolve().parents[2]
_DICTIONARY_SRC = (
    _REPO_ROOT / "packages" / "python" / "lumoralingo_dictionary" / "src"
)
_MAX_LZO_BLOCK_BYTES = 256 * 1024 * 1024
_IMPORTER_MODULE_PATH = (
    "packages/python/lumoralingo_dictionary/src/"
    "lumoralingo_dictionary/importers/mdict.py"
)


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--implementation", choices=("readmdict", "project"), required=True
    )
    parser.add_argument("--revision", default="current")
    parser.add_argument("--label", required=True)
    parser.add_argument("--path", type=Path, required=True)
    parser.add_argument("--relative-path", required=True)
    parser.add_argument("--heartbeat-seconds", type=float, default=10.0)
    return parser.parse_args()


@contextmanager
def _readmdict_lzo_shim() -> Iterator[None]:
    import lzokay

    shim = ModuleType("lzo")

    def decompress(
        data: bytes,
        initSize: int | None = None,
        blockSize: int | None = None,
    ) -> bytes:
        del blockSize
        payload = data
        expected_size = initSize
        if data.startswith(b"\xf0"):
            if len(data) < 5:
                raise ValueError("Invalid legacy LZO compatibility header")
            expected_size = int.from_bytes(data[1:5], "big")
            payload = data[5:]
        if expected_size is None or expected_size < 0:
            raise ValueError("MDict LZO block is missing its decompressed size")
        if expected_size > _MAX_LZO_BLOCK_BYTES:
            raise ValueError(
                f"MDict LZO block exceeds {_MAX_LZO_BLOCK_BYTES} bytes"
            )
        result = lzokay.decompress(payload, expected_size)
        if len(result) != expected_size:
            raise ValueError(
                f"MDict LZO block expanded to {len(result)} bytes; "
                f"expected {expected_size}"
            )
        return result

    shim.decompress = decompress  # type: ignore[attr-defined]
    previous = sys.modules.get("lzo")
    sys.modules["lzo"] = shim
    try:
        yield
    finally:
        if previous is None:
            sys.modules.pop("lzo", None)
        else:
            sys.modules["lzo"] = previous


def _readmdict_items(path: Path) -> Iterator[tuple[Any, Any]]:
    with _readmdict_lzo_shim():
        from readmdict import MDD, MDX

        reader_type = MDX if path.suffix.lower() == ".mdx" else MDD
        reader = reader_type(str(path))
        yield from reader.items()


def _load_project_importer(revision: str) -> ModuleType:
    if revision in {"current", "worktree"}:
        if str(_DICTIONARY_SRC) not in sys.path:
            sys.path.insert(0, str(_DICTIONARY_SRC))
        return importlib.import_module("lumoralingo_dictionary.importers.mdict")
    source = subprocess.run(
        [
            "git",
            "show",
            f"{revision}:{_IMPORTER_MODULE_PATH}",
        ],
        cwd=_REPO_ROOT,
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
    ).stdout
    module_name = (
        "lumoralingo_dictionary.importers.mdict_ab_"
        + re.sub(r"[^a-zA-Z0-9_]", "_", revision)
    )
    module = types.ModuleType(module_name)
    module.__file__ = f"git:{revision}:{_IMPORTER_MODULE_PATH}"
    module.__package__ = "lumoralingo_dictionary.importers"
    sys.modules[module_name] = module
    exec(compile(source, module.__file__, "exec"), module.__dict__)
    return module


def _project_items(path: Path, *, revision: str) -> Iterator[tuple[Any, Any]]:
    importer = _load_project_importer(revision)
    iter_mdd_items = importer.iter_mdd_items
    iter_mdx_items = importer.iter_mdx_items
    iterator = iter_mdx_items if path.suffix.lower() == ".mdx" else iter_mdd_items
    yield from iterator(path)


def _as_bytes(value: Any, *, field: str) -> bytes:
    if isinstance(value, bytes):
        return value
    if isinstance(value, bytearray):
        return bytes(value)
    if isinstance(value, memoryview):
        return value.tobytes()
    if isinstance(value, str):
        return value.encode("utf-8")
    raise TypeError(f"MDict {field} must be bytes-compatible, got {type(value).__name__}")


def _update_framed(digest: Any, value: bytes) -> None:
    digest.update(len(value).to_bytes(8, "big"))
    digest.update(value)


def _sample(key: bytes, value: bytes) -> dict[str, Any]:
    return {
        "key_size": len(key),
        "value_size": len(value),
        "key_sha256": hashlib.sha256(key).hexdigest(),
        "value_sha256": hashlib.sha256(value).hexdigest(),
    }


def _memory_payload(process: psutil.Process) -> dict[str, int | None]:
    memory = process.memory_info()
    return {
        "rss_bytes": int(memory.rss),
        "peak_working_set_bytes": int(getattr(memory, "peak_wset", memory.rss)),
        "private_bytes": int(getattr(memory, "private", 0)) or None,
    }


def _heartbeat(
    stop: threading.Event,
    *,
    started: float,
    interval: float,
    state: dict[str, Any],
) -> None:
    process = psutil.Process(os.getpid())
    while not stop.wait(interval):
        payload = {
            "kind": "heartbeat",
            "elapsed_seconds": time.perf_counter() - started,
            "record_count": state["record_count"],
            **_memory_payload(process),
        }
        print(json.dumps(payload), file=sys.stderr, flush=True)


def _run(args: argparse.Namespace) -> dict[str, Any]:
    path = args.path.resolve()
    if path.suffix.lower() not in {".mdx", ".mdd"}:
        raise ValueError(f"Unsupported MDict suffix: {path.suffix}")
    stat = path.stat()
    started = time.perf_counter()
    process = psutil.Process(os.getpid())
    state: dict[str, Any] = {"record_count": 0}
    stop = threading.Event()
    thread = threading.Thread(
        target=_heartbeat,
        kwargs={
            "stop": stop,
            "started": started,
            "interval": args.heartbeat_seconds,
            "state": state,
        },
        daemon=True,
    )
    thread.start()

    key_digest = hashlib.sha256()
    value_digest = hashlib.sha256()
    record_digest = hashlib.sha256()
    first_samples: list[dict[str, Any]] = []
    last_samples: deque[dict[str, Any]] = deque(maxlen=3)
    first_entry_seconds: float | None = None
    total_key_bytes = 0
    total_value_bytes = 0
    try:
        if args.implementation == "readmdict":
            records = _readmdict_items(path)
        else:
            records = _project_items(path, revision=args.revision)
        iterator_construct_seconds = time.perf_counter() - started
        for record in records:
            if not isinstance(record, (tuple, list)) or len(record) < 2:
                raise TypeError("MDict reader yielded an invalid record")
            key = _as_bytes(record[0], field="key")
            value = _as_bytes(record[-1], field="value")
            if first_entry_seconds is None:
                first_entry_seconds = time.perf_counter() - started
            _update_framed(key_digest, key)
            _update_framed(value_digest, value)
            _update_framed(record_digest, key)
            _update_framed(record_digest, value)
            total_key_bytes += len(key)
            total_value_bytes += len(value)
            item_sample = _sample(key, value)
            if len(first_samples) < 3:
                first_samples.append(item_sample)
            last_samples.append(item_sample)
            state["record_count"] += 1
        elapsed = time.perf_counter() - started
        return {
            "status": "ok",
            "implementation": args.label,
            "revision": args.revision,
            "relative_path": args.relative_path,
            "suffix": path.suffix.lower(),
            "size": stat.st_size,
            "mtime_ns": stat.st_mtime_ns,
            "record_count": state["record_count"],
            "total_key_bytes": total_key_bytes,
            "total_value_bytes": total_value_bytes,
            "key_order_sha256": key_digest.hexdigest(),
            "value_order_sha256": value_digest.hexdigest(),
            "record_order_sha256": record_digest.hexdigest(),
            "first_samples": first_samples,
            "last_samples": list(last_samples),
            "iterator_construct_seconds": iterator_construct_seconds,
            "first_entry_seconds": first_entry_seconds,
            "total_seconds": elapsed,
            **_memory_payload(process),
        }
    finally:
        stop.set()
        thread.join(timeout=max(args.heartbeat_seconds, 1.0))


def main() -> int:
    args = _parse_args()
    try:
        result = _run(args)
    except BaseException as exc:
        result = {
            "status": "error",
            "implementation": args.label,
            "revision": args.revision,
            "relative_path": args.relative_path,
            "suffix": args.path.suffix.lower(),
            "size": args.path.stat().st_size if args.path.exists() else None,
            "error_type": type(exc).__name__,
            "error": str(exc),
            "traceback": traceback.format_exc(),
        }
        print(json.dumps(result, ensure_ascii=True), flush=True)
        return 1
    print(json.dumps(result, ensure_ascii=True), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
