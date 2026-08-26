from __future__ import annotations

import argparse
import hashlib
import importlib
import json
import os
import re
import subprocess
import sys
import time
import types
from collections.abc import Iterable
from pathlib import Path
from typing import Any


_PROVIDER_MODULE_PATH = "app/services/content_providers/epub_provider.py"
_REPO_ROOT = Path(__file__).resolve().parents[2]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))
_WS_RE = re.compile(r"\s+")
_WORD_RE = re.compile(r"[A-Za-z]+(?:['-][A-Za-z]+)?")


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--revision", required=True)
    parser.add_argument("--content-root", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    return parser.parse_args()


def _load_provider_type(revision: str) -> type[Any]:
    if revision == "current":
        module = importlib.import_module(
            "app.services.content_providers.epub_provider"
        )
        return module.EpubProvider

    source = subprocess.run(
        ["git", "show", f"{revision}:{_PROVIDER_MODULE_PATH}"],
        cwd=_REPO_ROOT,
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
    ).stdout
    module_name = (
        "app.services.content_providers.epub_provider_ab_"
        + re.sub(r"[^a-zA-Z0-9_]", "_", revision)
    )
    module = types.ModuleType(module_name)
    module.__file__ = f"git:{revision}:{_PROVIDER_MODULE_PATH}"
    module.__package__ = "app.services.content_providers"
    sys.modules[module_name] = module
    exec(compile(source, module.__file__, "exec"), module.__dict__)
    return module.EpubProvider


def _iter_inputs(content_root: Path) -> list[tuple[str, Path]]:
    roots = (
        (content_root / "downloads" / "reading", ""),
        (content_root / "cache" / "converted-epub", "local-cache"),
    )
    inputs: list[tuple[str, Path]] = []
    for root, prefix in roots:
        if not root.is_dir():
            continue
        for path in sorted(root.rglob("*.epub"), key=lambda value: str(value).lower()):
            relative = path.relative_to(root).as_posix()
            filename = f"{prefix}/{relative}" if prefix else relative
            inputs.append((filename, path))
    return inputs


def _hash_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _normalize_text(value: Any) -> str:
    return _WS_RE.sub(" ", str(value or "")).strip()


def _hash_text(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _model_value(value: Any) -> Any:
    if hasattr(value, "value"):
        return value.value
    return value


def _block_payload(block: Any) -> dict[str, Any]:
    if hasattr(block, "model_dump"):
        payload = block.model_dump(mode="json")
    elif isinstance(block, dict):
        payload = dict(block)
    else:
        payload = {
            key: getattr(block, key, None)
            for key in (
                "type",
                "text",
                "sentences",
                "image_path",
                "alt",
                "caption",
                "source_fragment",
                "anchor_id",
            )
        }
    payload["type"] = _model_value(payload.get("type"))
    return payload


def _article_payload(
    article: dict[str, Any],
) -> tuple[dict[str, Any], list[str], str]:
    blocks = [_block_payload(block) for block in article.get("blocks") or []]
    full_text = _normalize_text(article.get("full_text"))
    if not full_text:
        full_text = _normalize_text(
            " ".join(
                str(block.get("text") or "")
                for block in blocks
                if block.get("type") != "image"
            )
        )
    image_paths = sorted(
        {
            str(block.get("image_path"))
            for block in blocks
            if block.get("image_path")
        }
    )
    fields = (
        "title",
        "href",
        "document_path",
        "spine_index",
        "physical_article_index",
        "toc_href",
        "start_fragment",
        "end_fragment",
        "split_strategy",
        "fallback_strategy",
        "physical_sentence_start",
        "physical_sentence_end",
        "physical_sentence_count",
        "logical_sentence_start",
        "logical_sentence_end",
        "unit_model_version",
        "parse_quality_status",
        "content_profile",
    )
    payload = {field: article.get(field) for field in fields}
    payload.update(
        {
            "text_sha256": _hash_text(full_text),
            "text_length": len(full_text),
            "word_count": len(_WORD_RE.findall(full_text)),
            "block_count": len(blocks),
            "sentence_count": sum(
                len(block.get("sentences") or []) for block in blocks
            ),
            "block_type_counts": _count_values(
                str(block.get("type") or "unknown") for block in blocks
            ),
            "image_paths": image_paths,
        }
    )
    return payload, image_paths, full_text


def _count_values(values: Iterable[str]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for value in values:
        counts[value] = counts.get(value, 0) + 1
    return dict(sorted(counts.items()))


def _flatten_toc(items: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    flattened: list[dict[str, Any]] = []
    for item in items:
        flattened.append(
            {
                "title": item.get("title"),
                "href": item.get("href"),
                "fragment": item.get("fragment"),
                "source_id": item.get("source_id"),
                "chapter_index": item.get("chapter_index"),
            }
        )
        flattened.extend(_flatten_toc(item.get("children") or []))
    return flattened


def _asset_payload(provider: Any, filename: str, paths: Iterable[str]) -> dict[str, Any]:
    assets: list[dict[str, Any]] = []
    for path in sorted(set(paths)):
        started = time.perf_counter()
        result = provider.get_image(filename, path)
        elapsed = time.perf_counter() - started
        if result is None:
            assets.append(
                {"path": path, "ok": False, "elapsed_seconds": elapsed}
            )
            continue
        content, media_type = result
        assets.append(
            {
                "path": path,
                "ok": True,
                "size": len(content),
                "sha256": hashlib.sha256(content).hexdigest(),
                "media_type": media_type,
                "elapsed_seconds": elapsed,
            }
        )
    return {
        "referenced_count": len(assets),
        "readable_count": sum(1 for asset in assets if asset["ok"]),
        "assets": assets,
    }


def _book_payload(provider: Any, filename: str, path: Path) -> dict[str, Any]:
    started = time.perf_counter()
    articles = provider.get_articles(filename)
    parse_seconds = time.perf_counter() - started
    report = provider.get_parse_report(filename)
    toc = _flatten_toc(provider.get_toc(filename))

    article_payloads: list[dict[str, Any]] = []
    image_paths: list[str] = []
    normalized_article_texts: list[str] = []
    full_text_parts: list[str] = []
    for article in articles:
        payload, article_images, normalized_text = _article_payload(article)
        article_payloads.append(payload)
        image_paths.extend(article_images)
        normalized_article_texts.append(normalized_text)
        full_text_parts.append(
            f"{payload['title'] or ''}\n{payload['text_sha256']}\n{payload['text_length']}"
        )

    from app.services.content.reading.epub_index_builder import (
        build_epub_unit_index_entries,
    )

    index_entries = build_epub_unit_index_entries(provider, filename)
    index_detail_fields = (
        "filename",
        "article_index",
        "sentence_count",
        "word_count",
        "unit_model_version",
        "href",
        "document_path",
        "spine_index",
        "physical_article_index",
        "toc_href",
        "start_fragment",
        "end_fragment",
        "split_strategy",
        "physical_sentence_start",
        "physical_sentence_end",
        "physical_sentence_count",
        "logical_sentence_start",
        "logical_sentence_end",
        "fallback_strategy",
        "source_file_title",
        "epub_parse_quality_status",
    )
    index_payload = [
        {
            "source_id": entry.get("source_id"),
            "unit_index": entry.get("unit_index"),
            "title": entry.get("title"),
            "word_count": entry.get("word_count"),
            "detail_json": {
                key: entry.get("detail_json", {}).get(key)
                for key in index_detail_fields
                if key in (entry.get("detail_json") or {})
            },
        }
        for entry in index_entries
    ]
    normalized_book_text = _normalize_text(" ".join(normalized_article_texts))
    return {
        "kind": "book",
        "filename": filename,
        "size": path.stat().st_size,
        "sha256": _hash_file(path),
        "book_id": provider.get_book_id(filename),
        "parse_seconds": parse_seconds,
        "article_count": len(article_payloads),
        "articles": article_payloads,
        "article_signature_sha256": _hash_text("\n".join(full_text_parts)),
        "book_text_sha256": _hash_text(normalized_book_text),
        "book_text_length": len(normalized_book_text),
        "total_text_length": sum(item["text_length"] for item in article_payloads),
        "total_word_count": sum(item["word_count"] for item in article_payloads),
        "total_sentence_count": sum(
            item["sentence_count"] for item in article_payloads
        ),
        "parse_report": report,
        "toc_count": len(toc),
        "toc": toc,
        "index_entries": index_payload,
        "assets": _asset_payload(provider, filename, image_paths),
    }


def main() -> int:
    args = _parse_args()
    content_root = args.content_root.resolve()
    os.environ["CONTENT_ROOT"] = str(content_root)
    os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")

    provider_type = _load_provider_type(args.revision)
    provider = provider_type()
    inputs = _iter_inputs(content_root)
    args.output.parent.mkdir(parents=True, exist_ok=True)

    summary = {
        "kind": "summary",
        "revision": args.revision,
        "input_count": len(inputs),
        "started_at_epoch": time.time(),
    }
    successes = 0
    failures = 0
    with args.output.open("w", encoding="utf-8", newline="\n") as output:
        output.write(json.dumps(summary, ensure_ascii=False) + "\n")
        output.flush()
        for index, (filename, path) in enumerate(inputs, start=1):
            started = time.perf_counter()
            try:
                payload = _book_payload(provider, filename, path)
                successes += 1
                status = (
                    payload.get("parse_report", {}).get("quality_status")
                    or "unknown"
                )
                units = payload["article_count"]
            except Exception as exc:
                failures += 1
                payload = {
                    "kind": "book",
                    "filename": filename,
                    "size": path.stat().st_size,
                    "sha256": _hash_file(path),
                    "error_type": type(exc).__name__,
                    "error": str(exc),
                }
                status = f"error:{type(exc).__name__}"
                units = 0
            output.write(json.dumps(payload, ensure_ascii=False, default=str) + "\n")
            output.flush()
            elapsed = time.perf_counter() - started
            print(
                f"[{index}/{len(inputs)}] {status} units={units} "
                f"seconds={elapsed:.2f} {filename}",
                flush=True,
            )

        completed = {
            "kind": "completed",
            "revision": args.revision,
            "input_count": len(inputs),
            "success_count": successes,
            "failure_count": failures,
            "completed_at_epoch": time.time(),
        }
        output.write(json.dumps(completed, ensure_ascii=False) + "\n")
    print(json.dumps(completed, ensure_ascii=False), flush=True)
    return 0 if failures == 0 else 2


if __name__ == "__main__":
    raise SystemExit(main())
