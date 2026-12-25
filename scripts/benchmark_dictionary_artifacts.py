from __future__ import annotations

import argparse
import asyncio
import json
from datetime import datetime, timezone
from pathlib import Path
from time import perf_counter

from noquitlingo_dictionary.artifacts import (
    DictionarySourceNotFoundError,
    DictionarySourceRegistry,
)
from noquitlingo_dictionary.benchmarking import (
    build_benchmark_corpus_diversity_report,
    get_benchmark_corpus,
    get_benchmark_word_profiles,
    get_benchmark_words,
    summarize_samples,
)
from noquitlingo_dictionary.artifacts.validation import count_entry_semantic_elements


DEFAULT_OUTPUT = Path("tmp/dictionary-artifact-benchmark.json")


def _artifact_size_bytes(source_dir: Path) -> int:
    if not source_dir.exists():
        return 0
    return sum(path.stat().st_size for path in source_dir.rglob("*") if path.is_file())


async def _time_lookup(
    registry: DictionarySourceRegistry,
    source_id: str,
    word: str,
    capability: str,
) -> dict[str, object]:
    started_at = perf_counter()
    result = (
        await registry.lookup_html(source_id, word)
        if capability == "html"
        else await registry.lookup(source_id, word)
    )
    elapsed_ms = (perf_counter() - started_at) * 1000
    payload_size = (
        getattr(result, "html_size_bytes", None)
        if capability == "html"
        else getattr(result, "payload_size_bytes", None)
    )
    return {
        "word": word,
        "found": result.found,
        "latency_ms": elapsed_ms,
        "payload_size_bytes": payload_size or 0,
    }


def _aggregate_lookup_results(results: list[dict[str, object]]) -> dict[str, object]:
    latencies = [float(item["latency_ms"]) for item in results]
    payload_sizes = [int(item["payload_size_bytes"]) for item in results]
    slowest = sorted(results, key=lambda item: float(item["latency_ms"]), reverse=True)
    largest = sorted(
        results, key=lambda item: int(item["payload_size_bytes"]), reverse=True
    )
    return {
        "summary": summarize_samples(latencies),
        "found_count": sum(1 for item in results if item["found"]),
        "miss_count": sum(1 for item in results if not item["found"]),
        "payload_size": {
            "max_bytes": max(payload_sizes) if payload_sizes else 0,
            "mean_bytes": (sum(payload_sizes) / len(payload_sizes))
            if payload_sizes
            else 0,
        },
        "slowest_words": slowest[:10],
        "largest_payload_words": largest[:10],
        "words": results,
    }


async def _benchmark_source(
    registry: DictionarySourceRegistry,
    artifact_dir: Path,
    source_id: str,
    words: list[str],
    repeat: int,
    concurrency: int,
) -> dict[str, object]:
    try:
        source = await registry.get_source(source_id)
    except (DictionarySourceNotFoundError, ValueError):
        return {"source_id": source_id, "skipped": True, "reason": "source not found"}
    capability = "entry" if "entry" in source.capabilities else "html"
    if capability not in source.capabilities:
        return {
            "source_id": source_id,
            "skipped": True,
            "reason": "source has neither entry nor html lookup capability",
        }

    repeated_words = [word for word in words for _ in range(repeat)]
    sequential = [
        await _time_lookup(registry, source_id, word, capability)
        for word in repeated_words
    ]

    same_word = "run" if "run" in words else words[0]
    same_word_results = await asyncio.gather(
        *[
            _time_lookup(registry, source_id, same_word, capability)
            for _ in range(concurrency)
        ]
    )
    batch_words = words[:concurrency]
    batch_results = await asyncio.gather(
        *[_time_lookup(registry, source_id, word, capability) for word in batch_words]
    )
    semantic_summary = await _semantic_summary(
        registry=registry,
        source_id=source_id,
        words=words,
        capability=capability,
    )

    return {
        "source_id": source_id,
        "display_name": source.display_name,
        "status": source.status,
        "lookup_capability": capability,
        "entry_count": source.entry_count,
        "artifact_size_bytes": _artifact_size_bytes(artifact_dir / source_id),
        "sequential": _aggregate_lookup_results(sequential),
        "concurrent_same_word": {
            "word": same_word,
            "concurrency": concurrency,
            **_aggregate_lookup_results(same_word_results),
        },
        "concurrent_batch": {
            "batch_words": batch_words,
            "concurrency": len(batch_words),
            **_aggregate_lookup_results(batch_results),
        },
        "semantic_summary": semantic_summary,
    }


def _default_words() -> list[str]:
    corpus = get_benchmark_corpus().sources["collins"]
    return list(dict.fromkeys((*corpus.representative_words, *corpus.batch_words)))


def _resolve_words(args: argparse.Namespace) -> list[str]:
    words: list[str] = []
    word_profile = getattr(args, "word_profile", None)
    if word_profile:
        words.extend(get_benchmark_words(word_profile))
    if args.word:
        words.extend(args.word)
    if not words:
        words.extend(_default_words())
    return list(dict.fromkeys(words))


async def _semantic_summary(
    *,
    registry: DictionarySourceRegistry,
    source_id: str,
    words: list[str],
    capability: str,
) -> dict[str, object] | None:
    if capability != "entry":
        return None

    totals: dict[str, int] = {}
    words_with_fields: dict[str, int] = {}
    found_entry_count = 0
    for word in dict.fromkeys(words):
        result = await registry.lookup(source_id, word)
        if not result.found or result.entry is None:
            continue
        found_entry_count += 1
        counts = count_entry_semantic_elements(result.entry)
        for name, count in counts.items():
            value = int(count)
            totals[name] = totals.get(name, 0) + value
            if value > 0:
                words_with_fields[name] = words_with_fields.get(name, 0) + 1

    return {
        "found_entry_count": found_entry_count,
        "field_totals": dict(sorted(totals.items())),
        "words_with_fields": dict(sorted(words_with_fields.items())),
    }


async def run_benchmark(args: argparse.Namespace) -> dict[str, object]:
    registry = DictionarySourceRegistry(
        artifact_dir=args.artifact_dir,
        cache_max_size=args.cache_max_size,
    )
    sources_response = await registry.list_sources()
    available_ids = [item.source_id for item in sources_response.items]
    requested_ids = available_ids if args.source == "all" else [args.source]
    words = _resolve_words(args)
    corpus_diversity = build_benchmark_corpus_diversity_report(words)

    per_source = {}
    for source_id in requested_ids:
        per_source[source_id] = await _benchmark_source(
            registry=registry,
            artifact_dir=args.artifact_dir,
            source_id=source_id,
            words=words,
            repeat=args.repeat,
            concurrency=args.concurrency,
        )

    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "artifact_dir": str(args.artifact_dir),
        "requested": {
            "source": args.source,
            "repeat": args.repeat,
            "concurrency": args.concurrency,
            "word_count": len(words),
            "word_profile": getattr(args, "word_profile", None),
        },
        "corpus_diversity": corpus_diversity,
        "available_sources": available_ids,
        "sources": per_source,
    }


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Benchmark compiled dictionary artifact lookup"
    )
    parser.add_argument(
        "--artifact-dir", type=Path, default=Path("dictionary-artifacts")
    )
    parser.add_argument("--source", default="all")
    parser.add_argument("--word", action="append", default=None)
    parser.add_argument(
        "--word-profile",
        choices=get_benchmark_word_profiles(),
        default=None,
        help="Append a maintained benchmark word profile to the requested words.",
    )
    parser.add_argument("--repeat", type=int, default=3)
    parser.add_argument("--concurrency", type=int, default=8)
    parser.add_argument("--cache-max-size", type=int, default=500)
    parser.add_argument("--output-json", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument(
        "--fail-on-corpus-diversity",
        action="store_true",
        help="Exit non-zero when the benchmark word list misses required categories.",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    report = asyncio.run(run_benchmark(args))
    args.output_json.parent.mkdir(parents=True, exist_ok=True)
    args.output_json.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"Wrote JSON report to {args.output_json}")
    diversity = report["corpus_diversity"]
    if not diversity["passed"]:
        missing = ", ".join(diversity["missing_categories"])
        print(f"Benchmark corpus diversity failed: {missing}")
    for source_id, result in report["sources"].items():
        if result.get("skipped"):
            print(f"[{source_id}] skipped: {result['reason']}")
            continue
        sequential = result["sequential"]
        summary = sequential["summary"]
        print(
            f"[{source_id}] found={sequential['found_count']} "
            f"miss={sequential['miss_count']} p50={summary['p50_ms']:.2f}ms "
            f"p95={summary['p95_ms']:.2f}ms p99={summary['p99_ms']:.2f}ms "
            f"max={summary['max_ms']:.2f}ms"
        )
    if args.fail_on_corpus_diversity and not diversity["passed"]:
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
