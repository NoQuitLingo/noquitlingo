from __future__ import annotations

import argparse
import asyncio
import json
from datetime import datetime, timezone
from pathlib import Path
from time import perf_counter
from typing import Any, Callable
from urllib.parse import quote

import httpx

from noquitlingo_dictionary.benchmarking import (
    build_benchmark_corpus_diversity_report,
    get_benchmark_corpus,
    summarize_samples,
)


DEFAULT_OUTPUT = Path("tmp/dictionary-service-api-benchmark.json")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Benchmark dictionary-service source-registry HTTP lookup"
    )
    parser.add_argument("--base-url", default="http://127.0.0.1:8011")
    parser.add_argument("--api-key", default="")
    parser.add_argument("--source", default="all")
    parser.add_argument("--word", action="append", default=None)
    parser.add_argument("--repeat", type=int, default=3)
    parser.add_argument("--concurrency", type=int, default=8)
    parser.add_argument("--timeout-seconds", type=float, default=10.0)
    parser.add_argument("--output-json", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument(
        "--fail-on-corpus-diversity",
        action="store_true",
        help="Exit non-zero when the benchmark word list misses required categories.",
    )
    return parser.parse_args()


async def run_benchmark(
    args: argparse.Namespace,
    *,
    client_factory: Callable[[], httpx.AsyncClient] | None = None,
) -> dict[str, Any]:
    if client_factory is None:

        def client_factory() -> httpx.AsyncClient:
            return httpx.AsyncClient(
                base_url=str(args.base_url).rstrip("/"),
                timeout=args.timeout_seconds,
                headers=_headers(args),
            )

    async with client_factory() as client:
        sources_payload = await _fetch_sources(client)
        available_sources = sources_payload.get("items", [])
        available_ids = [item["source_id"] for item in available_sources]
        requested_ids = available_ids if args.source == "all" else [args.source]
        sources_by_id = {item["source_id"]: item for item in available_sources}
        words = args.word or _default_words()
        corpus_diversity = build_benchmark_corpus_diversity_report(words)

        per_source: dict[str, Any] = {}
        for source_id in requested_ids:
            per_source[source_id] = await _benchmark_source(
                client=client,
                source=sources_by_id.get(source_id),
                source_id=source_id,
                words=words,
                repeat=args.repeat,
                concurrency=args.concurrency,
            )

    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "base_url": str(args.base_url).rstrip("/"),
        "requested": {
            "source": args.source,
            "repeat": args.repeat,
            "concurrency": args.concurrency,
            "timeout_seconds": args.timeout_seconds,
            "word_count": len(words),
        },
        "corpus_diversity": corpus_diversity,
        "available_sources": available_ids,
        "sources": per_source,
    }


async def _fetch_sources(client: httpx.AsyncClient) -> dict[str, Any]:
    response = await client.get("/api/dictionary/sources")
    response.raise_for_status()
    payload = response.json()
    if not isinstance(payload, dict) or not isinstance(payload.get("items"), list):
        raise ValueError("dictionary source list response must contain an items list")
    return payload


async def _benchmark_source(
    *,
    client: httpx.AsyncClient,
    source: dict[str, Any] | None,
    source_id: str,
    words: list[str],
    repeat: int,
    concurrency: int,
) -> dict[str, Any]:
    if source is None:
        return {
            "source_id": source_id,
            "skipped": True,
            "reason": "source not found in /api/dictionary/sources",
        }
    if "entry" not in source.get("capabilities", []):
        return {
            "source_id": source_id,
            "skipped": True,
            "reason": "source does not expose entry lookup capability",
            "capabilities": source.get("capabilities", []),
        }

    repeated_words = [word for word in words for _ in range(repeat)]
    sequential = [
        await _time_lookup(client, source_id, word) for word in repeated_words
    ]

    same_word = _same_word(words)
    same_word_results = await asyncio.gather(
        *[_time_lookup(client, source_id, same_word) for _ in range(concurrency)]
    )
    batch_words = words[:concurrency]
    batch_results = await asyncio.gather(
        *[_time_lookup(client, source_id, word) for word in batch_words]
    )

    return {
        "source_id": source_id,
        "display_name": source.get("display_name"),
        "status": source.get("status"),
        "capabilities": source.get("capabilities", []),
        "entry_count": source.get("entry_count"),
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
    }


async def _time_lookup(
    client: httpx.AsyncClient, source_id: str, word: str
) -> dict[str, Any]:
    started_at = perf_counter()
    encoded_source = quote(source_id, safe="")
    encoded_word = quote(word, safe="")
    try:
        response = await client.get(
            f"/api/dictionary/sources/{encoded_source}/lookup/{encoded_word}"
        )
        elapsed_ms = (perf_counter() - started_at) * 1000
        found = False
        if response.status_code == 200:
            try:
                payload = response.json()
                found = bool(payload.get("found"))
            except Exception:
                found = False
        return {
            "word": word,
            "found": found,
            "ok": response.status_code == 200,
            "status_code": response.status_code,
            "latency_ms": elapsed_ms,
            "payload_size_bytes": len(response.content),
            "error": None if response.status_code == 200 else response.text[:500],
        }
    except Exception as exc:
        elapsed_ms = (perf_counter() - started_at) * 1000
        return {
            "word": word,
            "found": False,
            "ok": False,
            "status_code": None,
            "latency_ms": elapsed_ms,
            "payload_size_bytes": 0,
            "error": type(exc).__name__,
        }


def _aggregate_lookup_results(results: list[dict[str, Any]]) -> dict[str, Any]:
    latencies = [float(item["latency_ms"]) for item in results]
    payload_sizes = [int(item["payload_size_bytes"]) for item in results]
    slowest = sorted(results, key=lambda item: float(item["latency_ms"]), reverse=True)
    largest = sorted(
        results, key=lambda item: int(item["payload_size_bytes"]), reverse=True
    )
    status_counts: dict[str, int] = {}
    for item in results:
        key = str(item["status_code"]) if item["status_code"] is not None else "error"
        status_counts[key] = status_counts.get(key, 0) + 1
    total = len(results)
    error_count = sum(1 for item in results if not item["ok"])
    return {
        "summary": summarize_samples(latencies),
        "found_count": sum(1 for item in results if item["found"]),
        "miss_count": sum(1 for item in results if item["ok"] and not item["found"]),
        "error_count": error_count,
        "error_rate": (error_count / total) if total else 0,
        "status_counts": status_counts,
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


def _headers(args: argparse.Namespace) -> dict[str, str]:
    api_key = str(args.api_key or "").strip()
    return {"X-Dictionary-Service-Key": api_key} if api_key else {}


def _default_words() -> list[str]:
    corpus = get_benchmark_corpus().sources["collins"]
    return list(dict.fromkeys((*corpus.representative_words, *corpus.batch_words)))


def _same_word(words: list[str]) -> str:
    for candidate in ("run", "dictionary", "hello"):
        if candidate in words:
            return candidate
    return words[0]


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
            f"miss={sequential['miss_count']} errors={sequential['error_count']} "
            f"p50={summary['p50_ms']:.2f}ms p95={summary['p95_ms']:.2f}ms "
            f"p99={summary['p99_ms']:.2f}ms max={summary['max_ms']:.2f}ms"
        )
    if args.fail_on_corpus_diversity and not diversity["passed"]:
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
