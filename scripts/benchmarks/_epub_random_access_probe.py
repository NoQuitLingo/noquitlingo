from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from typing import Any


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Measure fresh-process EPUB chapter bundle reads."
    )
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--artifact-root", type=Path, required=True)
    parser.add_argument("--artifact-key", required=True)
    parser.add_argument("--chapter-index", type=int, action="append", required=True)
    parser.add_argument("--mode", choices=("indexed", "legacy"), default="indexed")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--worker", action="store_true", help=argparse.SUPPRESS)
    return parser.parse_args()


def _peak_rss_bytes() -> int:
    try:
        import psutil

        memory = psutil.Process(os.getpid()).memory_info()
        peak = getattr(memory, "peak_wset", None)
        return int(peak if peak is not None else memory.rss)
    except (ImportError, OSError):
        pass

    try:
        import resource

        peak = int(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
        return peak if os.uname().sysname == "Darwin" else peak * 1024
    except (AttributeError, ImportError, OSError):
        return 0


def _run_worker(args: argparse.Namespace) -> dict[str, Any]:
    repository_root = Path(__file__).resolve().parents[2]
    if str(repository_root) not in sys.path:
        sys.path.insert(0, str(repository_root))

    from app.services.content_providers.epub.artifact_codec import canonical_json_bytes
    from app.services.content_providers.epub.artifact_store import (
        FilesystemEpubArtifactStore,
    )
    from app.services.content_providers.epub_provider import EpubProvider

    source = args.input.expanduser().resolve()
    artifact_root = args.artifact_root.expanduser().resolve()
    chapter_index = int(args.chapter_index[0])
    store = FilesystemEpubArtifactStore(artifact_root)
    provider = EpubProvider(
        artifact_store=store,
        indexed_gzip_reads_enabled=args.mode == "indexed",
    )
    provider.EPUB_DIR = source.parent
    provider.LOCAL_CACHE_EPUB_DIR = source.parent
    if args.mode == "indexed":

        def fail_legacy(*_args, **_kwargs):
            raise AssertionError("indexed probe called the whole-artifact loader")

        provider._load_epub = fail_legacy  # type: ignore[method-assign]

    started = time.perf_counter()
    bundle = provider.fetch_sync(
        filename=f"local-cache/{source.name}",
        chapter_index=chapter_index,
        expected_artifact_key=args.artifact_key,
    )
    elapsed_seconds = time.perf_counter() - started
    encoded = canonical_json_bytes(bundle.model_dump(mode="json"))
    return {
        "chapter_index": chapter_index,
        "bundle_id": bundle.id,
        "bundle_bytes": len(encoded),
        "bundle_sha256": hashlib.sha256(encoded).hexdigest(),
        "elapsed_seconds": elapsed_seconds,
        "peak_rss_bytes": _peak_rss_bytes(),
    }


def _run_parent(args: argparse.Namespace) -> dict[str, Any]:
    source = args.input.expanduser().resolve()
    artifact_root = args.artifact_root.expanduser().resolve()
    artifact_path = (
        artifact_root / args.artifact_key[:2] / f"{args.artifact_key}.json.gz"
    )
    access_path = (
        artifact_root / args.artifact_key[:2] / f"{args.artifact_key}.access.zip"
    )
    results: list[dict[str, Any]] = []
    for chapter_index in args.chapter_index:
        command = [
            sys.executable,
            str(Path(__file__).resolve()),
            "--worker",
            "--input",
            str(source),
            "--artifact-root",
            str(artifact_root),
            "--artifact-key",
            args.artifact_key,
            "--chapter-index",
            str(chapter_index),
            "--mode",
            args.mode,
            "--output",
            str(args.output),
        ]
        completed = subprocess.run(
            command,
            check=False,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        if completed.returncode != 0:
            raise RuntimeError(
                f"EPUB random-access worker failed for chapter {chapter_index}: "
                f"{(completed.stderr or completed.stdout)[-2000:]}"
            )
        results.append(json.loads(completed.stdout.strip().splitlines()[-1]))

    artifact_bytes = artifact_path.stat().st_size
    access_bytes = access_path.stat().st_size if access_path.is_file() else 0
    return {
        "schema_version": 1,
        "mode": args.mode,
        "source": str(source),
        "artifact_key": args.artifact_key,
        "artifact_bytes": artifact_bytes,
        "access_bytes": access_bytes,
        "access_ratio": access_bytes / artifact_bytes if artifact_bytes else None,
        "results": results,
    }


def main() -> int:
    args = _parse_args()
    payload = _run_worker(args) if args.worker else _run_parent(args)
    if not args.worker:
        output = args.output.expanduser().resolve()
        output.parent.mkdir(parents=True, exist_ok=True)
        temporary = output.with_suffix(f"{output.suffix}.tmp")
        temporary.write_text(
            json.dumps(payload, ensure_ascii=False, sort_keys=True) + "\n",
            encoding="utf-8",
            newline="\n",
        )
        temporary.replace(output)
    print(json.dumps(payload, ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
