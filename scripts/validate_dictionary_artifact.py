from __future__ import annotations

import argparse
import asyncio
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from lumoralingo_dictionary.artifacts import (
    DictionarySourceCapabilityError,
    DictionarySourceNotFoundError,
    DictionarySourceRegistry,
)
from lumoralingo_dictionary.benchmarking import (
    get_benchmark_word_profiles,
    get_benchmark_words,
)


DEFAULT_OUTPUT = Path("tmp/dictionary-artifact-validation.json")


async def run_validation(args: argparse.Namespace) -> dict[str, object]:
    registry = DictionarySourceRegistry(artifact_dir=args.artifact_dir)
    source_specs: dict[str, dict[str, Any]] = {}
    if args.source == "all":
        for item in (await registry.list_sources()).items:
            source_specs[item.source_id] = item.model_dump(mode="json")
    else:
        try:
            detail = await registry.get_source(args.source)
            source_specs[args.source] = detail.model_dump(mode="json")
        except (DictionarySourceNotFoundError, ValueError) as exc:
            sources = {args.source: {"skipped": True, "reason": str(exc)}}
            report: dict[str, object] = {
                "generated_at": datetime.now(timezone.utc).isoformat(),
                "artifact_dir": str(args.artifact_dir),
                "requested": {"source": args.source, "words": args.word or []},
                "sources": sources,
            }
            failures = collect_coverage_failures(report)
            completeness_failures = collect_completeness_failures(report)
            report["coverage_failed"] = bool(failures)
            report["coverage_failures"] = failures
            report["completeness_failed"] = bool(completeness_failures)
            report["completeness_failures"] = completeness_failures
            return report
    words = _resolve_words(args)
    sources: dict[str, object] = {}

    for source_id, source_spec in source_specs.items():
        capabilities = source_spec.get("capabilities", [])
        capabilities = capabilities if isinstance(capabilities, list) else []
        kind = str(source_spec.get("kind") or "")
        html_validation_allowed = kind in {"local", "custom"}
        try:
            entry_results = (
                [await registry.lookup(source_id, word) for word in words]
                if "entry" in capabilities
                else []
            )
            html_results = (
                [await registry.lookup_html(source_id, word) for word in words]
                if "html" in capabilities and html_validation_allowed
                else []
            )
        except (
            DictionarySourceCapabilityError,
            DictionarySourceNotFoundError,
            ValueError,
        ) as exc:
            sources[source_id] = {"skipped": True, "reason": str(exc)}
            continue

        entry_by_word = dict(zip(words, entry_results))
        html_by_word = dict(zip(words, html_results))
        sources[source_id] = {
            "kind": kind,
            "status": source_spec.get("status"),
            "entry_count": source_spec.get("entry_count"),
            "capabilities": capabilities,
            "words": [
                {
                    "word": word,
                    "found": (
                        bool(entry_by_word.get(word) and entry_by_word[word].found)
                        or bool(html_by_word.get(word) and html_by_word[word].found)
                    ),
                    "entry_found": (
                        entry_by_word[word].found if word in entry_by_word else None
                    ),
                    "has_entry": (
                        entry_by_word[word].entry is not None
                        if word in entry_by_word
                        else None
                    ),
                    "coverage": (
                        entry_by_word[word].coverage if word in entry_by_word else None
                    ),
                    "html_found": (
                        html_by_word[word].found if word in html_by_word else None
                    ),
                    "html_size_bytes": (
                        html_by_word[word].html_size_bytes
                        if word in html_by_word
                        else None
                    ),
                    "html_coverage": (
                        html_by_word[word].coverage if word in html_by_word else None
                    ),
                }
                for word in words
            ],
            "coverage_reports": [
                result.coverage
                for result in [*entry_results, *html_results]
                if result.coverage is not None
            ],
        }

    report: dict[str, object] = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "artifact_dir": str(args.artifact_dir),
        "requested": {"source": args.source, "words": words},
        "sources": sources,
    }
    failures = collect_coverage_failures(report)
    completeness_failures = collect_completeness_failures(report)
    report["coverage_failed"] = bool(failures)
    report["coverage_failures"] = failures
    report["completeness_failed"] = bool(completeness_failures)
    report["completeness_failures"] = completeness_failures
    return report


def collect_coverage_failures(report: dict[str, object]) -> list[dict[str, Any]]:
    failures: list[dict[str, Any]] = []
    sources = report.get("sources")
    if not isinstance(sources, dict):
        return failures

    for source_id, source_report in sources.items():
        if not isinstance(source_report, dict):
            continue
        words = source_report.get("words")
        if not isinstance(words, list):
            continue
        for word_report in words:
            if not isinstance(word_report, dict):
                continue
            for coverage_key in ("coverage", "html_coverage"):
                coverage = word_report.get(coverage_key)
                if not isinstance(coverage, dict):
                    continue
                metrics = coverage.get("metrics")
                if not isinstance(metrics, list):
                    continue
                for metric in metrics:
                    if not isinstance(metric, dict) or metric.get("passed") is not False:
                        continue
                    failures.append(
                        {
                            "source_id": source_id,
                            "word": word_report.get("word"),
                            "coverage": coverage_key,
                            "metric": metric.get("name"),
                            "source_count": metric.get("source_count"),
                            "entry_count": metric.get("entry_count"),
                            "threshold": metric.get("threshold"),
                        }
                    )
    return failures


def _resolve_words(args: argparse.Namespace) -> list[str]:
    words: list[str] = []
    word_profile = getattr(args, "word_profile", None)
    if word_profile:
        words.extend(get_benchmark_words(word_profile))
    if args.word:
        words.extend(args.word)
    if not words:
        words.extend(["hello", "run", "go", "work", "nonexistentwordzz"])
    return list(dict.fromkeys(words))


def collect_completeness_failures(report: dict[str, object]) -> list[dict[str, Any]]:
    failures: list[dict[str, Any]] = []
    sources = report.get("sources")
    if not isinstance(sources, dict):
        return failures

    for source_id, source_report in sources.items():
        if not isinstance(source_report, dict):
            continue
        if source_report.get("skipped"):
            failures.append(
                {
                    "source_id": source_id,
                    "type": "source_skipped",
                    "reason": source_report.get("reason"),
                }
            )
            continue

        capabilities = source_report.get("capabilities")
        capabilities = capabilities if isinstance(capabilities, list) else []
        kind = source_report.get("kind")
        if kind == "free":
            if "entry" not in capabilities:
                failures.append(
                    {
                        "source_id": source_id,
                        "type": "public_entry_capability_missing",
                    }
                )
            if "html" in capabilities:
                failures.append(
                    {
                        "source_id": source_id,
                        "type": "public_html_capability_not_allowed",
                    }
                )

        words = source_report.get("words")
        if not isinstance(words, list):
            continue

        entry_hit_count = 0
        html_hit_count = 0
        for word_report in words:
            if not isinstance(word_report, dict):
                continue
            word = word_report.get("word")
            if word_report.get("found") is not True:
                continue

            if "entry" in capabilities:
                if (
                    word_report.get("entry_found") is not True
                    or word_report.get("has_entry") is not True
                ):
                    if "html" in capabilities and word_report.get("html_found") is True:
                        html_hit_count += 1
                        if word_report.get("html_coverage") is None:
                            failures.append(
                                {
                                    "source_id": source_id,
                                    "word": word,
                                    "type": "html_coverage_missing",
                                }
                            )
                        else:
                            failures.extend(
                                _coverage_exclusion_reason_failures(
                                    source_id=source_id,
                                    word=word,
                                    coverage=word_report.get("html_coverage"),
                                    coverage_key="html_coverage",
                                )
                            )
                            failures.extend(
                                _html_text_completeness_failures(
                                    source_id=source_id,
                                    word=word,
                                    coverage=word_report.get("html_coverage"),
                                )
                            )
                        continue
                    failures.append(
                        {
                            "source_id": source_id,
                            "word": word,
                            "type": "entry_payload_missing",
                        }
                    )
                    continue
                entry_hit_count += 1
                if word_report.get("coverage") is None:
                    failures.append(
                        {
                            "source_id": source_id,
                            "word": word,
                            "type": "entry_coverage_missing",
                        }
                    )
                else:
                    failures.extend(
                        _coverage_exclusion_reason_failures(
                            source_id=source_id,
                            word=word,
                            coverage=word_report.get("coverage"),
                            coverage_key="coverage",
                        )
                    )
            elif "html" in capabilities:
                if word_report.get("html_found") is not True:
                    failures.append(
                        {
                            "source_id": source_id,
                            "word": word,
                            "type": "html_payload_missing",
                        }
                    )
                    continue
                html_hit_count += 1
                if word_report.get("html_coverage") is None:
                    failures.append(
                        {
                            "source_id": source_id,
                            "word": word,
                            "type": "html_coverage_missing",
                        }
                    )
                else:
                    failures.extend(
                        _coverage_exclusion_reason_failures(
                            source_id=source_id,
                            word=word,
                            coverage=word_report.get("html_coverage"),
                            coverage_key="html_coverage",
                        )
                    )
                    failures.extend(
                        _html_text_completeness_failures(
                            source_id=source_id,
                            word=word,
                            coverage=word_report.get("html_coverage"),
                        )
                    )

        if "entry" in capabilities and not entry_hit_count and not html_hit_count:
            failures.append(
                {"source_id": source_id, "type": "no_entry_hits_validated"}
            )
        elif "entry" not in capabilities and "html" in capabilities and not html_hit_count:
            failures.append(
                {"source_id": source_id, "type": "no_html_hits_validated"}
            )
    return failures


def _coverage_exclusion_reason_failures(
    *,
    source_id: str,
    word: object,
    coverage: object,
    coverage_key: str,
) -> list[dict[str, Any]]:
    if not isinstance(coverage, dict):
        return []
    metrics = coverage.get("metrics")
    if not isinstance(metrics, list):
        return []

    failures: list[dict[str, Any]] = []
    for metric in metrics:
        if not isinstance(metric, dict):
            continue
        source_count = int(metric.get("source_count") or 0)
        entry_count = int(metric.get("entry_count") or 0)
        reason = str(metric.get("reason") or "").strip()
        if source_count > entry_count and metric.get("passed") is True and not reason:
            failures.append(
                {
                    "source_id": source_id,
                    "word": word,
                    "coverage": coverage_key,
                    "metric": metric.get("name"),
                    "type": "coverage_exclusion_reason_missing",
                    "source_count": source_count,
                    "entry_count": entry_count,
                }
            )
    return failures


def _html_text_completeness_failures(
    *,
    source_id: str,
    word: object,
    coverage: object,
) -> list[dict[str, Any]]:
    if not isinstance(coverage, dict) or coverage.get("source_kind") != "html":
        return []
    metadata = coverage.get("metadata")
    metadata = metadata if isinstance(metadata, dict) else {}
    completeness = metadata.get("html_text_completeness")
    if not isinstance(completeness, dict):
        return [
            {
                "source_id": source_id,
                "word": word,
                "coverage": "html_coverage",
                "type": "html_text_completeness_missing",
            }
        ]

    if completeness.get("suspicious_empty_entry") is True:
        return [
            {
                "source_id": source_id,
                "word": word,
                "coverage": "html_coverage",
                "type": "html_text_suspicious_empty_entry",
                "source_text_length": completeness.get("source_text_length"),
                "extracted_text_length": completeness.get("extracted_text_length"),
            }
        ]

    if completeness.get("passed") is False:
        return [
            {
                "source_id": source_id,
                "word": word,
                "coverage": "html_coverage",
                "type": "html_text_retained_ratio_below_threshold",
                "retained_text_ratio": completeness.get("retained_text_ratio"),
                "threshold": completeness.get("threshold"),
                "source_text_length": completeness.get("source_text_length"),
                "extracted_text_length": completeness.get("extracted_text_length"),
            }
        ]
    return []


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Validate compiled dictionary artifact coverage metadata"
    )
    parser.add_argument("--artifact-dir", type=Path, default=Path("dictionary-artifacts"))
    parser.add_argument("--source", default="all")
    parser.add_argument("--word", action="append", default=None)
    parser.add_argument(
        "--word-profile",
        choices=get_benchmark_word_profiles(),
        default=None,
        help="Append a maintained benchmark word profile to the requested words.",
    )
    parser.add_argument("--output-json", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument(
        "--fail-on-coverage",
        action="store_true",
        help="Return a non-zero exit code when any coverage metric fails.",
    )
    parser.add_argument(
        "--fail-on-completeness",
        action="store_true",
        help=(
            "Return a non-zero exit code when release completeness policy "
            "fails, such as missing entry payloads or missing coverage metadata."
        ),
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    report = asyncio.run(run_validation(args))
    args.output_json.parent.mkdir(parents=True, exist_ok=True)
    args.output_json.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"Wrote JSON report to {args.output_json}")
    if args.fail_on_coverage and report.get("coverage_failed"):
        print(
            "Coverage validation failed for "
            f"{len(report.get('coverage_failures', []))} metrics"
        )
        return 2
    if args.fail_on_completeness and report.get("completeness_failed"):
        print(
            "Completeness validation failed for "
            f"{len(report.get('completeness_failures', []))} checks"
        )
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
