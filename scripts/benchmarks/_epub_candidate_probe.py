from __future__ import annotations

import argparse
import json
import os
import struct
import sys
import tempfile
import time
from pathlib import Path
from typing import Any


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Measure one production EPUB index candidate in a fresh process."
    )
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    return parser.parse_args()


def _peak_rss_bytes() -> int:
    try:
        import psutil

        memory = psutil.Process(os.getpid()).memory_info()
        peak = getattr(memory, "peak_wset", None)
        if peak is not None:
            return int(peak)
    except (ImportError, OSError):
        pass

    try:
        import resource

        peak = int(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
        return peak if os.uname().sysname == "Darwin" else peak * 1024
    except (AttributeError, ImportError, OSError):
        return 0


def _gzip_uncompressed_size(path: Path) -> int:
    with path.open("rb") as stream:
        stream.seek(-4, os.SEEK_END)
        return int(struct.unpack("<I", stream.read(4))[0])


def _run(epub_path: Path) -> dict[str, Any]:
    repository_root = Path(__file__).resolve().parents[2]
    if str(repository_root) not in sys.path:
        sys.path.insert(0, str(repository_root))

    from app.services.content.reading.epub_index_builder import (
        build_epub_index_candidate,
    )
    from app.services.content_providers.epub.artifact_store import (
        FilesystemEpubArtifactStore,
    )
    from app.services.content_providers.epub_provider import EpubProvider

    resolved = epub_path.expanduser().resolve()
    if not resolved.is_file():
        raise FileNotFoundError(resolved)

    started = time.perf_counter()
    with tempfile.TemporaryDirectory(prefix="epub-candidate-probe-") as temp_root:
        store = FilesystemEpubArtifactStore(temp_root)
        provider = EpubProvider(artifact_store=store)
        provider.EPUB_DIR = resolved.parent
        provider.LOCAL_CACHE_EPUB_DIR = resolved.parent
        candidate = build_epub_index_candidate(
            provider,
            f"local-cache/{resolved.name}",
        )
        artifact_key = str(candidate.parse_report.get("artifact_key") or "")
        if not artifact_key:
            raise RuntimeError("production candidate did not publish an artifact key")
        artifact_path = store._path(artifact_key)
        if not artifact_path.is_file():
            raise RuntimeError("production candidate artifact was not published")
        access_path = store.access_store.access_path(artifact_key)
        if not access_path.is_file():
            raise RuntimeError("production candidate access index was not published")
        elapsed_seconds = time.perf_counter() - started
        artifact_gzip_bytes = artifact_path.stat().st_size
        artifact_access_bytes = access_path.stat().st_size
        return {
            "schema_version": 1,
            "source_sha256": candidate.parse_report.get("source_sha256"),
            "source_item_id": candidate.source_item_id,
            "artifact_key": artifact_key,
            "article_count": candidate.article_count,
            "index_entry_count": len(candidate.entries),
            "parse_quality_status": candidate.parse_quality_status,
            "wall_seconds": elapsed_seconds,
            "peak_rss_bytes": _peak_rss_bytes(),
            "artifact_gzip_bytes": artifact_gzip_bytes,
            "artifact_envelope_bytes": _gzip_uncompressed_size(artifact_path),
            "artifact_access_bytes": artifact_access_bytes,
            "artifact_access_ratio": artifact_access_bytes / artifact_gzip_bytes,
        }


def main() -> int:
    args = _parse_args()
    result = _run(args.input)
    output = args.output.expanduser().resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = output.with_suffix(f"{output.suffix}.tmp")
    temporary.write_text(
        json.dumps(result, ensure_ascii=False, sort_keys=True) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    temporary.replace(output)
    print(json.dumps(result, ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
