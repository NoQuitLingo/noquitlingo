from __future__ import annotations

import argparse
import asyncio
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable
from urllib.parse import parse_qs, unquote, urlparse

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
            report["resource_integrity_failed"] = False
            report["resource_integrity_failures"] = []
            return report
    validation_profile = getattr(args, "validation_profile", "audit")
    if validation_profile not in {"audit", "runtime"}:
        raise ValueError("validation_profile must be audit or runtime")
    if validation_profile == "runtime":
        for source_id in source_specs:
            source_specs[source_id] = (await registry.get_source(source_id)).model_dump(
                mode="json"
            )
    words = _resolve_words(args)
    sources: dict[str, object] = {}

    for source_id, source_spec in source_specs.items():
        capabilities = source_spec.get("capabilities", [])
        capabilities = capabilities if isinstance(capabilities, list) else []
        kind = str(source_spec.get("kind") or "")
        html_validation_allowed = kind in {"local", "custom"}
        try:
            if validation_profile == "runtime" and not (
                source_spec.get("metadata", {}).get("runtime_profile") == "lean"
                and source_spec.get("metadata", {}).get("coverage_retained") is False
            ):
                raise ValueError(
                    "runtime validation requires an exported lean manifest"
                )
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
            "coverage_required": validation_profile == "audit",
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
        "validation_profile": validation_profile,
        "sources": sources,
    }
    failures = collect_coverage_failures(report)
    completeness_failures = collect_completeness_failures(report)
    resource_integrity = validate_resource_integrity(
        artifact_paths={
            source_id: await registry.get_artifact_path(source_id)
            for source_id in source_specs
        },
        source_specs=source_specs,
        words=words,
        scope=getattr(args, "resource_integrity_scope", "sample"),
    )
    report["coverage_failed"] = bool(failures)
    report["coverage_failures"] = failures
    report["completeness_failed"] = bool(completeness_failures)
    report["completeness_failures"] = completeness_failures
    report["resource_integrity"] = resource_integrity
    report["resource_integrity_failed"] = bool(resource_integrity["failures"])
    report["resource_integrity_failures"] = resource_integrity["failures"]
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
                    if (
                        not isinstance(metric, dict)
                        or metric.get("passed") is not False
                    ):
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


def validate_resource_integrity(
    *,
    artifact_paths: dict[str, Path],
    source_specs: dict[str, dict[str, Any]],
    words: list[str],
    scope: str,
) -> dict[str, Any]:
    if scope == "off":
        return {"scope": scope, "sources": {}, "failures": []}
    if scope not in {"sample", "all"}:
        raise ValueError("resource_integrity_scope must be one of: off, sample, all")

    sources: dict[str, Any] = {}
    failures: list[dict[str, Any]] = []
    for source_id, source_spec in source_specs.items():
        db_path = artifact_paths[source_id]
        if not db_path.is_file():
            failure = {"source_id": source_id, "type": "artifact_db_missing"}
            failures.append(failure)
            source_report = {
                "skipped": True,
                "reason": "artifact_db_missing",
                "resource_failure_count": 1,
                "failures": [failure],
            }
            sources[source_id] = source_report
            continue

        source_failures = _validate_source_resource_integrity(
            db_path=db_path,
            source_id=source_id,
            words=words,
            scope=scope,
        )
        failures.extend(source_failures["failures"])
        source_failures["kind"] = source_spec.get("kind")
        source_failures["capabilities"] = source_spec.get("capabilities")
        sources[source_id] = source_failures

    return {"scope": scope, "sources": sources, "failures": failures}


def _validate_source_resource_integrity(
    *,
    db_path: Path,
    source_id: str,
    words: list[str],
    scope: str,
) -> dict[str, Any]:
    checked_entries = 0
    checked_refs = 0
    failures: list[dict[str, Any]] = []
    with sqlite3.connect(f"{db_path.resolve().as_uri()}?mode=ro", uri=True) as conn:
        conn.row_factory = sqlite3.Row
        resource_paths = {
            str(row[0]) for row in conn.execute("SELECT path FROM resources") if row[0]
        }
        for row in _resource_integrity_rows(conn, words=words, scope=scope):
            checked_entries += 1
            payload = _decode_payload_json(row["payload_json"])
            refs = _entry_resource_refs(payload)
            checked_refs += len(refs)
            for path, field in refs.items():
                if path not in resource_paths:
                    failures.append(
                        {
                            "source_id": source_id,
                            "word": row["word"],
                            "entry_id": row["entry_id"],
                            "type": "missing_resource",
                            "path": path,
                            "field": field,
                        }
                    )
    return {
        "checked_entries": checked_entries,
        "checked_resource_refs": checked_refs,
        "resource_failure_count": len(failures),
        "failures": failures,
    }


def _resource_integrity_rows(
    conn: sqlite3.Connection,
    *,
    words: list[str],
    scope: str,
) -> Iterable[sqlite3.Row]:
    if scope == "all":
        return conn.execute(
            """
            SELECT entries.id AS entry_id, entries.word, materialized_entries.payload_json
            FROM materialized_entries
            JOIN entries ON entries.id = materialized_entries.entry_id
            ORDER BY entries.id
            """
        )

    word_keys = [word.lower() for word in words]
    if not word_keys:
        return []
    placeholders = ", ".join("?" for _ in word_keys)
    return list(
        conn.execute(
            f"""
            SELECT entries.id AS entry_id, entries.word, materialized_entries.payload_json
            FROM materialized_entries
            JOIN entries ON entries.id = materialized_entries.entry_id
            WHERE entries.id IN (
                SELECT DISTINCT entry_id
                FROM lookup_keys
                WHERE key_lower IN ({placeholders})
            )
            ORDER BY entries.id
            """,
            word_keys,
        )
    )


def _decode_payload_json(payload_json: bytes | str) -> dict[str, Any]:
    raw = (
        payload_json.decode("utf-8")
        if isinstance(payload_json, bytes)
        else payload_json
    )
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError("materialized entry payload must be a JSON object")
    return data


def _entry_resource_refs(payload: dict[str, Any]) -> dict[str, str]:
    refs: dict[str, str] = {}
    for key, value, parent in _walk_json(payload):
        if not isinstance(value, str):
            continue
        if key == "api_url":
            path = _resource_path_from_url(value)
        elif key == "original_path":
            # Public audio can retain its upstream filename as provenance while
            # api_url points to an external host. Only the paired reference is
            # exempt; unrelated local assets still require a bundled resource.
            api_url = parent.get("api_url")
            if isinstance(api_url, str):
                parsed = urlparse(api_url.strip())
                if (
                    parsed.netloc
                    and parsed.scheme in {"", "http", "https"}
                    and _resource_path_from_url(api_url) is None
                ):
                    continue
            path = _resource_path_from_value(value)
        elif key == "href":
            path = _resource_path_from_url(value)
        else:
            path = None
        if not path:
            continue
        if path not in refs or key == "api_url":
            refs[path] = key
    return refs


def _walk_json(value: Any) -> list[tuple[str, Any, dict[str, Any]]]:
    items: list[tuple[str, Any, dict[str, Any]]] = []
    if isinstance(value, dict):
        for key, item in value.items():
            if key == "metadata":
                continue
            items.append((str(key), item, value))
            items.extend(_walk_json(item))
    elif isinstance(value, list):
        for item in value:
            items.extend(_walk_json(item))
    return items


def _resource_path_from_url(value: str) -> str | None:
    text = str(value or "").strip()
    parsed = urlparse(text)
    if parsed.path.endswith("/dict/resource"):
        query_path = parse_qs(parsed.query).get("path")
        if query_path:
            return _resource_path_from_value(query_path[0])
    marker = "/assets/"
    if marker in parsed.path and (
        not parsed.netloc or "/api/dictionary/sources/" in parsed.path
    ):
        return _resource_path_from_value(parsed.path.split(marker, 1)[1])
    if parsed.scheme in {"sound", "file"}:
        return _resource_path_from_value(f"{parsed.netloc}{parsed.path}")
    return None


def _resource_path_from_value(value: str) -> str | None:
    text = unquote(str(value or "")).strip().replace("\\", "/")
    if not text or text.startswith(("#", "data:", "http://", "https://")):
        return None
    parsed = urlparse(text)
    if parsed.scheme in {"sound", "file"}:
        text = f"{parsed.netloc}{parsed.path}"
    elif parsed.scheme:
        return None
    path = text.split("?", 1)[0].split("#", 1)[0].lstrip("/")
    parts = [part for part in path.split("/") if part]
    if not parts or any(part in {".", ".."} for part in parts):
        return None
    if parts[0].endswith(":"):
        return None
    return "/".join(parts)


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
                if word_report.get("coverage") is None and source_report.get(
                    "coverage_required", True
                ):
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
            failures.append({"source_id": source_id, "type": "no_entry_hits_validated"})
        elif (
            "entry" not in capabilities
            and "html" in capabilities
            and not html_hit_count
        ):
            failures.append({"source_id": source_id, "type": "no_html_hits_validated"})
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
    parser.add_argument(
        "--artifact-dir", type=Path, default=Path("dictionary-artifacts")
    )
    parser.add_argument("--source", default="all")
    parser.add_argument(
        "--validation-profile",
        choices=("audit", "runtime"),
        default="audit",
        help="Audit requires coverage; runtime requires an exported lean manifest and validates formal content/resources.",
    )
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
    parser.add_argument(
        "--resource-integrity-scope",
        choices=("off", "sample", "all"),
        default="sample",
        help=(
            "Validate that entry resource references exist in the artifact resources "
            "table. 'sample' checks requested words; 'all' scans every entry."
        ),
    )
    parser.add_argument(
        "--fail-on-resource-integrity",
        action="store_true",
        help="Return a non-zero exit code when any entry references a missing resource.",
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
    if args.fail_on_resource_integrity and report.get("resource_integrity_failed"):
        print(
            "Resource integrity validation failed for "
            f"{len(report.get('resource_integrity_failures', []))} missing resources"
        )
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
