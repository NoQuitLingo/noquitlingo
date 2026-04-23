from __future__ import annotations

import argparse
import asyncio
import json
import logging
import sys
from contextlib import asynccontextmanager, contextmanager
from datetime import datetime, timezone
from pathlib import Path
from time import perf_counter
from typing import AsyncIterator, Iterator

from httpx import ASGITransport, AsyncClient
from lumoralingo_dictionary.benchmarking import get_benchmark_corpus, summarize_samples
from lumoralingo_dictionary.factories import create_local_query_service
from lumoralingo_dictionary.parsers.collins import collins_parser
from lumoralingo_dictionary.parsers.ldoce import ldoce_parser


REPO_ROOT = Path(__file__).resolve().parent.parent
FIXTURES_DIR = REPO_ROOT / "tests" / "fixtures"
DICTIONARY_BASE_DIR = REPO_ROOT / "resources" / "dictionaries"


def ensure_repo_root_on_path() -> None:
    repo_root = str(REPO_ROOT)
    if repo_root not in sys.path:
        sys.path.insert(0, repo_root)


def configure_benchmark_logging() -> None:
    for logger_name in (
        "httpx",
        "httpcore",
        "lumoralingo_dictionary.runtime.query",
        "lumoralingo_dictionary.runtime.backends",
        "lumoralingo_dictionary.parsers.collins",
    ):
        logging.getLogger(logger_name).setLevel(logging.WARNING)


def _load_fixture(source: str, word: str) -> str:
    return (FIXTURES_DIR / f"{source}_{word}.html").read_text(encoding="utf-8")


def _parse_word(source: str, word: str):
    html = _load_fixture(source, word)
    if source == "collins":
        return collins_parser.parse(html, word)
    return ldoce_parser.parse(html, word)


def _classify_source_name(name: str) -> str | None:
    lowered = name.lower()
    if "collins" in lowered:
        return "collins"
    if "ldoce" in lowered or "longman" in lowered:
        return "ldoce"
    return None


def detect_local_dictionary_sources(base_dir: Path) -> dict[str, int]:
    counts = {"collins": 0, "ldoce": 0}
    if not base_dir.exists():
        return counts

    for db_path in base_dir.rglob("*.db"):
        source = _classify_source_name(db_path.name)
        if source is None:
            continue
        counts[source] += 1

    return counts


def build_benchmark_report(
    requested: dict[str, object],
    detected_sources: dict[str, int],
    layers: dict[str, object],
) -> dict[str, object]:
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "requested": requested,
        "sources": detected_sources,
        "layers": layers,
    }


def _build_word_result(word: str, samples: list[float], found: bool) -> dict[str, object]:
    return {
        "word": word,
        "found": found,
        "samples_ms": samples,
        "summary": summarize_samples(samples),
    }


def _aggregate_word_results(
    *,
    layer: str,
    source: str,
    scenario: str,
    word_results: list[dict[str, object]],
    top: int,
) -> dict[str, object]:
    all_samples = [
        sample
        for result in word_results
        for sample in result["samples_ms"]  # type: ignore[index]
    ]
    return {
        "layer": layer,
        "source": source,
        "scenario": scenario,
        "word_count": len(word_results),
        "summary": summarize_samples(all_samples),
        "slowest_words": _rank_slowest_words(word_results, top),
        "words": word_results,
        "not_found_words": [result["word"] for result in word_results if not result["found"]],
    }


def _build_skipped_layer(layer: str, source: str, reason: str) -> dict[str, object]:
    return {
        "layer": layer,
        "source": source,
        "skipped": True,
        "reason": reason,
    }


def _get_query_words(source: str) -> tuple[str, ...]:
    corpus = get_benchmark_corpus().sources[source]
    return tuple(dict.fromkeys((*corpus.representative_words, *corpus.batch_words)))


async def _lookup_with_service(service, source: str, word: str):
    if source == "collins":
        return await service.lookup_collins(word)
    return await service.lookup_ldoce(word)


async def _time_lookup(service, source: str, word: str) -> tuple[float, bool]:
    started_at = perf_counter()
    result = await _lookup_with_service(service, source, word)
    elapsed_ms = (perf_counter() - started_at) * 1000
    return elapsed_ms, bool(result.found)


async def _benchmark_query_cold_word(base_dir: Path, source: str, word: str) -> dict[str, object]:
    service = create_local_query_service(base_dir=str(base_dir))
    elapsed_ms, found = await _time_lookup(service, source, word)
    return _build_word_result(word, [elapsed_ms], found)


async def _benchmark_query_hot_word(
    base_dir: Path,
    source: str,
    word: str,
    repeat: int,
) -> dict[str, object]:
    service = create_local_query_service(base_dir=str(base_dir))
    await _lookup_with_service(service, source, word)
    samples: list[float] = []
    found = False
    for _ in range(repeat):
        elapsed_ms, found = await _time_lookup(service, source, word)
        samples.append(elapsed_ms)
    return _build_word_result(word, samples, found)


async def run_query_benchmark(
    source: str,
    repeat: int,
    top: int,
    base_dir: Path,
    detected_sources: dict[str, int],
) -> dict[str, object]:
    if detected_sources.get(source, 0) == 0:
        return _build_skipped_layer(
            "query",
            source,
            f"no local {source} dictionary .db files found under {base_dir}",
        )

    words = _get_query_words(source)
    cold_results = [
        await _benchmark_query_cold_word(base_dir, source, word) for word in words
    ]
    hot_results = [
        await _benchmark_query_hot_word(base_dir, source, word, 1) for word in words
    ]
    repeated_results = [
        await _benchmark_query_hot_word(base_dir, source, word, repeat) for word in words
    ]

    cold_scenario = _aggregate_word_results(
        layer="query",
        source=source,
        scenario="cold",
        word_results=cold_results,
        top=top,
    )
    hot_scenario = _aggregate_word_results(
        layer="query",
        source=source,
        scenario="hot",
        word_results=hot_results,
        top=top,
    )
    repeated_scenario = _aggregate_word_results(
        layer="query",
        source=source,
        scenario="repeated",
        word_results=repeated_results,
        top=top,
    )

    same_word = "run" if "run" in words else words[0]
    same_word_service = create_local_query_service(base_dir=str(base_dir))
    same_word_concurrency = max(3, min(8, repeat))
    same_word_samples = await asyncio.gather(
        *[_time_lookup(same_word_service, source, same_word) for _ in range(same_word_concurrency)]
    )

    batch_words = list(words[: min(5, len(words))])
    batch_service = create_local_query_service(base_dir=str(base_dir))
    batch_samples = await asyncio.gather(
        *[_time_lookup(batch_service, source, word) for word in batch_words]
    )

    cold_mean = float(cold_scenario["summary"]["mean_ms"])  # type: ignore[index]
    hot_mean = float(hot_scenario["summary"]["mean_ms"])  # type: ignore[index]
    cache_speedup = (cold_mean / hot_mean) if hot_mean > 0 else None

    return {
        "layer": "query",
        "source": source,
        "dictionary_db_count": detected_sources[source],
        "cache_speedup_vs_hot": cache_speedup,
        "scenarios": {
            "cold": cold_scenario,
            "hot": hot_scenario,
            "repeated": repeated_scenario,
            "concurrent_same_word": {
                "word": same_word,
                "concurrency": same_word_concurrency,
                "summary": summarize_samples(
                    [elapsed_ms for elapsed_ms, _found in same_word_samples]
                ),
                "found_count": sum(1 for _elapsed_ms, found in same_word_samples if found),
            },
            "concurrent_batch": {
                "words": batch_words,
                "concurrency": len(batch_words),
                "summary": summarize_samples(
                    [elapsed_ms for elapsed_ms, _found in batch_samples]
                ),
                "found_count": sum(1 for _elapsed_ms, found in batch_samples if found),
            },
        },
    }


@asynccontextmanager
async def build_benchmark_client() -> AsyncIterator[AsyncClient]:
    ensure_repo_root_on_path()
    from app.main import app

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://benchmark",
    ) as client:
        yield client


@contextmanager
def _patched_router_query_service(service) -> Iterator[None]:
    from app.api.routers.learning import dictionary as router

    original_service = router.dictionary_query_service
    router.dictionary_query_service = service
    try:
        yield
    finally:
        router.dictionary_query_service = original_service


async def _time_api_lookup(client: AsyncClient, source: str, word: str, service) -> tuple[float, bool]:
    with _patched_router_query_service(service):
        started_at = perf_counter()
        response = await client.get(f"/api/dictionary/{source}/{word}")
        elapsed_ms = (perf_counter() - started_at) * 1000
    payload = response.json()
    return elapsed_ms, bool(payload.get("found"))


async def _benchmark_api_cold_word(
    client: AsyncClient,
    base_dir: Path,
    source: str,
    word: str,
) -> dict[str, object]:
    service = create_local_query_service(base_dir=str(base_dir))
    elapsed_ms, found = await _time_api_lookup(client, source, word, service)
    return _build_word_result(word, [elapsed_ms], found)


async def _benchmark_api_hot_word(
    client: AsyncClient,
    base_dir: Path,
    source: str,
    word: str,
    repeat: int,
) -> dict[str, object]:
    service = create_local_query_service(base_dir=str(base_dir))
    await _time_api_lookup(client, source, word, service)
    samples: list[float] = []
    found = False
    for _ in range(repeat):
        elapsed_ms, found = await _time_api_lookup(client, source, word, service)
        samples.append(elapsed_ms)
    return _build_word_result(word, samples, found)


async def run_api_benchmark(
    source: str,
    repeat: int,
    top: int,
    base_dir: Path,
    detected_sources: dict[str, int],
) -> dict[str, object]:
    if detected_sources.get(source, 0) == 0:
        return _build_skipped_layer(
            "api",
            source,
            f"no local {source} dictionary .db files found under {base_dir}",
        )

    words = _get_query_words(source)
    async with build_benchmark_client() as client:
        cold_results = [
            await _benchmark_api_cold_word(client, base_dir, source, word) for word in words
        ]
        hot_results = [
            await _benchmark_api_hot_word(client, base_dir, source, word, 1) for word in words
        ]
        repeated_results = [
            await _benchmark_api_hot_word(client, base_dir, source, word, repeat) for word in words
        ]

    cold_scenario = _aggregate_word_results(
        layer="api",
        source=source,
        scenario="cold",
        word_results=cold_results,
        top=top,
    )
    hot_scenario = _aggregate_word_results(
        layer="api",
        source=source,
        scenario="hot",
        word_results=hot_results,
        top=top,
    )
    repeated_scenario = _aggregate_word_results(
        layer="api",
        source=source,
        scenario="repeated",
        word_results=repeated_results,
        top=top,
    )

    cold_mean = float(cold_scenario["summary"]["mean_ms"])  # type: ignore[index]
    hot_mean = float(hot_scenario["summary"]["mean_ms"])  # type: ignore[index]
    cache_speedup = (cold_mean / hot_mean) if hot_mean > 0 else None

    return {
        "layer": "api",
        "source": source,
        "dictionary_db_count": detected_sources[source],
        "cache_speedup_vs_hot": cache_speedup,
        "scenarios": {
            "cold": cold_scenario,
            "hot": hot_scenario,
            "repeated": repeated_scenario,
        },
    }


def _benchmark_parser_word(source: str, word: str, repeat: int) -> dict[str, object]:
    samples: list[float] = []
    found = False
    for _ in range(repeat):
        started_at = perf_counter()
        result = _parse_word(source, word)
        elapsed_ms = (perf_counter() - started_at) * 1000
        samples.append(elapsed_ms)
        found = bool(result.found)

    return _build_word_result(word, samples, found)


def _rank_slowest_words(word_results: list[dict[str, object]], top: int) -> list[dict[str, object]]:
    ranked = sorted(
        word_results,
        key=lambda result: float(result["summary"]["p95_ms"]),  # type: ignore[index]
        reverse=True,
    )
    return ranked[:top]


def run_parser_benchmark(source: str, repeat: int, top: int) -> dict[str, object]:
    corpus = get_benchmark_corpus().sources[source]
    words = corpus.parser_fixture_words
    word_results = [_benchmark_parser_word(source, word, repeat) for word in words]

    return {
        "layer": "parser",
        "source": source,
        "repeat": repeat,
        "word_count": len(words),
        **_aggregate_word_results(
            layer="parser",
            source=source,
            scenario="fixture_parse",
            word_results=word_results,
            top=top,
        ),
    }


def _print_word_scenario_summary(label: str, result: dict[str, object]) -> None:
    summary = result["summary"]
    print(
        f"[{label}] words={result['word_count']} "
        f"p50={summary['p50_ms']:.2f}ms p95={summary['p95_ms']:.2f}ms max={summary['max_ms']:.2f}ms"
    )
    for item in result["slowest_words"]:
        item_summary = item["summary"]
        print(
            f"  - {item['word']}: p95={item_summary['p95_ms']:.2f}ms max={item_summary['max_ms']:.2f}ms"
        )


def _print_layer_summary(layer: str, source: str, result: dict[str, object]) -> None:
    if result.get("skipped"):
        print(f"[{source}:{layer}] skipped: {result['reason']}")
        return

    if layer == "parser":
        _print_word_scenario_summary(f"{source}:parser", result)
        return

    scenarios = result["scenarios"]
    for scenario_name in ("cold", "hot", "repeated"):
        _print_word_scenario_summary(
            f"{source}:{layer}:{scenario_name}",
            scenarios[scenario_name],
        )

    if result.get("cache_speedup_vs_hot") is not None:
        print(f"  cache speedup vs hot baseline: {result['cache_speedup_vs_hot']:.2f}x")

    if layer == "query":
        same_word = scenarios["concurrent_same_word"]
        batch = scenarios["concurrent_batch"]
        print(
            f"  concurrent_same_word {same_word['word']} x{same_word['concurrency']}: "
            f"p95={same_word['summary']['p95_ms']:.2f}ms"
        )
        print(
            f"  concurrent_batch {batch['concurrency']} words: "
            f"p95={batch['summary']['p95_ms']:.2f}ms"
        )


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Benchmark local dictionary parsing")
    parser.add_argument(
        "--source",
        choices=("all", "collins", "ldoce"),
        default="all",
        help="Dictionary source to benchmark",
    )
    parser.add_argument(
        "--layer",
        choices=("all", "parser", "query", "api"),
        default="all",
        help="Benchmark layer to run",
    )
    parser.add_argument(
        "--repeat",
        type=int,
        default=5,
        help="How many times to benchmark each word",
    )
    parser.add_argument(
        "--top",
        type=int,
        default=10,
        help="How many slow words to show",
    )
    parser.add_argument(
        "--output-json",
        type=Path,
        default=None,
        help="Optional path for JSON report output",
    )
    return parser.parse_args()


async def _run_requested_layers(args: argparse.Namespace) -> dict[str, object]:
    sources = [args.source] if args.source != "all" else ["collins", "ldoce"]
    detected_sources = detect_local_dictionary_sources(DICTIONARY_BASE_DIR)
    layers: dict[str, object] = {}

    requested_layers = [args.layer] if args.layer != "all" else ["parser", "query", "api"]

    if "parser" in requested_layers:
        layers["parser"] = {
            source: run_parser_benchmark(source, repeat=args.repeat, top=args.top)
            for source in sources
        }

    if "query" in requested_layers:
        query_results = await asyncio.gather(
            *[
                run_query_benchmark(
                    source,
                    repeat=args.repeat,
                    top=args.top,
                    base_dir=DICTIONARY_BASE_DIR,
                    detected_sources=detected_sources,
                )
                for source in sources
            ]
        )
        layers["query"] = {source: result for source, result in zip(sources, query_results)}

    if "api" in requested_layers:
        api_results = await asyncio.gather(
            *[
                run_api_benchmark(
                    source,
                    repeat=args.repeat,
                    top=args.top,
                    base_dir=DICTIONARY_BASE_DIR,
                    detected_sources=detected_sources,
                )
                for source in sources
            ]
        )
        layers["api"] = {source: result for source, result in zip(sources, api_results)}

    return build_benchmark_report(
        requested={
            "source": args.source,
            "layer": args.layer,
            "repeat": args.repeat,
            "top": args.top,
        },
        detected_sources=detected_sources,
        layers=layers,
    )


def main() -> int:
    args = parse_args()
    configure_benchmark_logging()
    report = asyncio.run(_run_requested_layers(args))

    for layer_name, layer_results in report["layers"].items():
        for source, result in layer_results.items():
            _print_layer_summary(layer_name, source, result)

    if args.output_json is not None:
        args.output_json.parent.mkdir(parents=True, exist_ok=True)
        args.output_json.write_text(json.dumps(report, indent=2), encoding="utf-8")
        print(f"Wrote JSON report to {args.output_json}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
