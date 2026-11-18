from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from lumoralingo_dictionary.schemas.artifact import DictionaryArtifactManifest


DEFAULT_WARN_PAYLOAD_BYTES = 64 * 1024


def audit_artifact_payloads(
    *,
    artifact_dir: str | Path,
    source: str = "all",
    words: list[str] | None = None,
    top: int = 10,
    warn_payload_bytes: int = DEFAULT_WARN_PAYLOAD_BYTES,
    max_payload_bytes: int | None = None,
) -> dict[str, Any]:
    artifact_dir = Path(artifact_dir)
    top = max(0, int(top))
    warn_payload_bytes = max(0, int(warn_payload_bytes or 0))
    words = _normalize_words(words or [])
    source_reports: dict[str, Any] = {}

    for manifest_path in _manifest_paths(artifact_dir, source):
        try:
            source_report = _audit_source(
                manifest_path=manifest_path,
                words=words,
                top=top,
                warn_payload_bytes=warn_payload_bytes,
                max_payload_bytes=max_payload_bytes,
            )
        except Exception as exc:
            source_id = manifest_path.parent.name
            source_report = {
                "source_id": source_id,
                "skipped": True,
                "reason": str(exc),
            }
        source_reports[source_report["source_id"]] = source_report

    if source != "all" and not source_reports:
        source_reports[source] = {
            "source_id": source,
            "skipped": True,
            "reason": "source manifest not found",
        }

    failures = collect_payload_size_failures(source_reports)
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "artifact_dir": str(artifact_dir),
        "requested": {
            "source": source,
            "words": words,
            "top": top,
            "warn_payload_bytes": warn_payload_bytes,
            "max_payload_bytes": max_payload_bytes,
        },
        "sources": source_reports,
        "payload_size_failed": bool(failures),
        "payload_size_failures": failures,
    }


def collect_payload_size_failures(
    source_reports: dict[str, Any],
) -> list[dict[str, Any]]:
    failures: list[dict[str, Any]] = []
    for source_id, source_report in source_reports.items():
        if not isinstance(source_report, dict) or source_report.get("skipped"):
            continue
        threshold = source_report.get("max_payload_bytes")
        if threshold is None:
            continue
        summary = source_report.get("payload_summary")
        if not isinstance(summary, dict):
            continue
        max_payload = int(summary.get("max_payload_size_bytes") or 0)
        if max_payload <= int(threshold):
            continue
        failures.append(
            {
                "source_id": source_id,
                "type": "max_payload_size_exceeded",
                "max_payload_size_bytes": max_payload,
                "max_payload_bytes": int(threshold),
                "largest_word": summary.get("largest_word"),
            }
        )
    return failures


def _manifest_paths(artifact_dir: Path, source: str) -> list[Path]:
    if source != "all":
        path = artifact_dir / source / "manifest.json"
        return [path] if path.exists() else []
    return sorted(artifact_dir.glob("*/manifest.json"))


def _audit_source(
    *,
    manifest_path: Path,
    words: list[str],
    top: int,
    warn_payload_bytes: int,
    max_payload_bytes: int | None,
) -> dict[str, Any]:
    manifest = DictionaryArtifactManifest.model_validate_json(
        manifest_path.read_text(encoding="utf-8")
    )
    report: dict[str, Any] = {
        "source_id": manifest.source_id,
        "display_name": manifest.display_name,
        "kind": manifest.kind,
        "capabilities": list(manifest.capabilities),
        "entry_count": manifest.entry_count,
        "warn_payload_bytes": warn_payload_bytes,
        "max_payload_bytes": max_payload_bytes,
    }
    if "entry" not in manifest.capabilities:
        report.update({"skipped": True, "reason": "source has no entry capability"})
        return report

    db_path = manifest_path.parent / manifest.artifact_file
    if not db_path.exists():
        report.update({"skipped": True, "reason": f"artifact DB not found: {db_path}"})
        return report

    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    try:
        summary = _payload_summary(
            conn,
            warn_payload_bytes=warn_payload_bytes,
            max_payload_bytes=max_payload_bytes,
        )
        report["payload_summary"] = summary
        report["largest_payloads"] = [
            _audit_payload_row(row, warn_payload_bytes=warn_payload_bytes)
            for row in _largest_payload_rows(conn, top=top)
        ]
        report["requested_words"] = [
            _audit_word(conn, word, warn_payload_bytes=warn_payload_bytes)
            for word in words
        ]
    finally:
        conn.close()
    return report


def _payload_summary(
    conn: sqlite3.Connection,
    *,
    warn_payload_bytes: int,
    max_payload_bytes: int | None,
) -> dict[str, Any]:
    row = conn.execute(
        """
        SELECT
            COUNT(*) AS materialized_entry_count,
            COALESCE(AVG(payload_size_bytes), 0) AS average_payload_size_bytes,
            COALESCE(MAX(payload_size_bytes), 0) AS max_payload_size_bytes,
            SUM(CASE WHEN payload_size_bytes > ? THEN 1 ELSE 0 END)
                AS warning_payload_count,
            SUM(CASE WHEN ? IS NOT NULL AND payload_size_bytes > ? THEN 1 ELSE 0 END)
                AS oversized_payload_count
        FROM materialized_entries
        """,
        (warn_payload_bytes, max_payload_bytes, max_payload_bytes),
    ).fetchone()
    largest = conn.execute(
        """
        SELECT entries.word, materialized_entries.payload_size_bytes
        FROM materialized_entries
        JOIN entries ON entries.id = materialized_entries.entry_id
        ORDER BY materialized_entries.payload_size_bytes DESC, entries.word
        LIMIT 1
        """
    ).fetchone()
    return {
        "materialized_entry_count": int(row["materialized_entry_count"] or 0),
        "average_payload_size_bytes": float(row["average_payload_size_bytes"] or 0),
        "max_payload_size_bytes": int(row["max_payload_size_bytes"] or 0),
        "largest_word": largest["word"] if largest else None,
        "warning_payload_count": int(row["warning_payload_count"] or 0),
        "oversized_payload_count": int(row["oversized_payload_count"] or 0),
    }


def _largest_payload_rows(conn: sqlite3.Connection, *, top: int) -> list[sqlite3.Row]:
    if top <= 0:
        return []
    return list(
        conn.execute(
            """
            SELECT
                entries.id AS entry_id,
                entries.word,
                entries.source_ref,
                materialized_entries.payload_json,
                materialized_entries.payload_size_bytes
            FROM materialized_entries
            JOIN entries ON entries.id = materialized_entries.entry_id
            ORDER BY materialized_entries.payload_size_bytes DESC, entries.word
            LIMIT ?
            """,
            (top,),
        )
    )


def _audit_word(
    conn: sqlite3.Connection,
    word: str,
    *,
    warn_payload_bytes: int,
) -> dict[str, Any]:
    row = _lookup_payload_row(conn, word)
    if row is None:
        return {"word": word, "found": False}
    return _audit_payload_row(
        row, requested_word=word, warn_payload_bytes=warn_payload_bytes
    )


def _lookup_payload_row(conn: sqlite3.Connection, word: str) -> sqlite3.Row | None:
    normalized = " ".join((word or "").strip().split())
    if not normalized:
        return None
    row = conn.execute(
        """
        SELECT
            entries.id AS entry_id,
            entries.word,
            entries.redirect_to,
            entries.source_ref,
            materialized_entries.payload_json,
            materialized_entries.payload_size_bytes
        FROM lookup_keys
        JOIN entries ON entries.id = lookup_keys.entry_id
        JOIN materialized_entries ON materialized_entries.entry_id = entries.id
        WHERE lookup_keys.key_lower = ?
        ORDER BY CASE lookup_keys.relation
            WHEN 'exact' THEN 0
            WHEN 'headword' THEN 1
            WHEN 'alias' THEN 2
            ELSE 3
        END, entries.id
        LIMIT 1
        """,
        (normalized.lower(),),
    ).fetchone()
    if row is not None:
        return row
    return conn.execute(
        """
        SELECT
            entries.id AS entry_id,
            entries.word,
            entries.redirect_to,
            entries.source_ref,
            materialized_entries.payload_json,
            materialized_entries.payload_size_bytes
        FROM entries
        JOIN materialized_entries ON materialized_entries.entry_id = entries.id
        WHERE entries.word_lower = ?
        ORDER BY entries.id
        LIMIT 1
        """,
        (normalized.lower(),),
    ).fetchone()


def _audit_payload_row(
    row: sqlite3.Row,
    *,
    warn_payload_bytes: int,
    requested_word: str | None = None,
) -> dict[str, Any]:
    payload_text = _payload_text(row["payload_json"])
    payload = json.loads(payload_text)
    payload_size = int(row["payload_size_bytes"] or len(payload_text.encode("utf-8")))
    report = {
        "word": requested_word or row["word"],
        "canonical_word": row["word"],
        "found": True,
        "entry_id": row["entry_id"],
        "source_ref": row["source_ref"],
        "payload_size_bytes": payload_size,
        "actual_payload_size_bytes": len(payload_text.encode("utf-8")),
        "warning": payload_size > warn_payload_bytes if warn_payload_bytes else False,
        "top_level_field_sizes": _top_level_field_sizes(
            payload, total_size=payload_size
        ),
        "potential_duplicate_fields": _potential_duplicate_fields(payload),
        "entry_counts": _entry_counts(payload),
    }
    return report


def _payload_text(payload_json: bytes | str) -> str:
    return (
        payload_json.decode("utf-8")
        if isinstance(payload_json, bytes)
        else payload_json
    )


def _top_level_field_sizes(
    payload: dict[str, Any],
    *,
    total_size: int,
) -> list[dict[str, Any]]:
    fields = []
    denominator = max(total_size, 1)
    for key, value in payload.items():
        size = _json_size(value)
        fields.append(
            {
                "field": key,
                "size_bytes": size,
                "share": size / denominator,
                "count": _container_count(value),
            }
        )
    return sorted(fields, key=lambda item: item["size_bytes"], reverse=True)


def _potential_duplicate_fields(payload: dict[str, Any]) -> list[dict[str, Any]]:
    hints = []
    hints.extend(
        _duplicate_hint(
            payload=payload,
            field="definitions",
            nested_values=_nested_definition_keys(payload),
            top_values=_definition_keys(payload.get("definitions")),
        )
    )
    hints.extend(
        _duplicate_hint(
            payload=payload,
            field="examples",
            nested_values=_nested_example_keys(payload),
            top_values=_example_keys(payload.get("examples")),
        )
    )
    hints.extend(
        _duplicate_hint(
            payload=payload,
            field="related_terms",
            nested_values=_nested_related_term_keys(payload),
            top_values=_related_term_keys(payload.get("related_terms")),
        )
    )
    return hints


def _duplicate_hint(
    *,
    payload: dict[str, Any],
    field: str,
    top_values: list[str],
    nested_values: list[str],
) -> list[dict[str, Any]]:
    if not top_values or not nested_values:
        return []
    nested_set = set(nested_values)
    overlap_count = sum(1 for value in top_values if value in nested_set)
    if not overlap_count:
        return []
    return [
        {
            "field": field,
            "top_level_count": len(top_values),
            "nested_count": len(nested_values),
            "overlap_count": overlap_count,
            "overlap_ratio": overlap_count / max(len(top_values), 1),
            "top_level_size_bytes": _json_size(payload.get(field)),
        }
    ]


def _entry_counts(payload: dict[str, Any]) -> dict[str, int]:
    fields = [
        "senses",
        "definitions",
        "examples",
        "forms",
        "pronunciations",
        "audio",
        "translations",
        "tags",
        "labels",
        "phrases",
        "idioms",
        "collocations",
        "related_terms",
    ]
    return {
        field: len(payload.get(field) or [])
        for field in fields
        if isinstance(payload.get(field), list)
    }


def _nested_definition_keys(payload: dict[str, Any]) -> list[str]:
    return [
        value
        for sense in _as_list(payload.get("senses"))
        if isinstance(sense, dict)
        for value in _definition_keys(sense.get("definitions"))
    ]


def _definition_keys(values: Any) -> list[str]:
    return [
        _normalize_text(item.get("text"))
        for item in _as_list(values)
        if isinstance(item, dict) and _normalize_text(item.get("text"))
    ]


def _nested_example_keys(payload: dict[str, Any]) -> list[str]:
    return [
        value
        for sense in _as_list(payload.get("senses"))
        if isinstance(sense, dict)
        for value in _example_keys(sense.get("examples"))
    ]


def _example_keys(values: Any) -> list[str]:
    return [
        _normalize_text(item.get("text"))
        for item in _as_list(values)
        if isinstance(item, dict) and _normalize_text(item.get("text"))
    ]


def _nested_related_term_keys(payload: dict[str, Any]) -> list[str]:
    return [
        value
        for sense in _as_list(payload.get("senses"))
        if isinstance(sense, dict)
        for value in _related_term_keys(sense.get("related_terms"))
    ]


def _related_term_keys(values: Any) -> list[str]:
    return [
        "|".join(
            [
                _normalize_text(item.get("term")),
                _normalize_text(item.get("relation")),
            ]
        )
        for item in _as_list(values)
        if isinstance(item, dict) and _normalize_text(item.get("term"))
    ]


def _json_size(value: Any) -> int:
    return len(
        json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    )


def _container_count(value: Any) -> int | None:
    if isinstance(value, (list, dict)):
        return len(value)
    return None


def _as_list(value: Any) -> list[Any]:
    return value if isinstance(value, list) else []


def _normalize_words(words: list[str]) -> list[str]:
    return list(
        dict.fromkeys(
            normalized
            for word in words
            for normalized in [" ".join(str(word or "").strip().split())]
            if normalized
        )
    )


def _normalize_text(value: Any) -> str:
    return " ".join(str(value or "").strip().lower().split())
