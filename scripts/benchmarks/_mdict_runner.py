from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

from _core import run_command


_WORKER = Path(__file__).with_name("_mdict_worker.py")


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--implementation", choices=("readmdict", "project"), required=True
    )
    parser.add_argument("--revision", default="current")
    parser.add_argument("--label", required=True)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--kind", choices=("mdx", "mdd", "all"), default="all")
    parser.add_argument("--timeout-seconds", type=float, default=900.0)
    parser.add_argument("--retry-non-ok", action="store_true")
    return parser.parse_args()


def _inputs(root: Path, kind: str) -> list[Path]:
    suffixes = {".mdx", ".mdd"} if kind == "all" else {f".{kind}"}
    paths = [
        path
        for path in root.rglob("*")
        if path.is_file() and path.suffix.lower() in suffixes
    ]
    return sorted(paths, key=lambda path: (path.stat().st_size, str(path).lower()))


def _read_existing(path: Path, *, implementation: str) -> dict[str, str]:
    existing: dict[str, str] = {}
    if not path.is_file():
        return existing
    with path.open("r", encoding="utf-8") as stream:
        for line in stream:
            if not line.strip():
                continue
            item = json.loads(line)
            if item.get("implementation") == implementation:
                existing[str(item["relative_path"])] = str(item.get("status"))
    return existing


def _last_heartbeat(stderr: str) -> dict[str, Any] | None:
    for line in reversed(stderr.splitlines()):
        try:
            item = json.loads(line)
        except json.JSONDecodeError:
            continue
        if item.get("kind") == "heartbeat":
            return item
    return None


def _worker_result(
    *,
    implementation: str,
    revision: str,
    label: str,
    root: Path,
    path: Path,
    timeout_seconds: float,
) -> dict[str, Any]:
    relative_path = path.relative_to(root).as_posix()
    command = [
        sys.executable,
        "-u",
        str(_WORKER),
        "--implementation",
        implementation,
        "--revision",
        revision,
        "--label",
        label,
        "--path",
        str(path),
        "--relative-path",
        relative_path,
    ]
    outcome = run_command(command, timeout_seconds=timeout_seconds)
    if outcome.timed_out:
        return {
            "status": "timeout",
            "implementation": label,
            "revision": revision,
            "relative_path": relative_path,
            "suffix": path.suffix.lower(),
            "size": path.stat().st_size,
            "mtime_ns": path.stat().st_mtime_ns,
            "timeout_seconds": timeout_seconds,
            "elapsed_seconds": outcome.elapsed_seconds,
            "last_heartbeat": _last_heartbeat(outcome.stderr),
        }

    parsed: dict[str, Any] | None = None
    for line in reversed(outcome.stdout.splitlines()):
        try:
            candidate = json.loads(line)
        except json.JSONDecodeError:
            continue
        if candidate.get("status") in {"ok", "error"}:
            parsed = candidate
            break
    if parsed is None:
        return {
            "status": "worker_error",
            "implementation": label,
            "revision": revision,
            "relative_path": relative_path,
            "suffix": path.suffix.lower(),
            "size": path.stat().st_size,
            "returncode": outcome.returncode,
            "elapsed_seconds": outcome.elapsed_seconds,
            "stdout_tail": outcome.stdout[-2000:],
            "stderr_tail": outcome.stderr[-4000:],
            "last_heartbeat": _last_heartbeat(outcome.stderr),
        }
    parsed["worker_returncode"] = outcome.returncode
    parsed["heartbeat"] = _last_heartbeat(outcome.stderr)
    return parsed


def main() -> int:
    args = _parse_args()
    root = args.root.resolve()
    paths = _inputs(root, args.kind)
    existing = _read_existing(args.output, implementation=args.label)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    completed = 0
    status_counts: dict[str, int] = {}
    with args.output.open("a", encoding="utf-8", newline="\n") as output:
        for index, path in enumerate(paths, start=1):
            relative_path = path.relative_to(root).as_posix()
            previous_status = existing.get(relative_path)
            if previous_status is not None and (
                not args.retry_non_ok or previous_status == "ok"
            ):
                print(
                    f"[{index}/{len(paths)}] skip {previous_status} {relative_path}",
                    flush=True,
                )
                continue
            print(
                f"[{index}/{len(paths)}] start size={path.stat().st_size} {relative_path}",
                flush=True,
            )
            result = _worker_result(
                implementation=args.implementation,
                revision=args.revision,
                label=args.label,
                root=root,
                path=path,
                timeout_seconds=args.timeout_seconds,
            )
            output.write(json.dumps(result, ensure_ascii=False) + "\n")
            output.flush()
            status = str(result["status"])
            status_counts[status] = status_counts.get(status, 0) + 1
            elapsed = result.get("total_seconds", result.get("elapsed_seconds"))
            records = result.get("record_count")
            print(
                f"[{index}/{len(paths)}] {status} records={records} seconds={elapsed} "
                f"{relative_path}",
                flush=True,
            )
            completed += 1
    print(
        json.dumps(
            {
                "implementation": args.label,
                "revision": args.revision,
                "kind": args.kind,
                "input_count": len(paths),
                "new_result_count": completed,
                "status_counts": status_counts,
                "output": str(args.output),
            },
            ensure_ascii=False,
        ),
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
