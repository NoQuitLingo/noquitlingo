from __future__ import annotations

import argparse
import gc
import json
import os
import sys
import time
from pathlib import Path
from typing import Any

from _core import alternating_order, median
from _epub_runner import _book_payload, _iter_inputs, _load_provider_type


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--content-root", type=Path, required=True)
    parser.add_argument("--baseline-ref", required=True)
    parser.add_argument("--candidate-ref", required=True)
    parser.add_argument("--comparison", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--rounds", type=int, default=4)
    parser.add_argument("--sample-count", type=int, default=5)
    parser.add_argument("--file", action="append", default=[])
    return parser.parse_args()


def _is_unchanged(book: dict[str, Any]) -> bool:
    if book.get("old_error") or book.get("new_error"):
        return False
    articles = book["articles"]
    assets = book["assets"]
    toc = book["toc"]
    return bool(
        toc["structure_equal"]
        and not articles["moved"]
        and not articles["text_changed"]
        and not articles["unmatched_old"]
        and not articles["unmatched_new"]
        and articles["old_count"] == articles["new_count"]
        and not assets["removed_paths"]
        and not assets["added_paths"]
        and not assets["changed"]
    )


def _select_files(
    comparison_path: Path, *, requested: list[str], sample_count: int
) -> list[str]:
    if requested:
        return list(dict.fromkeys(requested))
    books = json.loads(comparison_path.read_text(encoding="utf-8"))["books"]
    eligible = sorted(
        (book for book in books if _is_unchanged(book)),
        key=lambda book: float(book["performance"]["old_seconds"]),
    )
    if not eligible:
        raise RuntimeError(
            "No unchanged EPUBs are available for automatic performance sampling; "
            "pass one or more --file values."
        )
    count = min(max(sample_count, 1), len(eligible))
    if count == 1:
        return [str(eligible[len(eligible) // 2]["filename"])]
    indexes = {
        round(position * (len(eligible) - 1) / (count - 1))
        for position in range(count)
    }
    return [str(eligible[index]["filename"]) for index in sorted(indexes)]


def _clear_provider_cache(provider_type: type[Any]) -> None:
    module = sys.modules.get(provider_type.__module__)
    cache = getattr(module, "_epub_cache", None)
    if cache is not None and hasattr(cache, "clear"):
        cache.clear()


def _run_once(
    provider_type: type[Any], *, filename: str, path: Path
) -> dict[str, Any]:
    gc.collect()
    _clear_provider_cache(provider_type)
    provider = provider_type()
    started = time.perf_counter()
    payload = _book_payload(provider, filename, path)
    return {
        "wall_seconds": time.perf_counter() - started,
        "parse_seconds": float(payload["parse_seconds"]),
        "article_count": int(payload["article_count"]),
        "sentence_count": int(payload["total_sentence_count"]),
        "word_count": int(payload["total_word_count"]),
        "readable_assets": int(payload["assets"]["readable_count"]),
        "book_text_sha256": payload["book_text_sha256"],
    }


def main() -> int:
    args = _parse_args()
    if args.rounds < 1:
        raise ValueError("--rounds must be positive")
    content_root = args.content_root.resolve()
    os.environ["CONTENT_ROOT"] = str(content_root)
    os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite:///:memory:")
    input_paths = dict(_iter_inputs(content_root))
    selected = _select_files(
        args.comparison,
        requested=args.file,
        sample_count=args.sample_count,
    )
    missing = [filename for filename in selected if filename not in input_paths]
    if missing:
        raise RuntimeError(f"Selected EPUB inputs are unavailable: {missing}")

    labels = ("baseline", "candidate")
    provider_types = {
        "baseline": _load_provider_type(args.baseline_ref),
        "candidate": _load_provider_type(args.candidate_ref),
    }
    records: list[dict[str, Any]] = []
    for filename in selected:
        path = input_paths[filename]
        for label in labels:
            _run_once(provider_types[label], filename=filename, path=path)
        timings: dict[str, list[dict[str, Any]]] = {label: [] for label in labels}
        for round_index in range(args.rounds):
            for label in alternating_order(labels, round_index):
                result = _run_once(
                    provider_types[label], filename=filename, path=path
                )
                result["round"] = round_index + 1
                timings[label].append(result)
                print(
                    f"file={filename} round={round_index + 1} label={label} "
                    f"parse={result['parse_seconds']:.4f}s "
                    f"wall={result['wall_seconds']:.4f}s",
                    flush=True,
                )
        baseline_parse = median(
            item["parse_seconds"] for item in timings["baseline"]
        )
        candidate_parse = median(
            item["parse_seconds"] for item in timings["candidate"]
        )
        baseline_wall = median(
            item["wall_seconds"] for item in timings["baseline"]
        )
        candidate_wall = median(
            item["wall_seconds"] for item in timings["candidate"]
        )
        records.append(
            {
                "filename": filename,
                "size": path.stat().st_size,
                "timings": timings,
                "summary": {
                    "baseline_median_parse_seconds": baseline_parse,
                    "candidate_median_parse_seconds": candidate_parse,
                    "candidate_over_baseline_parse": candidate_parse
                    / baseline_parse,
                    "baseline_median_wall_seconds": baseline_wall,
                    "candidate_median_wall_seconds": candidate_wall,
                    "candidate_over_baseline_wall": candidate_wall / baseline_wall,
                },
            }
        )

    ratios = [
        float(record["summary"]["candidate_over_baseline_parse"])
        for record in records
    ]
    report = {
        "baseline_ref": args.baseline_ref,
        "candidate_ref": args.candidate_ref,
        "rounds": args.rounds,
        "sample_count": len(records),
        "records": records,
        "summary": {
            "median_candidate_over_baseline_parse": median(ratios),
            "min_candidate_over_baseline_parse": min(ratios),
            "max_candidate_over_baseline_parse": max(ratios),
        },
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    print(json.dumps(report["summary"], ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
