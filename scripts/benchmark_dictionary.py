from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path
from time import perf_counter

from noquitlingo_dictionary.benchmarking import get_benchmark_corpus, summarize_samples
from noquitlingo_dictionary.parsers.collins import collins_parser
from noquitlingo_dictionary.parsers.ldoce import ldoce_parser


REPO_ROOT = Path(__file__).resolve().parent.parent
FIXTURES_DIR = REPO_ROOT / "tests" / "fixtures"


def _load_fixture(source: str, word: str) -> str:
    return (FIXTURES_DIR / f"{source}_{word}.html").read_text(encoding="utf-8")


def _parse_word(source: str, word: str):
    html = _load_fixture(source, word)
    if source == "collins":
        return collins_parser.parse(html, word)
    return ldoce_parser.parse(html, word)


def _build_word_result(
    word: str, samples: list[float], found: bool
) -> dict[str, object]:
    return {
        "word": word,
        "found": found,
        "samples_ms": samples,
        "summary": summarize_samples(samples),
    }


def _rank_slowest_words(
    word_results: list[dict[str, object]],
    top: int,
) -> list[dict[str, object]]:
    return sorted(
        word_results,
        key=lambda result: float(result["summary"]["p95_ms"]),  # type: ignore[index]
        reverse=True,
    )[:top]


def run_parser_benchmark(source: str, repeat: int, top: int) -> dict[str, object]:
    corpus = get_benchmark_corpus().sources[source]
    word_results = []

    for word in corpus.parser_fixture_words:
        samples: list[float] = []
        found = False
        for _ in range(repeat):
            started_at = perf_counter()
            result = _parse_word(source, word)
            samples.append((perf_counter() - started_at) * 1000)
            found = bool(result.found)
        word_results.append(_build_word_result(word, samples, found))

    all_samples = [
        sample
        for result in word_results
        for sample in result["samples_ms"]  # type: ignore[index]
    ]
    return {
        "layer": "parser",
        "source": source,
        "repeat": repeat,
        "word_count": len(word_results),
        "summary": summarize_samples(all_samples),
        "slowest_words": _rank_slowest_words(word_results, top),
        "words": word_results,
        "not_found_words": [
            result["word"] for result in word_results if not result["found"]
        ],
    }


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Benchmark dictionary parser fixtures")
    parser.add_argument(
        "--source",
        choices=("all", "collins", "ldoce"),
        default="all",
        help="Dictionary parser source to benchmark",
    )
    parser.add_argument(
        "--repeat",
        type=int,
        default=5,
        help="How many times to parse each fixture word",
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


def main() -> int:
    args = parse_args()
    sources = [args.source] if args.source != "all" else ["collins", "ldoce"]
    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "requested": {
            "source": args.source,
            "layer": "parser",
            "repeat": args.repeat,
            "top": args.top,
        },
        "layers": {
            "parser": {
                source: run_parser_benchmark(source, args.repeat, args.top)
                for source in sources
            }
        },
    }

    for source, result in report["layers"]["parser"].items():
        summary = result["summary"]
        print(
            f"[{source}:parser] words={result['word_count']} "
            f"p50={summary['p50_ms']:.2f}ms "
            f"p95={summary['p95_ms']:.2f}ms "
            f"max={summary['max_ms']:.2f}ms"
        )
        for item in result["slowest_words"]:
            item_summary = item["summary"]
            print(
                f"  - {item['word']}: "
                f"p95={item_summary['p95_ms']:.2f}ms "
                f"max={item_summary['max_ms']:.2f}ms"
            )

    if args.output_json is not None:
        args.output_json.parent.mkdir(parents=True, exist_ok=True)
        args.output_json.write_text(json.dumps(report, indent=2), encoding="utf-8")
        print(f"Wrote JSON report to {args.output_json}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
