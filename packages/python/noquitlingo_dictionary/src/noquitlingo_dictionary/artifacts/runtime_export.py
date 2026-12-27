from __future__ import annotations

import json
import os
import shutil
import sqlite3
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal
from urllib.parse import parse_qs, unquote, urlparse

from noquitlingo_dictionary.artifacts.schema import initialize_artifact_schema
from noquitlingo_dictionary.artifacts.serialization import dump_entry_payload_json
from noquitlingo_dictionary.artifacts.validation import HTML_SEMANTIC_SUPPLEMENT_KEY
from noquitlingo_dictionary.schemas.artifact import DictionaryArtifactManifest
from noquitlingo_dictionary.schemas.entry import ENTRY_SCHEMA_VERSION, DictionaryEntry


RuntimeResourcePolicy = Literal["referenced", "all", "skip"]
RUNTIME_EXPORT_VERSION = "runtime-export.v3"


@dataclass(frozen=True)
class RuntimeArtifactExportResult:
    source_id: str
    output_dir: Path
    db_path: Path
    manifest_path: Path
    entry_count: int
    payload_count: int
    resource_count: int
    referenced_resource_count: int
    source_db_size_bytes: int
    runtime_db_size_bytes: int
    removed_html_rows: int
    stripped_coverage_rows: int
    stripped_supplement_rows: int
    resource_policy: RuntimeResourcePolicy


def export_runtime_artifact(
    *,
    source_dir: str | Path,
    output_root: str | Path,
    resource_policy: RuntimeResourcePolicy = "referenced",
) -> RuntimeArtifactExportResult:
    source_dir = Path(source_dir)
    output_root = Path(output_root)
    if resource_policy not in {"referenced", "all", "skip"}:
        raise ValueError("resource_policy must be one of: referenced, all, skip")

    manifest_path = source_dir / "manifest.json"
    if not manifest_path.exists():
        raise FileNotFoundError(manifest_path)
    manifest_data = json.loads(manifest_path.read_text(encoding="utf-8"))
    if (manifest_data.get("metadata") or {}).get(
        "entry_schema_version"
    ) != ENTRY_SCHEMA_VERSION:
        raise ValueError("unsupported dictionary manifest entry schema")
    manifest = DictionaryArtifactManifest.model_validate(manifest_data)
    source_db_path = source_dir / manifest.artifact_file
    if not source_db_path.exists():
        raise FileNotFoundError(source_db_path)

    output_root.mkdir(parents=True, exist_ok=True)
    output_dir = output_root / manifest.source_id
    staging_dir = Path(
        tempfile.mkdtemp(prefix=f".{manifest.source_id}.runtime.", dir=output_root)
    )
    target_db_path = staging_dir / "dictionary.db"

    source_conn = sqlite3.connect(f"file:{source_db_path}?mode=ro", uri=True)
    target_conn = sqlite3.connect(target_db_path)
    referenced_resources: set[str] = set()
    available_resource_paths = (
        set()
        if resource_policy == "skip"
        else {str(row[0]) for row in source_conn.execute("SELECT path FROM resources")}
    )
    payload_count = 0
    stripped_supplement_rows = 0
    copied_resource_count = 0
    try:
        initialize_artifact_schema(target_conn)
        target_conn.execute("PRAGMA journal_mode = DELETE")
        target_conn.execute("PRAGMA synchronous = OFF")
        _copy_rows(
            source_conn,
            target_conn,
            table="entries",
            columns=(
                "id",
                "word",
                "word_lower",
                "entry_key",
                "redirect_to",
                "source_record_hash",
                "source_ref",
            ),
        )
        _copy_rows(
            source_conn,
            target_conn,
            table="lookup_keys",
            columns=("key", "key_lower", "entry_id", "relation"),
        )

        for row in source_conn.execute(
            """
            SELECT entry_id, payload_json, schema_version, compiler_version,
                   source_record_hash, created_at
            FROM materialized_entries
            ORDER BY entry_id
            """
        ):
            (
                entry_id,
                payload_json,
                schema_version,
                compiler_version,
                source_record_hash,
                created_at,
            ) = row
            if schema_version != ENTRY_SCHEMA_VERSION:
                raise ValueError(
                    f"unsupported dictionary entry schema: {schema_version}"
                )
            payload_data = _decode_payload_json(payload_json)
            if _strip_audit_metadata(payload_data):
                stripped_supplement_rows += 1
            _rewrite_resource_api_urls(payload_data, manifest.source_id)
            prune_missing_resource_references(
                payload_data,
                available_resource_paths=available_resource_paths,
            )
            entry = DictionaryEntry.model_validate(payload_data)
            payload = dump_entry_payload_json(entry)
            if resource_policy == "referenced":
                referenced_resources.update(_entry_resource_paths(payload_data))
            target_conn.execute(
                """
                INSERT INTO materialized_entries
                (entry_id, payload_json, payload_size_bytes, schema_version,
                 compiler_version, source_record_hash, coverage_json, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    entry_id,
                    payload,
                    len(payload),
                    schema_version,
                    compiler_version,
                    source_record_hash,
                    None,
                    created_at,
                ),
            )
            payload_count += 1
            if payload_count % 1000 == 0:
                target_conn.commit()

        if resource_policy == "all":
            copied_resource_count = _copy_all_resources(source_conn, target_conn)
        elif resource_policy == "referenced":
            copied_resource_count = _copy_referenced_resources(
                source_conn,
                target_conn,
                referenced_resources,
            )

        target_conn.commit()
        runtime_manifest = _runtime_manifest(
            manifest,
            resource_policy=resource_policy,
            copied_resource_count=copied_resource_count,
            referenced_resource_count=len(referenced_resources),
        )
        runtime_manifest_path = staging_dir / "manifest.json"
        runtime_manifest_path.write_text(
            runtime_manifest.model_dump_json(indent=2),
            encoding="utf-8",
        )
        for name in ("LICENSE.md", "NOTICE.md"):
            original_notice = source_dir / name
            if original_notice.is_file():
                shutil.copy2(original_notice, staging_dir / name)
    except Exception:
        source_conn.close()
        target_conn.close()
        shutil.rmtree(staging_dir, ignore_errors=True)
        raise
    finally:
        source_conn.close()
        target_conn.close()

    _publish(staging_dir, output_dir)
    removed_html_rows = _table_count(source_db_path, "materialized_html_entries")
    stripped_coverage_rows = _table_count(source_db_path, "materialized_entries")
    return RuntimeArtifactExportResult(
        source_id=manifest.source_id,
        output_dir=output_dir,
        db_path=output_dir / "dictionary.db",
        manifest_path=output_dir / "manifest.json",
        entry_count=_table_count(output_dir / "dictionary.db", "entries"),
        payload_count=payload_count,
        resource_count=copied_resource_count,
        referenced_resource_count=len(referenced_resources),
        source_db_size_bytes=source_db_path.stat().st_size,
        runtime_db_size_bytes=(output_dir / "dictionary.db").stat().st_size,
        removed_html_rows=removed_html_rows,
        stripped_coverage_rows=stripped_coverage_rows,
        stripped_supplement_rows=stripped_supplement_rows,
        resource_policy=resource_policy,
    )


def _copy_rows(
    source_conn: sqlite3.Connection,
    target_conn: sqlite3.Connection,
    *,
    table: str,
    columns: tuple[str, ...],
) -> None:
    column_sql = ", ".join(columns)
    placeholders = ", ".join("?" for _ in columns)
    insert_sql = f"INSERT INTO {table} ({column_sql}) VALUES ({placeholders})"
    for row in source_conn.execute(f"SELECT {column_sql} FROM {table}"):
        target_conn.execute(insert_sql, tuple(row))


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


def _strip_audit_metadata(payload_data: dict[str, Any]) -> bool:
    metadata = payload_data.get("metadata")
    if not isinstance(metadata, dict):
        return False
    removed = metadata.pop(HTML_SEMANTIC_SUPPLEMENT_KEY, None) is not None
    if not metadata:
        payload_data.pop("metadata", None)
    return removed


def _external_resource_url(value: Any) -> bool:
    if not isinstance(value, str):
        return False
    parsed = urlparse(value.strip())
    return bool(
        parsed.netloc
        and parsed.scheme in {"", "http", "https"}
        and _resource_path_from_url(value) is None
    )


def _entry_resource_paths(payload_data: dict[str, Any]) -> set[str]:
    paths: set[str] = set()

    def visit(value):
        if isinstance(value, dict):
            for key, item in value.items():
                if key == "metadata":
                    continue
                path = None
                if isinstance(item, str):
                    if key == "original_path" and not _external_resource_url(
                        value.get("api_url")
                    ):
                        path = _resource_path_from_value(item)
                    elif key in {"api_url", "href"}:
                        path = _resource_path_from_url(item)
                if path:
                    paths.add(path)
                visit(item)
        elif isinstance(value, list):
            for item in value:
                visit(item)

    visit(payload_data)
    return paths


def prune_missing_resource_references(
    payload_data: dict[str, Any],
    *,
    available_resource_paths: set[str],
) -> set[str]:
    """Remove local resource references that the exported artifact cannot serve."""
    removed_paths: set[str] = set()
    pruned = _prune_resource_value(
        payload_data,
        available_resource_paths=available_resource_paths,
        removed_paths=removed_paths,
    )
    if not isinstance(pruned, dict):
        raise ValueError("dictionary entry payload must remain an object")
    payload_data.clear()
    payload_data.update(pruned)
    return removed_paths


def _prune_resource_value(
    value: Any,
    *,
    available_resource_paths: set[str],
    removed_paths: set[str],
) -> Any:
    if isinstance(value, list):
        return [
            pruned
            for item in value
            for pruned in [
                _prune_resource_value(
                    item,
                    available_resource_paths=available_resource_paths,
                    removed_paths=removed_paths,
                )
            ]
            if pruned not in (None, [], {})
        ]
    if not isinstance(value, dict):
        return value

    pruned: dict[str, Any] = {}
    missing_direct_reference = False
    for key, item in value.items():
        if key == "metadata":
            pruned[key] = item
            continue
        resource_path = None
        if isinstance(item, str):
            if key == "original_path" and not _external_resource_url(
                value.get("api_url")
            ):
                resource_path = _resource_path_from_value(item)
            elif key in {"api_url", "href"}:
                resource_path = _resource_path_from_url(item)
        if resource_path and resource_path not in available_resource_paths:
            removed_paths.add(resource_path)
            missing_direct_reference = True
            continue

        child = _prune_resource_value(
            item,
            available_resource_paths=available_resource_paths,
            removed_paths=removed_paths,
        )
        if child not in (None, [], {}):
            pruned[key] = child

    if missing_direct_reference and ("api_url" in value or "original_path" in value):
        has_remaining_location = any(
            key in pruned for key in ("api_url", "original_path")
        )
        if not has_remaining_location:
            return None
    if missing_direct_reference and value.get("type") == "resource":
        if not any(key in pruned for key in ("href", "api_url", "original_path")):
            return None
    return pruned


def _rewrite_resource_api_urls(value: Any, source_id: str) -> None:
    if isinstance(value, dict):
        api_url = value.get("api_url")
        if isinstance(api_url, str):
            resource_path = _resource_path_from_url(api_url)
            if resource_path:
                value["api_url"] = _source_asset_api_url(source_id, resource_path)
        for key, item in value.items():
            if key != "metadata":
                _rewrite_resource_api_urls(item, source_id)
        return
    if isinstance(value, list):
        for item in value:
            _rewrite_resource_api_urls(item, source_id)


def _source_asset_api_url(source_id: str, resource_path: str) -> str:
    return f"/api/dictionary/sources/{source_id}/assets/{resource_path}"


def _walk_json(value: Any) -> list[tuple[str, Any]]:
    items: list[tuple[str, Any]] = []
    if isinstance(value, dict):
        for key, item in value.items():
            if key == "metadata":
                continue
            items.append((str(key), item))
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
    if parsed.scheme == "sound":
        return _resource_path_from_value(f"{parsed.netloc}{parsed.path}")
    return None


def _resource_path_from_value(value: str) -> str | None:
    text = unquote(str(value or "")).strip().replace("\\", "/")
    if text.startswith("sound://"):
        parsed = urlparse(text)
        text = f"{parsed.netloc}{parsed.path}"
    if not text or text.startswith(("#", "data:", "http://", "https://")):
        return None
    parsed = urlparse(text)
    if parsed.scheme and parsed.scheme != "file":
        return None
    path = (
        f"{parsed.netloc}{parsed.path}"
        if parsed.scheme == "file"
        else parsed.path
        if parsed.scheme
        else text
    )
    path = path.split("?", 1)[0].split("#", 1)[0].lstrip("/")
    parts = [part for part in path.split("/") if part]
    if not parts or any(part in {".", ".."} for part in parts):
        return None
    if parts[0].endswith(":"):
        return None
    return "/".join(parts)


def _copy_all_resources(
    source_conn: sqlite3.Connection,
    target_conn: sqlite3.Connection,
) -> int:
    count = 0
    for row in source_conn.execute(
        "SELECT path, media_type, content, content_hash FROM resources ORDER BY path"
    ):
        _insert_resource(target_conn, row)
        count += 1
        if count % 1000 == 0:
            target_conn.commit()
    return count


def _copy_referenced_resources(
    source_conn: sqlite3.Connection,
    target_conn: sqlite3.Connection,
    paths: set[str],
) -> int:
    count = 0
    for path in sorted(paths):
        row = source_conn.execute(
            """
            SELECT path, media_type, content, content_hash
            FROM resources
            WHERE path = ?
            LIMIT 1
            """,
            (path,),
        ).fetchone()
        if row is None:
            continue
        _insert_resource(target_conn, row)
        count += 1
    return count


def _insert_resource(target_conn: sqlite3.Connection, row: sqlite3.Row | tuple) -> None:
    target_conn.execute(
        """
        INSERT OR REPLACE INTO resources
        (path, media_type, content, content_hash)
        VALUES (?, ?, ?, ?)
        """,
        tuple(row),
    )


def _runtime_manifest(
    manifest: DictionaryArtifactManifest,
    *,
    resource_policy: RuntimeResourcePolicy,
    copied_resource_count: int,
    referenced_resource_count: int,
) -> DictionaryArtifactManifest:
    metadata = dict(manifest.metadata)
    metadata.update(
        {
            "runtime_profile": "lean",
            "runtime_source_format": manifest.format,
            "html_retained": False,
            "coverage_retained": False,
            "semantic_supplement": False,
            "runtime_export_version": RUNTIME_EXPORT_VERSION,
            "resource_policy": resource_policy,
            "resource_count": copied_resource_count,
            "referenced_resource_count": referenced_resource_count,
        }
    )
    capabilities = [item for item in manifest.capabilities if item != "html"]
    if "entry" not in capabilities:
        capabilities.insert(0, "entry")
    if copied_resource_count > 0 and "assets" not in capabilities:
        capabilities.append("assets")
    return manifest.model_copy(
        update={
            "artifact_file": "dictionary.db",
            "capabilities": capabilities,
            "metadata": metadata,
        },
        deep=True,
    )


def _table_count(db_path: Path, table: str) -> int:
    with sqlite3.connect(db_path) as conn:
        return int(conn.execute(f"SELECT count(*) FROM {table}").fetchone()[0])


def _publish(staging_dir: Path, output_dir: Path) -> None:
    backup_dir = output_dir.with_name(f".{output_dir.name}.old")
    if backup_dir.exists():
        shutil.rmtree(backup_dir)
    if output_dir.exists():
        os.replace(output_dir, backup_dir)
    os.replace(staging_dir, output_dir)
    if backup_dir.exists():
        shutil.rmtree(backup_dir)
