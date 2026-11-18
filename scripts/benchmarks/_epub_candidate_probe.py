from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import struct
import sys
import tempfile
import time
from pathlib import Path
from typing import Any
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Measure one production EPUB index candidate in a fresh process."
    )
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--input", type=Path)
    source.add_argument("--synthetic-paragraphs", type=int)
    parser.add_argument("--max-rss-mib", type=int, default=0)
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
        sentence_digest = hashlib.sha256()
        sentence_count = 0
        for entry in candidate.entries:
            for sentence in entry.get("_migration_sentence_texts", []):
                sentence_digest.update(sentence.encode("utf-8") + b"\n")
                sentence_count += 1
        return {
            "schema_version": 1,
            "indexed_sentence_count": sentence_count,
            "indexed_sentence_sha256": sentence_digest.hexdigest(),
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


def _write_memory_fixture(path: Path, paragraphs: int) -> str:
    """Deterministic, public single-XHTML stress case with a text fidelity oracle."""
    if paragraphs <= 0:
        raise ValueError("synthetic paragraph count must be positive")
    digest = hashlib.sha256()
    with ZipFile(path, "w") as archive:

        def write(name, value):
            info = ZipInfo(name)
            info.compress_type = ZIP_DEFLATED
            archive.writestr(info, value)

        write("mimetype", "application/epub+zip")
        write(
            "META-INF/container.xml",
            '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
        )
        write(
            "book.opf",
            '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">memory-fixture</dc:identifier><dc:title>Memory fixture</dc:title><dc:language>en</dc:language></metadata><manifest><item id="body" href="body.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="body"/></spine></package>',
        )
        info = ZipInfo("body.xhtml")
        info.compress_type = ZIP_DEFLATED
        with archive.open(info, "w") as stream:
            stream.write(
                b'<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Memory fixture</title></head><body><h1>A long chapter</h1>'
            )
            for index in range(paragraphs):
                sentences = (
                    f"Paragraph {index} contains carefully preserved emphasis.",
                    "It has another sentence with strong text.",
                    "This is the final sentence.",
                )
                for sentence in sentences:
                    digest.update(sentence.encode("utf-8") + b"\n")
                stream.write(
                    f'<p id="p{index}">Paragraph {index} contains <em>carefully preserved emphasis</em>. It has another sentence with <strong>strong text</strong>. This is the final sentence.</p>'.encode(
                        "utf-8"
                    )
                )
            stream.write(b"</body></html>")
    return digest.hexdigest()


def main() -> int:
    args = _parse_args()
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
    from app.services.core.process_isolation import run_in_fresh_process

    with tempfile.TemporaryDirectory(prefix="epub-memory-fixture-") as temporary:
        path = args.input or Path(temporary) / "memory.epub"
        expected_digest = (
            _write_memory_fixture(path, args.synthetic_paragraphs)
            if args.synthetic_paragraphs is not None
            else None
        )
        result = (
            asyncio.run(
                run_in_fresh_process(
                    _run,
                    path,
                    max_rss_bytes=args.max_rss_mib * 1024 * 1024 or None,
                )
            )
            if args.max_rss_mib
            else _run(path)
        )
        if expected_digest is not None:
            if (
                result["indexed_sentence_count"] != args.synthetic_paragraphs * 3
                or result["indexed_sentence_sha256"] != expected_digest
            ):
                raise RuntimeError(
                    "oversized fixture lost, reordered, or changed indexed text"
                )
            result["text_fidelity"] = "pass"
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
