from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--old", type=Path, required=True)
    parser.add_argument("--new", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--markdown", type=Path, required=True)
    parser.add_argument("--baseline-label", default="baseline")
    parser.add_argument("--candidate-label", default="candidate")
    parser.add_argument("--assert-no-regressions", action="store_true")
    return parser.parse_args()


def _read_run(path: Path) -> dict[str, Any]:
    summary: dict[str, Any] | None = None
    completed: dict[str, Any] | None = None
    books: dict[str, dict[str, Any]] = {}
    with path.open("r", encoding="utf-8") as stream:
        for line_number, raw_line in enumerate(stream, start=1):
            if not raw_line.strip():
                continue
            item = json.loads(raw_line)
            kind = item.get("kind")
            if kind == "summary":
                summary = item
            elif kind == "completed":
                completed = item
            elif kind == "book":
                filename = str(item["filename"])
                if filename in books:
                    raise ValueError(
                        f"duplicate book at {path}:{line_number}: {filename}"
                    )
                books[filename] = item
            else:
                raise ValueError(f"unknown record kind at {path}:{line_number}: {kind}")
    if summary is None or completed is None:
        raise ValueError(f"incomplete run: {path}")
    if len(books) != int(summary["input_count"]):
        raise ValueError(
            f"book count mismatch in {path}: {len(books)} != {summary['input_count']}"
        )
    return {"summary": summary, "completed": completed, "books": books}


def _sha(value: Any) -> str:
    encoded = json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _normalized_path(value: Any) -> str:
    return str(value or "").replace("\\", "/").lstrip("./").lower()


def _locator_identity(unit: dict[str, Any]) -> tuple[Any, ...] | None:
    detail = unit.get("detail_json") if "detail_json" in unit else unit
    detail = detail or {}
    document_path = _normalized_path(detail.get("document_path"))
    start = str(detail.get("start_fragment") or "")
    end = str(detail.get("end_fragment") or "")
    href = _normalized_path(detail.get("href"))
    if document_path:
        # Heading-only chapters can share a document and have no fragment IDs.
        # Their explicit physical ranges are distinct locators, not ambiguity.
        physical_start = detail.get("physical_sentence_start")
        physical_end = detail.get("physical_sentence_end")
        if (
            not start
            and not end
            and type(physical_start) is int
            and type(physical_end) is int
            and 0 <= physical_start < physical_end
        ):
            return ("document_range", document_path, physical_start, physical_end)
        return ("document", document_path, start, end)
    if href:
        return ("href", href)
    return None


def _display_unit(unit: dict[str, Any], ordinal: int | None = None) -> dict[str, Any]:
    detail = unit.get("detail_json") if "detail_json" in unit else unit
    detail = detail or {}
    result = {
        "ordinal": ordinal,
        "source_id": unit.get("source_id"),
        "title": unit.get("title"),
        "href": detail.get("href"),
        "document_path": detail.get("document_path"),
        "start_fragment": detail.get("start_fragment"),
        "end_fragment": detail.get("end_fragment"),
        "physical_article_index": detail.get("physical_article_index"),
        "physical_sentence_start": detail.get("physical_sentence_start"),
        "physical_sentence_end": detail.get("physical_sentence_end"),
    }
    if "text_sha256" in unit:
        result["text_sha256"] = unit.get("text_sha256")
        result["text_length"] = unit.get("text_length")
    return result


def _unique_locator_matches(
    old_units: list[dict[str, Any]], new_units: list[dict[str, Any]]
) -> tuple[dict[int, int], list[dict[str, Any]]]:
    old_by_key: dict[tuple[Any, ...], list[int]] = defaultdict(list)
    new_by_key: dict[tuple[Any, ...], list[int]] = defaultdict(list)
    for index, unit in enumerate(old_units):
        key = _locator_identity(unit)
        if key is not None:
            old_by_key[key].append(index)
    for index, unit in enumerate(new_units):
        key = _locator_identity(unit)
        if key is not None:
            new_by_key[key].append(index)

    matches: dict[int, int] = {}
    ambiguous: list[dict[str, Any]] = []
    for key in sorted(set(old_by_key) & set(new_by_key), key=str):
        old_indexes = old_by_key[key]
        new_indexes = new_by_key[key]
        if len(old_indexes) == 1 and len(new_indexes) == 1:
            matches[old_indexes[0]] = new_indexes[0]
        else:
            ambiguous.append(
                {
                    "locator": list(key),
                    "old_ordinals": old_indexes,
                    "new_ordinals": new_indexes,
                }
            )
    return matches, ambiguous


def _range_overlap(old: dict[str, Any], new: dict[str, Any]) -> bool:
    old_detail = old.get("detail_json") if "detail_json" in old else old
    new_detail = new.get("detail_json") if "detail_json" in new else new
    old_detail = old_detail or {}
    new_detail = new_detail or {}
    if _normalized_path(old_detail.get("document_path")) != _normalized_path(
        new_detail.get("document_path")
    ):
        return False
    try:
        old_start = int(old_detail.get("physical_sentence_start"))
        old_end = int(old_detail.get("physical_sentence_end"))
        new_start = int(new_detail.get("physical_sentence_start"))
        new_end = int(new_detail.get("physical_sentence_end"))
    except (TypeError, ValueError):
        return False
    return max(old_start, new_start) < min(old_end, new_end)


def _unit_model_version(unit: dict[str, Any]) -> int | None:
    payload = unit.get("detail_json") if "detail_json" in unit else unit
    payload = payload or {}
    try:
        version = int(payload.get("unit_model_version"))
    except (TypeError, ValueError):
        match = re.search(r"@u(\d+):", str(unit.get("source_id") or ""))
        version = int(match.group(1)) if match else 0
    return version if version > 0 else None


def _compare_units(
    old_units: list[dict[str, Any]], new_units: list[dict[str, Any]]
) -> dict[str, Any]:
    matches, ambiguous = _unique_locator_matches(old_units, new_units)
    matched_new = set(matches.values())
    moved: list[dict[str, Any]] = []
    source_id_changed: list[dict[str, Any]] = []
    text_changed: list[dict[str, Any]] = []
    metadata_changed: list[dict[str, Any]] = []
    unchanged = 0
    for old_index, new_index in sorted(matches.items()):
        old = old_units[old_index]
        new = new_units[new_index]
        if old_index != new_index:
            moved.append(
                {
                    "old": _display_unit(old, old_index),
                    "new": _display_unit(new, new_index),
                }
            )
        if old.get("source_id") != new.get("source_id"):
            source_id_changed.append(
                {
                    "old": _display_unit(old, old_index),
                    "new": _display_unit(new, new_index),
                }
            )
        text_fields = ("text_sha256", "text_length", "word_count")
        changed_text_fields = [
            field for field in text_fields if old.get(field) != new.get(field)
        ]
        if changed_text_fields:
            text_changed.append(
                {
                    "old": _display_unit(old, old_index),
                    "new": _display_unit(new, new_index),
                    "fields": changed_text_fields,
                }
            )
        metadata_fields = (
            "title",
            "split_strategy",
            "fallback_strategy",
            "parse_quality_status",
            "physical_article_index",
            "physical_sentence_start",
            "physical_sentence_end",
        )
        changed_metadata = [
            field for field in metadata_fields if old.get(field) != new.get(field)
        ]
        if changed_metadata:
            metadata_changed.append(
                {
                    "old": _display_unit(old, old_index),
                    "new": _display_unit(new, new_index),
                    "fields": changed_metadata,
                }
            )
        if (
            old_index == new_index
            and old.get("source_id") == new.get("source_id")
            and not changed_text_fields
            and not changed_metadata
        ):
            unchanged += 1

    unmatched_old = [i for i in range(len(old_units)) if i not in matches]
    unmatched_new = [i for i in range(len(new_units)) if i not in matched_new]
    overlap_groups: list[dict[str, Any]] = []
    for old_index in unmatched_old:
        overlapping_new = [
            new_index
            for new_index in unmatched_new
            if _range_overlap(old_units[old_index], new_units[new_index])
        ]
        if overlapping_new:
            overlap_groups.append(
                {
                    "old": _display_unit(old_units[old_index], old_index),
                    "new": [
                        _display_unit(new_units[index], index)
                        for index in overlapping_new
                    ],
                }
            )

    ordinal_collisions: list[dict[str, Any]] = []
    for index in range(min(len(old_units), len(new_units))):
        old_key = _locator_identity(old_units[index])
        new_key = _locator_identity(new_units[index])
        if old_key != new_key:
            ordinal_collisions.append(
                {
                    "ordinal": index,
                    "old": _display_unit(old_units[index], index),
                    "new": _display_unit(new_units[index], index),
                    "same_source_id": old_units[index].get("source_id")
                    == new_units[index].get("source_id"),
                }
            )

    old_model_versions = sorted(
        {
            version
            for unit in old_units
            if (version := _unit_model_version(unit)) is not None
        }
    )
    new_model_versions = sorted(
        {
            version
            for unit in new_units
            if (version := _unit_model_version(unit)) is not None
        }
    )
    durable_metadata_fields = {
        "physical_article_index",
        "physical_sentence_start",
        "physical_sentence_end",
    }
    durable_identity_changed = bool(
        source_id_changed
        or unmatched_old
        or unmatched_new
        or ordinal_collisions
        or any(
            durable_metadata_fields.intersection(change.get("fields") or [])
            for change in metadata_changed
        )
    )
    model_version_bumped = bool(
        durable_identity_changed
        and old_model_versions
        and new_model_versions
        and min(new_model_versions) > max(old_model_versions)
    )

    return {
        "old_count": len(old_units),
        "new_count": len(new_units),
        "old_unit_model_versions": old_model_versions,
        "new_unit_model_versions": new_model_versions,
        "durable_identity_changed": durable_identity_changed,
        "model_version_bumped": model_version_bumped,
        "unique_locator_match_count": len(matches),
        "unchanged_count": unchanged,
        "moved": moved,
        "source_id_changed": source_id_changed,
        "text_changed": text_changed,
        "metadata_changed": metadata_changed,
        "ambiguous_locators": ambiguous,
        "unmatched_old": [
            _display_unit(old_units[index], index) for index in unmatched_old
        ],
        "unmatched_new": [
            _display_unit(new_units[index], index) for index in unmatched_new
        ],
        "overlap_groups": overlap_groups,
        "ordinal_collisions": ordinal_collisions,
    }


def _compare_assets(old: dict[str, Any], new: dict[str, Any]) -> dict[str, Any]:
    old_by_path = {asset["path"]: asset for asset in old.get("assets", [])}
    new_by_path = {asset["path"]: asset for asset in new.get("assets", [])}
    changed = []
    for path in sorted(set(old_by_path) & set(new_by_path)):
        fields = ("ok", "size", "sha256", "media_type")
        changed_fields = [
            field
            for field in fields
            if old_by_path[path].get(field) != new_by_path[path].get(field)
        ]
        if changed_fields:
            changed.append(
                {
                    "path": path,
                    "fields": changed_fields,
                    "old": {field: old_by_path[path].get(field) for field in fields},
                    "new": {field: new_by_path[path].get(field) for field in fields},
                }
            )
    return {
        "old_referenced_count": old.get("referenced_count", 0),
        "new_referenced_count": new.get("referenced_count", 0),
        "old_readable_count": old.get("readable_count", 0),
        "new_readable_count": new.get("readable_count", 0),
        "removed_paths": sorted(set(old_by_path) - set(new_by_path)),
        "added_paths": sorted(set(new_by_path) - set(old_by_path)),
        "changed": changed,
    }


def _toc_projection(items: list[dict[str, Any]], include_source_id: bool) -> list[Any]:
    result = []
    for item in items:
        projected = {
            "title": item.get("title"),
            "href": item.get("href"),
            "fragment": item.get("fragment"),
            "chapter_index": item.get("chapter_index"),
        }
        if include_source_id:
            projected["source_id"] = item.get("source_id")
        result.append(projected)
    return result


def _compare_book(old: dict[str, Any], new: dict[str, Any]) -> dict[str, Any]:
    result: dict[str, Any] = {
        "filename": old["filename"],
        "same_input_sha256": old.get("sha256") == new.get("sha256"),
        "old_error": {
            key: old.get(key) for key in ("error_type", "error") if old.get(key)
        },
        "new_error": {
            key: new.get(key) for key in ("error_type", "error") if new.get(key)
        },
    }
    if result["old_error"] or result["new_error"]:
        result["changed"] = result["old_error"] != result["new_error"]
        return result

    scalar_fields = (
        "book_id",
        "article_count",
        "article_signature_sha256",
        "book_text_sha256",
        "book_text_length",
        "total_text_length",
        "total_word_count",
        "total_sentence_count",
        "toc_count",
    )
    result["scalar_changes"] = {
        field: {"old": old.get(field), "new": new.get(field)}
        for field in scalar_fields
        if old.get(field) != new.get(field)
    }
    old_seconds = float(old.get("parse_seconds") or 0.0)
    new_seconds = float(new.get("parse_seconds") or 0.0)
    result["performance"] = {
        "old_seconds": old_seconds,
        "new_seconds": new_seconds,
        "new_over_old": new_seconds / old_seconds if old_seconds else None,
    }
    result["parse_report_changed"] = old.get("parse_report") != new.get("parse_report")
    result["parse_report"] = {
        "old": old.get("parse_report"),
        "new": new.get("parse_report"),
    }
    old_toc = old.get("toc") or []
    new_toc = new.get("toc") or []
    result["toc"] = {
        "structure_equal": _toc_projection(old_toc, False)
        == _toc_projection(new_toc, False),
        "source_ids_equal": _toc_projection(old_toc, True)
        == _toc_projection(new_toc, True),
        "old_sha256": _sha(_toc_projection(old_toc, True)),
        "new_sha256": _sha(_toc_projection(new_toc, True)),
    }
    result["articles"] = _compare_units(
        old.get("articles") or [], new.get("articles") or []
    )
    result["index"] = _compare_units(
        old.get("index_entries") or [], new.get("index_entries") or []
    )
    result["assets"] = _compare_assets(old.get("assets") or {}, new.get("assets") or {})
    result["changed"] = bool(
        result["scalar_changes"]
        or result["parse_report_changed"]
        or not result["toc"]["structure_equal"]
        or not result["toc"]["source_ids_equal"]
        or result["articles"]["moved"]
        or result["articles"]["text_changed"]
        or result["articles"]["metadata_changed"]
        or result["articles"]["unmatched_old"]
        or result["articles"]["unmatched_new"]
        or result["index"]["old_count"] != result["index"]["new_count"]
        or result["index"]["moved"]
        or result["index"]["source_id_changed"]
        or result["index"]["text_changed"]
        or result["index"]["metadata_changed"]
        or result["index"]["unmatched_old"]
        or result["index"]["unmatched_new"]
        or result["index"]["ordinal_collisions"]
        or result["assets"]["removed_paths"]
        or result["assets"]["added_paths"]
        or result["assets"]["changed"]
    )
    return result


def _sum_nested(books: list[dict[str, Any]], section: str, field: str) -> int:
    return sum(len(book.get(section, {}).get(field, [])) for book in books)


def _quality_status(value: Any) -> str:
    if not isinstance(value, dict):
        return "unknown"
    return str(value.get("quality_status") or "unknown")


def _book_regression_reasons(book: dict[str, Any]) -> list[str]:
    if book.get("new_error") and not book.get("old_error"):
        return ["new_runner_error"]
    if book.get("old_error") or book.get("new_error"):
        return []

    reasons: list[str] = []
    index = book["index"]
    if int(index["new_count"]) < int(index["old_count"]):
        reasons.append("index_entry_count_drop")
    if int(index["old_count"]) > 0 and int(index["new_count"]) == 0:
        reasons.append("zero_index_regression")
    if index["unmatched_old"]:
        reasons.append("index_entries_removed")
    if index["durable_identity_changed"] and not index["model_version_bumped"]:
        reasons.append("durable_identity_change_without_model_version_bump")

    old_quality = _quality_status(book["parse_report"]["old"])
    new_quality = _quality_status(book["parse_report"]["new"])
    quality_rank = {
        "ready": 0,
        "ready_with_warnings": 1,
        "unknown": 1,
        "degraded": 2,
        "failed": 3,
    }
    if new_quality in {"degraded", "failed"} and quality_rank.get(
        new_quality, 1
    ) > quality_rank.get(old_quality, 1):
        reasons.append("parse_quality_regression")
    return reasons


def _comparison_outcome(
    summary: dict[str, Any], *, assert_no_regressions: bool
) -> tuple[str, int]:
    has_regressions = int(summary.get("regression_book_count") or 0) > 0
    if not has_regressions:
        return "completed", 0
    if assert_no_regressions:
        return "failed", 1
    return "completed_with_failures", 0


def _build_report(old_run: dict[str, Any], new_run: dict[str, Any]) -> dict[str, Any]:
    old_names = set(old_run["books"])
    new_names = set(new_run["books"])
    if old_names != new_names:
        raise ValueError(
            f"input filenames differ: old-only={sorted(old_names - new_names)}, "
            f"new-only={sorted(new_names - old_names)}"
        )
    books = [
        _compare_book(old_run["books"][name], new_run["books"][name])
        for name in sorted(old_names)
    ]
    for book in books:
        book["regression_reasons"] = _book_regression_reasons(book)
    valid = [book for book in books if not book["old_error"] and not book["new_error"]]
    ratios = [
        book["performance"]["new_over_old"]
        for book in valid
        if book["performance"]["new_over_old"] is not None
        and math.isfinite(book["performance"]["new_over_old"])
    ]
    quality_transitions = Counter(
        (
            str((book["parse_report"]["old"] or {}).get("quality_status", "unknown")),
            str((book["parse_report"]["new"] or {}).get("quality_status", "unknown")),
        )
        for book in valid
    )
    ordinal_collision_books = [
        book["filename"] for book in valid if book["index"]["ordinal_collisions"]
    ]
    input_hash_mismatches = [
        book["filename"] for book in books if not book["same_input_sha256"]
    ]
    index_count_drop_books = [
        book["filename"]
        for book in valid
        if int(book["index"]["new_count"]) < int(book["index"]["old_count"])
    ]
    zero_index_regression_books = [
        book["filename"]
        for book in valid
        if int(book["index"]["old_count"]) > 0 and int(book["index"]["new_count"]) == 0
    ]
    new_error_regression_books = [
        book["filename"]
        for book in books
        if "new_runner_error" in book["regression_reasons"]
    ]
    quality_regression_books = [
        book["filename"]
        for book in books
        if "parse_quality_regression" in book["regression_reasons"]
    ]
    regression_books = [
        book["filename"] for book in books if book["regression_reasons"]
    ]
    durable_identity_change_books = [
        book["filename"] for book in valid if book["index"]["durable_identity_changed"]
    ]
    unversioned_identity_change_books = [
        book["filename"]
        for book in valid
        if book["index"]["durable_identity_changed"]
        and not book["index"]["model_version_bumped"]
    ]
    return {
        "old_run": {"summary": old_run["summary"], "completed": old_run["completed"]},
        "new_run": {"summary": new_run["summary"], "completed": new_run["completed"]},
        "summary": {
            "input_count": len(books),
            "valid_in_both_count": len(valid),
            "same_input_sha256_count": len(books) - len(input_hash_mismatches),
            "input_hash_mismatches": input_hash_mismatches,
            "changed_book_count": sum(bool(book["changed"]) for book in books),
            "unchanged_book_count": sum(not bool(book["changed"]) for book in books),
            "error_changed_count": sum(
                book["old_error"] != book["new_error"] for book in books
            ),
            "toc_structure_changed_count": sum(
                not book["toc"]["structure_equal"] for book in valid
            ),
            "body_hash_changed_count": sum(
                "book_text_sha256" in book["scalar_changes"] for book in valid
            ),
            "article_count_changed_count": sum(
                "article_count" in book["scalar_changes"] for book in valid
            ),
            "quality_transitions": {
                f"{old}->{new}": count
                for (old, new), count in sorted(quality_transitions.items())
            },
            "article_moved_count": _sum_nested(valid, "articles", "moved"),
            "article_text_changed_count": _sum_nested(
                valid, "articles", "text_changed"
            ),
            "article_unmatched_old_count": _sum_nested(
                valid, "articles", "unmatched_old"
            ),
            "article_unmatched_new_count": _sum_nested(
                valid, "articles", "unmatched_new"
            ),
            "old_index_entry_count": sum(
                len(book.get("index_entries") or [])
                for book in old_run["books"].values()
            ),
            "new_index_entry_count": sum(
                len(book.get("index_entries") or [])
                for book in new_run["books"].values()
            ),
            "index_count_drop_book_count": len(index_count_drop_books),
            "index_count_drop_books": index_count_drop_books,
            "index_unmatched_old_count": _sum_nested(valid, "index", "unmatched_old"),
            "index_unmatched_new_count": _sum_nested(valid, "index", "unmatched_new"),
            "zero_index_regression_count": len(zero_index_regression_books),
            "zero_index_regression_books": zero_index_regression_books,
            "new_error_regression_count": len(new_error_regression_books),
            "new_error_regression_books": new_error_regression_books,
            "quality_regression_count": len(quality_regression_books),
            "quality_regression_books": quality_regression_books,
            "regression_book_count": len(regression_books),
            "regression_books": regression_books,
            "durable_identity_change_book_count": len(durable_identity_change_books),
            "durable_identity_change_books": durable_identity_change_books,
            "unversioned_identity_change_book_count": len(
                unversioned_identity_change_books
            ),
            "unversioned_identity_change_books": unversioned_identity_change_books,
            "index_ordinal_collision_count": _sum_nested(
                valid, "index", "ordinal_collisions"
            ),
            "index_ordinal_collision_book_count": len(ordinal_collision_books),
            "index_ordinal_collision_books": ordinal_collision_books,
            "asset_removed_path_count": _sum_nested(valid, "assets", "removed_paths"),
            "asset_added_path_count": _sum_nested(valid, "assets", "added_paths"),
            "asset_changed_count": _sum_nested(valid, "assets", "changed"),
            "total_old_parse_seconds": sum(
                book["performance"]["old_seconds"] for book in valid
            ),
            "total_new_parse_seconds": sum(
                book["performance"]["new_seconds"] for book in valid
            ),
            "median_new_over_old": sorted(ratios)[len(ratios) // 2] if ratios else None,
        },
        "books": books,
    }


def _markdown(
    report: dict[str, Any], *, baseline_label: str, candidate_label: str
) -> str:
    summary = report["summary"]
    risky = [
        book
        for book in report["books"]
        if not book.get("old_error")
        and not book.get("new_error")
        and (
            book["index"]["ordinal_collisions"]
            or book["index"]["old_count"] != book["index"]["new_count"]
            or book["index"]["unmatched_old"]
            or book["index"]["unmatched_new"]
            or book["articles"]["unmatched_old"]
            or book["articles"]["unmatched_new"]
            or not book["toc"]["structure_equal"]
        )
    ]
    lines = [
        f"# EPUB {baseline_label} vs {candidate_label} A/B",
        "",
        f"- Inputs: {summary['input_count']} ({summary['same_input_sha256_count']} byte-identical)",
        f"- Valid in both: {summary['valid_in_both_count']}",
        f"- Changed books: {summary['changed_book_count']}",
        f"- TOC structure changes: {summary['toc_structure_changed_count']}",
        f"- Body hash changes: {summary['body_hash_changed_count']}",
        f"- Article-count changes: {summary['article_count_changed_count']}",
        f"- Index entries old/new: {summary['old_index_entry_count']}/{summary['new_index_entry_count']}",
        f"- Books with index-count drops / zero-index regressions: {summary['index_count_drop_book_count']}/{summary['zero_index_regression_count']}",
        f"- Unmatched old/new index entries: {summary['index_unmatched_old_count']}/{summary['index_unmatched_new_count']}",
        f"- New runner errors / quality regressions: {summary['new_error_regression_count']}/{summary['quality_regression_count']}",
        f"- Regression books: {summary['regression_book_count']}",
        f"- Durable identity changes / missing model bumps: {summary['durable_identity_change_book_count']}/{summary['unversioned_identity_change_book_count']}",
        f"- Books with ordinal/source-id collisions: {summary['index_ordinal_collision_book_count']}",
        f"- Total ordinal/source-id collisions: {summary['index_ordinal_collision_count']}",
        f"- Article locators moved: {summary['article_moved_count']}",
        f"- Old/new unmatched articles: {summary['article_unmatched_old_count']}/{summary['article_unmatched_new_count']}",
        f"- Asset paths removed/added/changed: {summary['asset_removed_path_count']}/{summary['asset_added_path_count']}/{summary['asset_changed_count']}",
        f"- Parse seconds old/new: {summary['total_old_parse_seconds']:.2f}/{summary['total_new_parse_seconds']:.2f}",
        "",
        "## Quality transitions",
        "",
    ]
    lines.extend(
        f"- {transition}: {count}"
        for transition, count in summary["quality_transitions"].items()
    )
    lines.extend(["", "## Progress/TOC risk books", ""])
    if not risky:
        lines.append("None.")
    else:
        lines.append(
            "| Book | old→new units | ordinal collisions | unmatched old/new | TOC changed |"
        )
        lines.append("| --- | ---: | ---: | ---: | --- |")
        for book in risky:
            lines.append(
                "| "
                + book["filename"].replace("|", "\\|")
                + f" | {book['index']['old_count']}→{book['index']['new_count']}"
                + f" | {len(book['index']['ordinal_collisions'])}"
                + f" | {len(book['articles']['unmatched_old'])}/{len(book['articles']['unmatched_new'])}"
                + f" | {'yes' if not book['toc']['structure_equal'] else 'no'} |"
            )
    errors = [
        book
        for book in report["books"]
        if book.get("old_error") or book.get("new_error")
    ]
    lines.extend(["", "## Runner errors", ""])
    if not errors:
        lines.append("None.")
    else:
        for book in errors:
            lines.append(
                f"- `{book['filename']}` — old={book.get('old_error') or 'ok'} "
                f"new={book.get('new_error') or 'ok'}"
            )
    lines.append("")
    return "\n".join(lines)


def main() -> int:
    args = _parse_args()
    old_run = _read_run(args.old)
    new_run = _read_run(args.new)
    report = _build_report(old_run, new_run)
    report["status"] = _comparison_outcome(
        report["summary"], assert_no_regressions=False
    )[0]
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    args.markdown.write_text(
        _markdown(
            report,
            baseline_label=args.baseline_label,
            candidate_label=args.candidate_label,
        ),
        encoding="utf-8",
    )
    print(json.dumps(report["summary"], ensure_ascii=False, indent=2))
    return _comparison_outcome(
        report["summary"],
        assert_no_regressions=bool(args.assert_no_regressions),
    )[1]


if __name__ == "__main__":
    raise SystemExit(main())
