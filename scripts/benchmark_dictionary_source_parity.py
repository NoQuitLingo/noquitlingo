from __future__ import annotations

import argparse
import asyncio
import json
import math
import random
import sqlite3
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from time import perf_counter
from typing import Any

from noquitlingo_dictionary.artifacts import DictionarySourceRegistry
from noquitlingo_dictionary.artifacts.validation import (
    count_entry_semantic_elements,
    count_html_semantic_elements,
)
from noquitlingo_dictionary.benchmarking import (
    get_benchmark_word_profiles,
    get_benchmark_words,
)
from noquitlingo_dictionary.schemas.entry import DictionaryEntry


DEFAULT_OUTPUT = Path("tmp/dictionary-source-parity-benchmark.json")
DEFAULT_SAMPLE_SIZE = 50
DEFAULT_SEED = 20260625
DEFAULT_TRANSLATION_LANG_CODES = ("cmn", "zh", "yue")

WIKTEXTRACT_RELATION_FIELDS = {
    "synonyms": "synonym",
    "antonyms": "antonym",
    "hypernyms": "hypernym",
    "hyponyms": "hyponym",
    "holonyms": "holonym",
    "meronyms": "meronym",
    "troponyms": "troponym",
    "derived": "derived",
    "related": "related",
    "coordinate_terms": "coordinate",
}


async def run_benchmark(args: argparse.Namespace) -> dict[str, Any]:
    artifact_dir = Path(args.artifact_dir)
    registry = DictionarySourceRegistry(artifact_dir=artifact_dir)
    source_list = await registry.list_sources()
    source_specs = {
        item.source_id: item.model_dump(mode="json") for item in source_list.items
    }
    requested_sources = (
        list(source_specs)
        if getattr(args, "source", "all") == "all"
        else [getattr(args, "source")]
    )
    words_by_source: dict[str, list[str]] = {}
    per_source: dict[str, Any] = {}
    parity_failures: list[dict[str, Any]] = []
    requested_words = _resolve_requested_words(args)

    started_at = perf_counter()
    for source_id in requested_sources:
        source_spec = source_specs.get(source_id)
        if source_spec is None:
            source_report = {
                "source_id": source_id,
                "skipped": True,
                "reason": "source not found in artifact registry",
            }
            per_source[source_id] = source_report
            parity_failures.append(
                {
                    "source_id": source_id,
                    "type": "source_skipped",
                    "reason": source_report["reason"],
                }
            )
            continue

        words = _select_words_for_source(
            artifact_dir=artifact_dir,
            source_id=source_id,
            requested_words=requested_words,
            sample_size=int(getattr(args, "sample_size", DEFAULT_SAMPLE_SIZE)),
            seed=int(getattr(args, "seed", DEFAULT_SEED)),
        )
        words_by_source[source_id] = words

        source_report = await _benchmark_source_parity(
            registry=registry,
            artifact_dir=artifact_dir,
            source_id=source_id,
            source_spec=source_spec,
            words=words,
            args=args,
        )
        per_source[source_id] = source_report
        parity_failures.extend(source_report.get("parity_failures", []))

    elapsed_ms = (perf_counter() - started_at) * 1000
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "artifact_dir": str(artifact_dir),
        "requested": {
            "source": getattr(args, "source", "all"),
            "sample_size": int(getattr(args, "sample_size", DEFAULT_SAMPLE_SIZE)),
            "seed": int(getattr(args, "seed", DEFAULT_SEED)),
            "words": requested_words or [],
            "word_profile": getattr(args, "word_profile", None),
            "html_from_artifact": bool(getattr(args, "html_from_artifact", False)),
        },
        "elapsed_ms": elapsed_ms,
        "available_sources": list(source_specs),
        "sampled_words": words_by_source,
        "sources": per_source,
        "parity_failed": bool(parity_failures),
        "parity_failures": parity_failures,
    }


async def _benchmark_source_parity(
    *,
    registry: DictionarySourceRegistry,
    artifact_dir: Path,
    source_id: str,
    source_spec: dict[str, Any],
    words: list[str],
    args: argparse.Namespace,
) -> dict[str, Any]:
    source_format = str(source_spec.get("format") or "")
    capabilities = source_spec.get("capabilities")
    capabilities = capabilities if isinstance(capabilities, list) else []
    if "entry" not in capabilities:
        reason = "source does not expose entry runtime capability"
        return {
            "source_id": source_id,
            "display_name": source_spec.get("display_name"),
            "format": source_format,
            "entry_count": source_spec.get("entry_count"),
            "sampled_words": words,
            "skipped": True,
            "reason": reason,
            "parity_failures": [
                {
                    "source_id": source_id,
                    "type": "source_skipped",
                    "reason": reason,
                }
            ],
        }

    adapter_report = _load_source_snapshots(
        artifact_dir=artifact_dir,
        source_id=source_id,
        source_format=source_format,
        source_spec=source_spec,
        words=words,
        args=args,
    )
    if adapter_report.get("skipped"):
        return {
            "source_id": source_id,
            "display_name": source_spec.get("display_name"),
            "format": source_format,
            "entry_count": source_spec.get("entry_count"),
            "sampled_words": words,
            "skipped": True,
            "reason": adapter_report.get("reason"),
            "parity_failures": [
                {
                    "source_id": source_id,
                    "type": "source_adapter_skipped",
                    "reason": adapter_report.get("reason"),
                }
            ],
        }

    source_snapshots = adapter_report["snapshots"]
    word_reports: list[dict[str, Any]] = []
    failures: list[dict[str, Any]] = []
    required_metric_count = 0
    failed_required_metric_count = 0
    excluded_metric_count = 0

    for word in words:
        runtime = await registry.lookup(source_id, word)
        snapshot = source_snapshots.get(_normalize_key(word))
        word_report = _compare_word(
            source_id=source_id,
            word=word,
            runtime_found=runtime.found,
            runtime_entry=runtime.entry,
            snapshot=snapshot,
        )
        word_reports.append(word_report)
        required_metric_count += word_report["required_metric_count"]
        failed_required_metric_count += word_report["failed_required_metric_count"]
        excluded_metric_count += word_report["excluded_metric_count"]
        failures.extend(word_report["failures"])

    return {
        "source_id": source_id,
        "display_name": source_spec.get("display_name"),
        "format": source_format,
        "entry_count": source_spec.get("entry_count"),
        "sampled_word_count": len(words),
        "sampled_words": words,
        "source_adapter": adapter_report["adapter"],
        "required_metric_count": required_metric_count,
        "failed_required_metric_count": failed_required_metric_count,
        "excluded_metric_count": excluded_metric_count,
        "parity_score": (
            1.0
            if required_metric_count == 0
            else (required_metric_count - failed_required_metric_count)
            / required_metric_count
        ),
        "parity_failed": bool(failures),
        "parity_failures": failures,
        "words": word_reports,
    }


def _resolve_requested_words(args: argparse.Namespace) -> list[str] | None:
    words: list[str] = []
    word_profile = getattr(args, "word_profile", None)
    if word_profile:
        words.extend(get_benchmark_words(word_profile))
    explicit_words = getattr(args, "word", None)
    if explicit_words:
        words.extend(explicit_words)
    unique = list(dict.fromkeys(words))
    return unique or None


def _load_source_snapshots(
    *,
    artifact_dir: Path,
    source_id: str,
    source_format: str,
    source_spec: dict[str, Any],
    words: list[str],
    args: argparse.Namespace,
) -> dict[str, Any]:
    if source_format in {"wordnet-xml", "opengloss-parquet"}:
        input_path = getattr(
            args,
            "wordnet_xml" if source_format == "wordnet-xml" else "opengloss_path",
            None,
        )
        if not input_path:
            return _skipped("missing original input for " + source_format)
        return {
            "adapter": source_format,
            "snapshots": _load_reference_source_snapshots(
                Path(input_path), source_format, words
            ),
        }
    if source_format == "ecdict-sqlite":
        source_db = getattr(args, "ecdict_source_db", None)
        if not source_db:
            return _skipped("missing --ecdict-source-db")
        return {
            "adapter": "ecdict-sqlite",
            "snapshots": _load_ecdict_snapshots(
                Path(source_db),
                source_id,
                words,
                include_translations="zh"
                in source_spec.get("translation_languages", []),
            ),
        }

    if source_format == "wiktextract-jsonl":
        jsonl = getattr(args, "wiktextract_jsonl", None)
        if not jsonl:
            return _skipped("missing --wiktextract-jsonl")
        translation_lang_codes = _translation_lang_codes(args, source_spec)
        return {
            "adapter": "wiktextract-jsonl",
            "snapshots": _load_wiktextract_snapshots(
                Path(jsonl),
                words,
                translation_lang_codes=translation_lang_codes,
                max_records=getattr(args, "max_jsonl_records", None),
                grouped_early_exit=not bool(getattr(args, "jsonl_full_scan", False)),
            ),
        }

    if getattr(args, "html_from_artifact", False):
        return {
            "adapter": "artifact-html",
            "snapshots": _load_artifact_html_snapshots(artifact_dir, source_id, words),
        }

    return _skipped(
        "unsupported source format for source parity; pass source raw file "
        "options or --html-from-artifact for audit artifacts"
    )


def _compare_word(
    *,
    source_id: str,
    word: str,
    runtime_found: bool,
    runtime_entry: DictionaryEntry | None,
    snapshot: dict[str, Any] | None,
) -> dict[str, Any]:
    if snapshot is None or not snapshot.get("source_found"):
        failures = (
            [
                {
                    "source_id": source_id,
                    "word": word,
                    "type": "runtime_entry_found_without_source",
                }
            ]
            if runtime_found
            else []
        )
        return {
            "word": word,
            "source_found": False,
            "runtime_found": runtime_found,
            "metrics": [],
            "required_metric_count": 0,
            "failed_required_metric_count": 0,
            "excluded_metric_count": 0,
            "passed": not failures,
            "failures": failures,
        }

    if not runtime_found or runtime_entry is None:
        metadata = snapshot.get("metadata") if isinstance(snapshot, dict) else {}
        if isinstance(metadata, dict) and metadata.get("redirect_to"):
            return {
                "word": word,
                "source_found": True,
                "runtime_found": runtime_found,
                "metrics": [],
                "source_metadata": metadata,
                "required_metric_count": 0,
                "failed_required_metric_count": 0,
                "excluded_metric_count": 0,
                "passed": True,
                "failures": [],
            }
        failure = {
            "source_id": source_id,
            "word": word,
            "type": "runtime_entry_missing",
        }
        return {
            "word": word,
            "source_found": True,
            "runtime_found": runtime_found,
            "metrics": [],
            "required_metric_count": 0,
            "failed_required_metric_count": 0,
            "excluded_metric_count": 0,
            "passed": False,
            "failures": [failure],
        }

    runtime_counts = _entry_counts(runtime_entry)
    source_counts = snapshot["source_counts"]
    exclusions = snapshot.get("exclusions") or {}
    metrics = [
        _build_metric(
            name=name,
            source_count=int(source_count),
            runtime_count=int(runtime_counts.get(name, 0)),
            reason=exclusions.get(name),
        )
        for name, source_count in source_counts.items()
    ]
    failures = [
        {
            "source_id": source_id,
            "word": word,
            "type": "metric_failed",
            "metric": metric["name"],
            "source_count": metric["source_count"],
            "runtime_count": metric["runtime_count"],
            "required_count": metric["required_count"],
        }
        for metric in metrics
        if not metric["excluded"] and not metric["passed"]
    ]
    return {
        "word": word,
        "source_found": True,
        "runtime_found": True,
        "metrics": metrics,
        "source_metadata": snapshot.get("metadata") or {},
        "required_metric_count": sum(1 for metric in metrics if not metric["excluded"]),
        "failed_required_metric_count": len(failures),
        "excluded_metric_count": sum(1 for metric in metrics if metric["excluded"]),
        "passed": not failures,
        "failures": failures,
    }


def _build_metric(
    *,
    name: str,
    source_count: int,
    runtime_count: int,
    threshold: float = 1.0,
    reason: str | None = None,
) -> dict[str, Any]:
    required_count = math.ceil(source_count * threshold)
    excluded = bool(reason)
    return {
        "name": name,
        "source_count": source_count,
        "runtime_count": runtime_count,
        "threshold": threshold,
        "required_count": required_count,
        "passed": excluded or runtime_count >= required_count,
        "excluded": excluded,
        "reason": reason,
    }


def _select_words_for_source(
    *,
    artifact_dir: Path,
    source_id: str,
    requested_words: list[str] | None,
    sample_size: int,
    seed: int,
) -> list[str]:
    if requested_words:
        return list(
            dict.fromkeys(
                _normalize_word(word)
                for word in requested_words
                if _normalize_word(word)
            )
        )

    db_path = _artifact_db_path(artifact_dir, source_id)
    if not db_path.exists():
        return []
    conn = sqlite3.connect(db_path)
    try:
        count = conn.execute(
            """
            SELECT COUNT(*)
            FROM entries
            JOIN materialized_entries ON materialized_entries.entry_id = entries.id
            WHERE entries.redirect_to IS NULL
            """
        ).fetchone()[0]
        if count <= sample_size:
            return [
                row[0]
                for row in conn.execute(
                    """
                    SELECT entries.word
                    FROM entries
                    JOIN materialized_entries ON materialized_entries.entry_id = entries.id
                    WHERE entries.redirect_to IS NULL
                    ORDER BY entries.id
                    """
                )
            ]

        min_id, max_id = conn.execute(
            """
            SELECT MIN(entries.id), MAX(entries.id)
            FROM entries
            JOIN materialized_entries ON materialized_entries.entry_id = entries.id
            WHERE entries.redirect_to IS NULL
            """
        ).fetchone()
        rng = random.Random(seed + sum(ord(char) for char in source_id))
        words: list[str] = []
        seen: set[str] = set()
        attempts = 0
        max_attempts = max(sample_size * 25, 100)
        while len(words) < sample_size and attempts < max_attempts:
            attempts += 1
            candidate_id = rng.randint(int(min_id), int(max_id))
            row = conn.execute(
                """
                SELECT entries.word
                FROM entries
                JOIN materialized_entries ON materialized_entries.entry_id = entries.id
                WHERE entries.redirect_to IS NULL AND entries.id >= ?
                ORDER BY entries.id
                LIMIT 1
                """,
                (candidate_id,),
            ).fetchone()
            if row is None:
                continue
            key = _normalize_key(row[0])
            if key in seen:
                continue
            seen.add(key)
            words.append(row[0])

        if len(words) < sample_size:
            remaining = sample_size - len(words)
            placeholders = ",".join("?" for _ in seen) or "''"
            sql = f"""
                SELECT entries.word
                FROM entries
                JOIN materialized_entries ON materialized_entries.entry_id = entries.id
                WHERE entries.redirect_to IS NULL
                  AND entries.word_lower NOT IN ({placeholders})
                ORDER BY RANDOM()
                LIMIT ?
            """
            params: list[Any] = [*seen, remaining] if seen else [remaining]
            for (word,) in conn.execute(sql, params):
                words.append(word)

        return words
    finally:
        conn.close()


def _load_reference_source_snapshots(
    path: Path, source_format: str, words: list[str]
) -> dict[str, dict[str, Any]]:
    snapshots = {}
    if source_format == "wordnet-xml":
        from noquitlingo_dictionary.compilers.wordnet import WordNetSource

        original = WordNetSource(path)
        for word in words:
            owners = [original.lexical[k] for k in original.words.get(word, [])]
            senses = [sense for owner in owners for sense in owner["senses"]]
            concepts = [original.synsets[s["synset"]] for s in senses]
            snapshots[_normalize_key(word)] = {
                "source_found": bool(owners),
                "source_counts": {
                    "senses": len(senses),
                    "definitions": sum(len(c["definitions"]) for c in concepts),
                    "examples": sum(len(c["examples"]) for c in concepts),
                    "forms": sum(len(o["forms"]) for o in owners),
                    "pronunciations": sum(len(o["pronunciations"]) for o in owners),
                },
                "exclusions": {},
            }
    else:
        import pyarrow.dataset as ds

        shards = sorted(path.rglob("*.parquet")) if path.is_dir() else [path]
        for shard in shards:
            scanner = ds.dataset(str(shard), format="parquet").scanner(
                filter=ds.field("word").isin(words), batch_size=256
            )
            for batch in scanner.to_batches():
                for row in batch.to_pylist():
                    snapshots[_normalize_key(row["word"])] = {
                        "source_found": True,
                        "source_counts": {
                            "senses": len(row["senses"]),
                            "definitions": sum(
                                bool(s["definition"]) for s in row["senses"]
                            ),
                            "examples": sum(len(s["examples"]) for s in row["senses"]),
                            "explicit_edges": len(row["edges"]),
                        },
                        "exclusions": {},
                    }
    return snapshots


def _load_ecdict_snapshots(
    source_db_path: Path,
    source_id: str,
    words: list[str],
    *,
    include_translations: bool = True,
) -> dict[str, dict[str, Any]]:
    conn = sqlite3.connect(source_db_path)
    conn.row_factory = sqlite3.Row
    snapshots: dict[str, dict[str, Any]] = {}
    try:
        for word in words:
            row = conn.execute(
                "SELECT * FROM stardict WHERE word = ? COLLATE NOCASE LIMIT 1",
                (_normalize_word(word),),
            ).fetchone()
            if row is None:
                snapshots[_normalize_key(word)] = {"source_found": False}
                continue
            record = dict(row)
            if not include_translations:
                record["translation"] = None
            snapshots[_normalize_key(word)] = {
                "source_found": True,
                "source_counts": _ecdict_source_counts(record),
                "exclusions": {},
                "metadata": {
                    "adapter": "ecdict-sqlite",
                    "source_id": source_id,
                    "row_id": record.get("id"),
                },
            }
    finally:
        conn.close()
    return snapshots


def _load_wiktextract_snapshots(
    jsonl_path: Path,
    words: list[str],
    *,
    translation_lang_codes: tuple[str, ...],
    max_records: int | None,
    grouped_early_exit: bool,
) -> dict[str, dict[str, Any]]:
    wanted_exact = {_normalize_word(word) for word in words}
    wanted_lower = {_normalize_key(word) for word in words}
    records_by_exact: dict[str, list[dict[str, Any]]] = {
        word: [] for word in wanted_exact
    }
    records_by_lower: dict[str, list[dict[str, Any]]] = {
        word: [] for word in wanted_lower
    }
    scanned_records = 0
    with jsonl_path.open("r", encoding="utf-8") as source_file:
        for line in source_file:
            if max_records is not None and scanned_records >= int(max_records):
                break
            scanned_records += 1
            try:
                record = json.loads(line)
            except Exception:
                continue
            if record.get("lang_code") != "en":
                continue
            raw_word = _normalize_word(record.get("word"))
            key = raw_word.lower()
            if raw_word in records_by_exact:
                records_by_exact[raw_word].append(record)
            if key in records_by_lower:
                records_by_lower[key].append(record)
            elif (
                grouped_early_exit
                and all(records_by_exact[word] for word in wanted_exact)
                and raw_word not in wanted_exact
            ):
                break

    snapshots: dict[str, dict[str, Any]] = {}
    for word in words:
        exact = _normalize_word(word)
        key = _normalize_key(word)
        exact_records = records_by_exact.get(exact) or []
        lower_records = records_by_lower.get(key) or []
        records = exact_records or lower_records
        if not records:
            snapshots[key] = {"source_found": False}
            continue
        counts, exclusions, metadata = _wiktextract_source_counts(
            records,
            translation_lang_codes=translation_lang_codes,
        )
        metadata["scanned_records"] = scanned_records
        metadata["source_match"] = "exact" if exact_records else "lower"
        snapshots[key] = {
            "source_found": True,
            "source_counts": counts,
            "exclusions": exclusions,
            "metadata": metadata,
        }
    return snapshots


def _load_artifact_html_snapshots(
    artifact_dir: Path,
    source_id: str,
    words: list[str],
) -> dict[str, dict[str, Any]]:
    db_path = _artifact_db_path(artifact_dir, source_id)
    conn = sqlite3.connect(db_path)
    snapshots: dict[str, dict[str, Any]] = {}
    try:
        for word in words:
            row = conn.execute(
                """
                SELECT materialized_html_entries.html, entries.redirect_to
                FROM entries
                JOIN materialized_html_entries
                  ON materialized_html_entries.entry_id = entries.id
                WHERE entries.word_lower = ?
                LIMIT 1
                """,
                (_normalize_key(word),),
            ).fetchone()
            if row is None:
                snapshots[_normalize_key(word)] = {"source_found": False}
                continue
            html = row[0].decode("utf-8") if isinstance(row[0], bytes) else row[0]
            snapshots[_normalize_key(word)] = {
                "source_found": True,
                "source_counts": count_html_semantic_elements(html),
                "exclusions": {},
                "metadata": {
                    "adapter": "artifact-html",
                    "html_size_bytes": len(html.encode("utf-8")),
                    "redirect_to": row[1],
                },
            }
    finally:
        conn.close()
    return snapshots


def _ecdict_source_counts(record: dict[str, Any]) -> dict[str, int]:
    exchange = _parse_ecdict_exchange(record.get("exchange"))
    return {
        "definitions": len(_split_lines(record.get("definition"))),
        "translations": len(_split_lines(record.get("translation"))),
        "forms": sum(len(values) for values in exchange.values()),
        "pronunciations": 1 if _stripped(record.get("phonetic")) else 0,
        "tags_topics": len(_split_tokens(record.get("tag"))),
        "audio": 1 if _stripped(record.get("audio")) else 0,
    }


def _wiktextract_source_counts(
    records: list[dict[str, Any]],
    *,
    translation_lang_codes: tuple[str, ...],
) -> tuple[dict[str, int], dict[str, str], dict[str, Any]]:
    from noquitlingo_dictionary.compilers.wiktextract import translation_language

    selected_langs = set(translation_lang_codes)
    allowed_languages = {translation_language(code) for code in selected_langs}
    senses = [
        sense
        for record in records
        for sense in _as_list(record.get("senses"))
        if isinstance(sense, dict)
    ]
    relation_terms = _wiktextract_relation_terms(records)
    relation_counts = {
        f"relation_terms.{relation}": len(values)
        for relation, values in sorted(relation_terms.items())
        if values
    }
    selected_translations = {
        (
            translation_language(
                str(item.get("lang_code") or item.get("code") or ""), item
            ),
            _normalize_text(item.get("word")),
        )
        for record in [*records, *senses]
        for item in _as_list(record.get("translations"))
        if isinstance(item, dict)
        and str(item.get("lang_code") or item.get("code") or "") in selected_langs
        and translation_language(
            str(item.get("lang_code") or item.get("code") or ""), item
        )
        in allowed_languages
        and _normalize_text(item.get("word"))
    }
    counts = {
        "senses": len(senses),
        "definitions": sum(
            len([gloss for gloss in _as_list(sense.get("glosses")) if _stripped(gloss)])
            for sense in senses
        ),
        "examples": sum(
            len(
                [
                    example
                    for example in _as_list(sense.get("examples"))
                    if isinstance(example, dict) and _stripped(example.get("text"))
                ]
            )
            for sense in senses
        ),
        "forms": len(
            {
                _normalize_text(form.get("form"))
                for record in records
                for form in _as_list(record.get("forms"))
                if isinstance(form, dict)
                and _normalize_text(form.get("form"))
                and _normalize_text(form.get("form")) != "no-table-tags"
            }
        ),
        "pronunciations": len(_wiktextract_pronunciations(records)),
        "audio": len(_wiktextract_audio_refs(records)),
        "translations": len(selected_translations),
        "tags_topics": len(_wiktextract_tags(records, senses)),
        "relation_terms": sum(len(values) for values in relation_terms.values()),
        "raw_glosses": sum(
            len(
                [item for item in _as_list(sense.get("raw_glosses")) if _stripped(item)]
            )
            for sense in senses
        ),
        "sense_ids": sum(
            len([item for item in _as_list(sense.get("senseid")) if _stripped(item)])
            for sense in senses
        ),
        "form_of_links": len(_wiktextract_sense_links(senses, "form_of")),
        "alt_of_links": len(_wiktextract_sense_links(senses, "alt_of")),
        "examples_with_offsets": sum(
            1
            for sense in senses
            for example in _as_list(sense.get("examples"))
            if isinstance(example, dict) and example.get("bold_text_offsets")
        ),
        **relation_counts,
    }
    total_translations = sum(
        len(_as_list(record.get("translations"))) for record in records
    )
    total_categories = sum(
        len(_as_list(record.get("categories"))) for record in records
    ) + sum(len(_as_list(sense.get("categories"))) for sense in senses)
    exclusions = {
        "translations_total": (
            "Runtime artifact stores configured translation languages only; "
            f"source_total={total_translations}; selected_deduped={len(selected_translations)}"
        ),
        "categories_total": (
            "Wiktextract categories are maintenance taxonomy and are not materialized "
            f"as public tags; source_total={total_categories}"
        ),
    }
    counts["translations_total"] = total_translations
    counts["categories_total"] = total_categories
    metadata = {
        "adapter": "wiktextract-jsonl",
        "record_count": len(records),
        "translation_lang_codes": list(translation_lang_codes),
        "relation_fields_seen": sorted(
            field
            for field in WIKTEXTRACT_RELATION_FIELDS
            if any(_as_list(record.get(field)) for record in records)
            or any(_as_list(sense.get(field)) for sense in senses)
        ),
    }
    return counts, exclusions, metadata


def _entry_counts(entry: DictionaryEntry) -> dict[str, int]:
    html_counts = count_entry_semantic_elements(entry)
    examples = [
        *entry.examples,
        *[example for sense in entry.senses for example in sense.examples],
    ]
    related_terms = [
        *entry.related_terms,
        *[related for sense in entry.senses for related in sense.related_terms],
    ]
    relation_by_name: dict[str, set[str]] = defaultdict(set)
    for related in related_terms:
        relation = _normalize_text(related.relation) or "related"
        relation_by_name[relation].add(
            "|".join([_normalize_key(related.term), relation])
        )
    audio_refs = {
        _normalize_text(audio.api_url or audio.original_path)
        for audio in entry.audio
        if _normalize_text(audio.api_url or audio.original_path)
    }
    audio_refs.update(
        _normalize_text(pron.audio.api_url or pron.audio.original_path)
        for pron in entry.pronunciations
        if pron.audio
        and _normalize_text(pron.audio.api_url or pron.audio.original_path)
    )
    counts = {
        "senses": len(entry.senses),
        "definitions": html_counts.get("definitions", 0),
        "examples": html_counts.get("examples", 0),
        "audio_links": html_counts.get("audio_links", 0),
        "image_assets": html_counts.get("image_assets", 0),
        "forms_inflections": html_counts.get("forms_inflections", 0),
        "collocations": html_counts.get("collocations", 0),
        "phrase_idiom_blocks": html_counts.get("phrase_idiom_blocks", 0),
        "related_cross_reference_links": html_counts.get(
            "related_cross_reference_links",
            0,
        ),
        "forms": len(entry.forms),
        "pronunciations": len(entry.pronunciations),
        "audio": len(audio_refs),
        "translations": len(
            {
                (item.language, item.text)
                for item in [
                    *entry.translations,
                    *(t for s in entry.senses for t in s.translations),
                ]
            }
        ),
        "explicit_edges": sum(
            1
            for term in related_terms
            if "edge_metadata" in term.metadata.get("upstream", {})
        ),
        "tags_topics": len(
            set(
                _normalize_text(item)
                for item in [
                    *entry.tags,
                    *entry.labels,
                    *[
                        label
                        for sense in entry.senses
                        for label in [*sense.tags, *sense.labels]
                    ],
                ]
                if _normalize_text(item)
            )
        ),
        "relation_terms": sum(len(values) for values in relation_by_name.values()),
        "raw_glosses": sum(
            len(_as_list(sense.metadata.get("raw_glosses"))) for sense in entry.senses
        ),
        "sense_ids": sum(
            len(_as_list(sense.metadata.get("upstream", {}).get("sense_ids")))
            for sense in entry.senses
        ),
        "form_of_links": len(
            [link for link in entry.links if link.relation == "form_of"]
        ),
        "alt_of_links": len(
            [link for link in entry.links if link.relation == "alt_of"]
        ),
        "examples_with_offsets": sum(
            1 for example in examples if example.metadata.get("bold_text_offsets")
        ),
    }
    for relation, values in relation_by_name.items():
        counts[f"relation_terms.{relation}"] = len(values)
    return counts


def _wiktextract_relation_terms(records: list[dict[str, Any]]) -> dict[str, set[str]]:
    result: dict[str, set[str]] = defaultdict(set)
    containers = [
        *records,
        *[
            sense
            for record in records
            for sense in _as_list(record.get("senses"))
            if isinstance(sense, dict)
        ],
    ]
    for container in containers:
        for field, relation in WIKTEXTRACT_RELATION_FIELDS.items():
            for item in _as_list(container.get(field)):
                if isinstance(item, dict):
                    term = _normalize_text(item.get("word"))
                else:
                    term = _normalize_text(item)
                if term:
                    result[relation].add("|".join([_normalize_key(term), relation]))
    return result


def _wiktextract_pronunciations(records: list[dict[str, Any]]) -> set[str]:
    result: set[str] = set()
    for sound in _wiktextract_sounds(records):
        if _stripped(sound.get("ipa")):
            result.add("|".join(["ipa", _normalize_text(sound.get("ipa"))]))
        if _stripped(sound.get("enpr")):
            result.add("|".join(["enpr", _normalize_text(sound.get("enpr"))]))
    return result


def _wiktextract_audio_refs(records: list[dict[str, Any]]) -> set[str]:
    return {
        _normalize_text(
            sound.get("mp3_url") or sound.get("ogg_url") or sound.get("audio")
        )
        for sound in _wiktextract_sounds(records)
        if _normalize_text(
            sound.get("mp3_url") or sound.get("ogg_url") or sound.get("audio")
        )
    }


def _wiktextract_sounds(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        sound
        for record in records
        for sound in _as_list(record.get("sounds"))
        if isinstance(sound, dict)
    ]


def _wiktextract_tags(
    records: list[dict[str, Any]], senses: list[dict[str, Any]]
) -> set[str]:
    return {
        _normalize_text(item)
        for item in [
            *[
                tag
                for record in records
                for tag in [
                    *_as_list(record.get("tags")),
                    *_as_list(record.get("topics")),
                ]
            ],
            *[
                tag
                for sense in senses
                for tag in [
                    *_as_list(sense.get("tags")),
                    *_as_list(sense.get("topics")),
                    sense.get("qualifier"),
                ]
            ],
        ]
        if _normalize_text(item)
    }


def _wiktextract_sense_links(senses: list[dict[str, Any]], field: str) -> set[str]:
    return {
        _normalize_text(item.get("word") if isinstance(item, dict) else item)
        for sense in senses
        for item in _as_list(sense.get(field))
        if _normalize_text(item.get("word") if isinstance(item, dict) else item)
    }


def _artifact_db_path(artifact_dir: Path, source_id: str) -> Path:
    manifest_path = artifact_dir / source_id / "manifest.json"
    if not manifest_path.exists():
        return artifact_dir / source_id / "dictionary.db"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    return (
        artifact_dir / source_id / str(manifest.get("artifact_file") or "dictionary.db")
    )


def _translation_lang_codes(
    args: argparse.Namespace,
    source_spec: dict[str, Any],
) -> tuple[str, ...]:
    explicit = getattr(args, "translation_lang_code", None)
    if explicit:
        return tuple(dict.fromkeys(code.strip() for code in explicit if code.strip()))
    languages = source_spec.get("translation_languages")
    if isinstance(languages, list):
        return tuple(
            code
            for language in languages
            for code in (("cmn", "zh") if language == "zh" else (language,))
        )
    metadata = (
        source_spec.get("metadata")
        if isinstance(source_spec.get("metadata"), dict)
        else {}
    )
    configured = metadata.get("translation_lang_codes")
    if isinstance(configured, list):
        values = tuple(str(code).strip() for code in configured if str(code).strip())
        if values:
            return values
    return DEFAULT_TRANSLATION_LANG_CODES


def _parse_ecdict_exchange(value: Any) -> dict[str, list[str]]:
    result: dict[str, list[str]] = {}
    for item in str(value or "").split("/"):
        if ":" not in item:
            continue
        code, raw_values = item.split(":", 1)
        values = [part.strip() for part in raw_values.split(",") if part.strip()]
        if values:
            result.setdefault(code.strip(), []).extend(values)
    return result


def _split_lines(value: Any) -> list[str]:
    return [line.strip() for line in str(value or "").splitlines() if line.strip()]


def _split_tokens(value: Any) -> list[str]:
    return [item.strip() for item in str(value or "").split() if item.strip()]


def _as_list(value: Any) -> list[Any]:
    return value if isinstance(value, list) else []


def _normalize_word(value: Any) -> str:
    return " ".join(str(value or "").strip().split())


def _normalize_key(value: Any) -> str:
    return _normalize_word(value).lower()


def _normalize_text(value: Any) -> str:
    return " ".join(str(value or "").strip().split())


def _stripped(value: Any) -> str:
    return str(value or "").strip()


def _skipped(reason: str) -> dict[str, Any]:
    return {"skipped": True, "reason": reason}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Benchmark runtime dictionary artifact completeness against original "
            "source records sampled from the artifact."
        )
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
        help="Use a maintained benchmark word profile instead of random sampling.",
    )
    parser.add_argument("--sample-size", type=int, default=DEFAULT_SAMPLE_SIZE)
    parser.add_argument("--seed", type=int, default=DEFAULT_SEED)
    parser.add_argument("--ecdict-source-db", type=Path)
    parser.add_argument("--wiktextract-jsonl", type=Path)
    parser.add_argument("--wordnet-xml", type=Path)
    parser.add_argument("--opengloss-path", type=Path)
    parser.add_argument("--translation-lang-code", action="append", default=None)
    parser.add_argument("--max-jsonl-records", type=int)
    parser.add_argument(
        "--jsonl-full-scan",
        action="store_true",
        help=(
            "Scan the full Wiktextract JSONL even after all sampled word groups "
            "were found. By default the benchmark assumes the compiler input is "
            "grouped by word and exits after the sampled groups are read."
        ),
    )
    parser.add_argument(
        "--html-from-artifact",
        action="store_true",
        help="Use materialized_html_entries as source HTML for local audit artifacts.",
    )
    parser.add_argument("--output-json", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument(
        "--fail-on-parity",
        action="store_true",
        help="Exit non-zero when required source/runtime parity metrics fail.",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    report = asyncio.run(run_benchmark(args))
    args.output_json.parent.mkdir(parents=True, exist_ok=True)
    args.output_json.write_text(
        json.dumps(report, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(f"Wrote JSON report to {args.output_json}")
    for source_id, source_report in report["sources"].items():
        if source_report.get("skipped"):
            print(f"[{source_id}] skipped: {source_report['reason']}")
            continue
        print(
            f"[{source_id}] sampled={source_report['sampled_word_count']} "
            f"score={source_report['parity_score']:.4f} "
            f"failed_metrics={source_report['failed_required_metric_count']} "
            f"required_metrics={source_report['required_metric_count']}"
        )
    if args.fail_on_parity and report.get("parity_failed"):
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
