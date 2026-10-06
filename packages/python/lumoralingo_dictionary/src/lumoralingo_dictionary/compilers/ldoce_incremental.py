from __future__ import annotations

import hashlib
import json
import mimetypes
import os
import re
import shutil
import sqlite3
import tempfile
from concurrent.futures import ProcessPoolExecutor
from contextlib import closing
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from time import perf_counter
from typing import Callable, Iterable

from lumoralingo_dictionary.adapters.legacy_schema import ldoce_word_to_entry
from lumoralingo_dictionary.artifacts.runtime_export import (
    RUNTIME_EXPORT_VERSION,
    _entry_resource_paths,
    _rewrite_resource_api_urls,
    prune_missing_resource_references,
)
from lumoralingo_dictionary.artifacts.serialization import dump_entry_payload_json
from lumoralingo_dictionary.compilers.legacy_sqlite import (
    _decode_legacy_definition,
    _decode_key,
    _entry_with_html_assets_and_links,
    _fallback_entry,
    _file_fingerprint,
    _legacy_sqlite_record_hash,
    _normalize_word,
    _structured_lookup_keys,
)
from lumoralingo_dictionary.parsers.ldoce import (
    LDOCE_RUNTIME_PARSER_VERSION,
    LDOCEParser,
)
from lumoralingo_dictionary.schemas.artifact import DictionaryArtifactManifest
from lumoralingo_dictionary.schemas.entry import DictionaryEntry


INCREMENTAL_REBUILD_SCHEMA_VERSION = "ldoce-runtime-incremental.v1"

_SOURCE_REF_ROWID_RE = re.compile(r"^legacy-sqlite:(\d+):")
_WORKER_SOURCE_CONN: sqlite3.Connection | None = None
_WORKER_BASE_CONN: sqlite3.Connection | None = None
_WORKER_PARSER: LDOCEParser | None = None
_WORKER_SOURCE_ID = ""
_WORKER_SOURCE_RESOURCE_PATHS: set[str] | None = None


@dataclass(frozen=True)
class DeployableArtifactFile:
    path: str
    size_bytes: int
    sha256: str


@dataclass(frozen=True)
class LDOCEIncrementalRebuildResult:
    source_id: str
    output_root: Path
    output_dir: Path
    db_path: Path
    manifest_path: Path
    registry_path: Path
    scanned_entry_count: int
    changed_entry_count: int
    unchanged_entry_count: int
    redirect_count: int
    resource_count: int
    referenced_resource_count: int
    source_sha256: str
    base_artifact_sha256: str
    changed_payload_sha256: str
    generated_at: str
    build_revision: str
    workers: int
    elapsed_seconds: float
    deployable_files: tuple[DeployableArtifactFile, ...]

    def to_report(self) -> dict[str, object]:
        return {
            "source_id": self.source_id,
            "output_root": str(self.output_root),
            "output_dir": str(self.output_dir),
            "db_path": str(self.db_path),
            "manifest_path": str(self.manifest_path),
            "registry_path": str(self.registry_path),
            "parser_version": LDOCE_RUNTIME_PARSER_VERSION,
            "scanned_entry_count": self.scanned_entry_count,
            "changed_entry_count": self.changed_entry_count,
            "unchanged_entry_count": self.unchanged_entry_count,
            "redirect_count": self.redirect_count,
            "resource_count": self.resource_count,
            "referenced_resource_count": self.referenced_resource_count,
            "source_sha256": self.source_sha256,
            "base_artifact_sha256": self.base_artifact_sha256,
            "changed_payload_sha256": self.changed_payload_sha256,
            "generated_at": self.generated_at,
            "build_revision": self.build_revision,
            "workers": self.workers,
            "elapsed_seconds": self.elapsed_seconds,
            "deployable_files": [asdict(item) for item in self.deployable_files],
            "total_deployable_size_bytes": sum(
                item.size_bytes for item in self.deployable_files
            ),
        }


@dataclass(frozen=True)
class _WorkerResult:
    entry_id: int
    word: str
    changed: bool
    payload: bytes | None
    source_record_hash: str
    lookup_keys: tuple[tuple[str, str, str], ...]


@dataclass(frozen=True)
class _SourceAttestation:
    redirect_count: int
    runtime_resource_count: int
    source_resource_count: int


ProgressCallback = Callable[[int, int, int, float], None]


def rebuild_ldoce_runtime_artifact(
    *,
    source_db_path: str | Path,
    base_artifact_dir: str | Path,
    output_root: str | Path,
    workers: int | None = None,
    build_revision: str | None = None,
    allow_source_timestamp_drift: bool = False,
    progress_every: int | None = None,
    progress_callback: ProgressCallback | None = None,
) -> LDOCEIncrementalRebuildResult:
    source_db_path = Path(source_db_path).resolve()
    base_artifact_dir = Path(base_artifact_dir).resolve()
    output_root = Path(output_root).resolve()
    base_db_path = base_artifact_dir / "dictionary.db"
    base_manifest_path = base_artifact_dir / "manifest.json"
    started_at = perf_counter()

    if not source_db_path.is_file():
        raise FileNotFoundError(source_db_path)
    if not base_db_path.is_file():
        raise FileNotFoundError(base_db_path)
    if not base_manifest_path.is_file():
        raise FileNotFoundError(base_manifest_path)
    if (
        output_root == base_artifact_dir
        or base_artifact_dir in output_root.parents
        or output_root in base_artifact_dir.parents
    ):
        raise ValueError(
            "output_root must be separate from the base artifact directory"
        )

    manifest = DictionaryArtifactManifest.model_validate_json(
        base_manifest_path.read_text(encoding="utf-8")
    )
    if output_root.exists():
        if not output_root.is_dir():
            raise ValueError("output_root must be a directory")
        unexpected = {
            path.name
            for path in output_root.iterdir()
            if path.name not in {manifest.source_id, "registry.json"}
        }
        if unexpected:
            names = ", ".join(sorted(unexpected))
            raise ValueError(
                f"output_root contains unrelated files or sources: {names}"
            )
    source_fingerprint_changed = _validate_base_artifact(
        manifest=manifest,
        source_db_path=source_db_path,
        base_db_path=base_db_path,
        allow_source_timestamp_drift=allow_source_timestamp_drift,
    )
    source_attestation = (
        _attest_unchanged_source_components(
            source_db_path=source_db_path,
            base_db_path=base_db_path,
        )
        if source_fingerprint_changed
        else None
    )

    worker_count = max(1, int(workers or min(6, max(1, (os.cpu_count() or 2) - 1))))
    generated_at = datetime.now(timezone.utc).isoformat()
    revision = build_revision or compute_ldoce_build_revision()
    source_file_state = _file_state(source_db_path)
    base_file_state = _file_state(base_db_path)
    source_sha256 = _sha256_file(source_db_path)
    base_artifact_sha256 = _sha256_file(base_db_path)

    output_root.parent.mkdir(parents=True, exist_ok=True)
    work_dir = Path(
        tempfile.mkdtemp(prefix=f".{output_root.name}.work.", dir=output_root.parent)
    )
    staged_root = work_dir
    staged_source_dir = staged_root / manifest.source_id
    staged_db_path = staged_source_dir / "dictionary.db"
    patch_db_path = work_dir / "patches.db"

    try:
        entry_ids, redirect_count = _load_entry_ids(base_db_path)
        changed_count, changed_payload_sha256 = _build_patch_database(
            source_db_path=source_db_path,
            base_db_path=base_db_path,
            source_id=manifest.source_id,
            entry_ids=entry_ids,
            patch_db_path=patch_db_path,
            workers=worker_count,
            progress_every=progress_every,
            progress_callback=progress_callback,
            started_at=started_at,
        )

        staged_source_dir.mkdir(parents=True)
        shutil.copy2(base_db_path, staged_db_path)
        _apply_patches(
            target_db_path=staged_db_path,
            patch_db_path=patch_db_path,
            compiler_version=manifest.compiler_version or "legacy-sqlite-structured.v1",
            generated_at=generated_at,
        )
        resource_count, referenced_resource_count = _reconcile_runtime_resources(
            target_db_path=staged_db_path,
            source_db_path=source_db_path,
        )
        if _file_state(source_db_path) != source_file_state:
            raise ValueError("source database changed during incremental rebuild")
        if _file_state(base_db_path) != base_file_state:
            raise ValueError("base artifact changed during incremental rebuild")

        output_manifest = _build_output_manifest(
            manifest=manifest,
            source_sha256=source_sha256,
            base_artifact_sha256=base_artifact_sha256,
            changed_payload_sha256=changed_payload_sha256,
            scanned_entry_count=len(entry_ids),
            changed_entry_count=changed_count,
            resource_count=resource_count,
            referenced_resource_count=referenced_resource_count,
            build_revision=revision,
            generated_at=generated_at,
            source_db_path=source_db_path,
            source_attestation=source_attestation,
        )
        staged_manifest_path = staged_source_dir / "manifest.json"
        staged_manifest_path.write_text(
            output_manifest.model_dump_json(indent=2), encoding="utf-8"
        )
        staged_registry_path = staged_root / "registry.json"
        staged_registry_path.write_text(
            json.dumps(
                {
                    "sources": [
                        {
                            "source_id": manifest.source_id,
                            "manifest_path": f"{manifest.source_id}/manifest.json",
                        }
                    ]
                },
                indent=2,
            ),
            encoding="utf-8",
        )
        patch_db_path.unlink()
        _publish_directory(staged_root, output_root)
    except Exception:
        shutil.rmtree(work_dir, ignore_errors=True)
        raise
    finally:
        if work_dir.exists():
            shutil.rmtree(work_dir, ignore_errors=True)

    output_dir = output_root / manifest.source_id
    db_path = output_dir / "dictionary.db"
    manifest_path = output_dir / "manifest.json"
    registry_path = output_root / "registry.json"
    deployable_files = tuple(
        _deployable_file(path, output_root)
        for path in (db_path, manifest_path, registry_path)
    )
    return LDOCEIncrementalRebuildResult(
        source_id=manifest.source_id,
        output_root=output_root,
        output_dir=output_dir,
        db_path=db_path,
        manifest_path=manifest_path,
        registry_path=registry_path,
        scanned_entry_count=len(entry_ids),
        changed_entry_count=changed_count,
        unchanged_entry_count=len(entry_ids) - changed_count,
        redirect_count=redirect_count,
        resource_count=resource_count,
        referenced_resource_count=referenced_resource_count,
        source_sha256=source_sha256,
        base_artifact_sha256=base_artifact_sha256,
        changed_payload_sha256=changed_payload_sha256,
        generated_at=generated_at,
        build_revision=revision,
        workers=worker_count,
        elapsed_seconds=perf_counter() - started_at,
        deployable_files=deployable_files,
    )


def compute_ldoce_build_revision() -> str:
    package_root = Path(__file__).resolve().parents[1]
    paths = [
        Path(__file__),
        package_root / "parsers" / "ldoce.py",
        package_root / "adapters" / "legacy_schema.py",
        package_root / "artifacts" / "runtime_export.py",
        package_root / "compilers" / "legacy_sqlite.py",
    ]
    hasher = hashlib.sha256()
    for path in sorted((item.resolve() for item in paths), key=str):
        hasher.update(path.name.encode("utf-8"))
        hasher.update(b"\0")
        hasher.update(path.read_bytes())
        hasher.update(b"\0")
    return f"code-sha256:{hasher.hexdigest()}"


def _validate_base_artifact(
    *,
    manifest: DictionaryArtifactManifest,
    source_db_path: Path,
    base_db_path: Path,
    allow_source_timestamp_drift: bool,
) -> bool:
    if manifest.source_id != "local_ldoce":
        raise ValueError("incremental LDOCE rebuild requires source_id=local_ldoce")
    if manifest.format != "legacy-sqlite-structured":
        raise ValueError("base artifact must use legacy-sqlite-structured format")
    if manifest.metadata.get("source_parser") != "ldoce":
        raise ValueError("base artifact was not generated by the LDOCE parser")
    if manifest.metadata.get("runtime_profile") != "lean":
        raise ValueError("base artifact must be a lean runtime artifact")
    if manifest.metadata.get("resource_policy") != "referenced":
        raise ValueError("base artifact must use the referenced resource policy")
    if "html" in manifest.capabilities:
        raise ValueError("base runtime artifact must not retain HTML capability")
    expected_source_hash = _file_fingerprint(source_db_path)
    if manifest.source_hash != expected_source_hash:
        if not allow_source_timestamp_drift:
            raise ValueError(
                "source database fingerprint differs from the base artifact; "
                "run a full rebuild or explicitly attest timestamp drift"
            )
        recorded_size = _source_fingerprint_size(manifest.source_hash)
        if recorded_size != source_db_path.stat().st_size:
            raise ValueError(
                "source database size differs from the base artifact; run a full rebuild"
            )

    with closing(sqlite3.connect(base_db_path)) as conn:
        html_count = int(
            conn.execute("SELECT COUNT(*) FROM materialized_html_entries").fetchone()[0]
        )
        coverage_count = int(
            conn.execute(
                "SELECT COUNT(*) FROM materialized_entries WHERE coverage_json IS NOT NULL"
            ).fetchone()[0]
        )
    if html_count or coverage_count:
        raise ValueError("base artifact must not retain HTML or coverage rows")
    return manifest.source_hash != expected_source_hash


def _attest_unchanged_source_components(
    *,
    source_db_path: Path,
    base_db_path: Path,
) -> _SourceAttestation:
    with closing(sqlite3.connect(source_db_path)) as source_conn:
        source_conn.row_factory = sqlite3.Row
        source_entry_count = int(
            source_conn.execute("SELECT COUNT(*) FROM entries").fetchone()[0]
        )
        source_resource_index = _load_source_resource_index(source_conn)
        with closing(sqlite3.connect(base_db_path)) as base_conn:
            base_conn.row_factory = sqlite3.Row
            base_entry_count = int(
                base_conn.execute("SELECT COUNT(*) FROM entries").fetchone()[0]
            )
            if source_entry_count != base_entry_count:
                raise ValueError(
                    "source entry count differs from the base artifact; run a full rebuild"
                )

            redirect_count = 0
            for row in base_conn.execute(
                """
                SELECT word, source_record_hash, source_ref
                FROM entries
                WHERE redirect_to IS NOT NULL
                ORDER BY id
                """
            ):
                source_row = _load_source_row(
                    source_conn,
                    source_ref=row["source_ref"],
                    word=str(row["word"]),
                )
                html = _decode_legacy_definition(source_row["definition"])
                if not html:
                    raise ValueError(f"source redirect is empty for {row['word']!r}")
                source_record_hash = _legacy_sqlite_record_hash(
                    str(row["word"]),
                    html.encode("utf-8"),
                )
                if source_record_hash != row["source_record_hash"]:
                    raise ValueError(
                        f"source redirect differs for {row['word']!r}; run a full rebuild"
                    )
                redirect_count += 1

            runtime_resource_count = 0
            for row in base_conn.execute(
                "SELECT path, content_hash FROM resources ORDER BY path"
            ):
                path = str(row["path"])
                source_path = source_resource_index.get(path)
                if source_path is None:
                    raise ValueError(
                        f"base runtime resource is absent from the source: {path}"
                    )
                source_content = source_conn.execute(
                    "SELECT content FROM resources WHERE path = ?",
                    (source_path,),
                ).fetchone()
                if source_content is None:
                    raise ValueError(
                        f"source resource disappeared during attestation: {path}"
                    )
                if (
                    hashlib.sha256(bytes(source_content[0])).hexdigest()
                    != row["content_hash"]
                ):
                    raise ValueError(
                        f"source resource content differs for {path}; run a full rebuild"
                    )
                runtime_resource_count += 1

    return _SourceAttestation(
        redirect_count=redirect_count,
        runtime_resource_count=runtime_resource_count,
        source_resource_count=len(source_resource_index),
    )


def _load_entry_ids(base_db_path: Path) -> tuple[list[int], int]:
    with closing(sqlite3.connect(base_db_path)) as conn:
        entry_ids = [
            int(row[0])
            for row in conn.execute(
                """
                SELECT materialized_entries.entry_id
                FROM materialized_entries
                JOIN entries ON entries.id = materialized_entries.entry_id
                WHERE entries.redirect_to IS NULL
                ORDER BY materialized_entries.entry_id
                """
            )
        ]
        non_redirect_count = int(
            conn.execute(
                "SELECT COUNT(*) FROM entries WHERE redirect_to IS NULL"
            ).fetchone()[0]
        )
        redirect_count = int(
            conn.execute(
                "SELECT COUNT(*) FROM entries WHERE redirect_to IS NOT NULL"
            ).fetchone()[0]
        )
    if len(entry_ids) != non_redirect_count:
        raise ValueError("base artifact has non-redirect entries without payloads")
    return entry_ids, redirect_count


def _build_patch_database(
    *,
    source_db_path: Path,
    base_db_path: Path,
    source_id: str,
    entry_ids: list[int],
    patch_db_path: Path,
    workers: int,
    progress_every: int | None,
    progress_callback: ProgressCallback | None,
    started_at: float,
) -> tuple[int, str]:
    changed_count = 0
    changed_hasher = hashlib.sha256()
    with closing(sqlite3.connect(patch_db_path)) as patch_conn:
        patch_conn.executescript(
            """
            CREATE TABLE patches (
              entry_id INTEGER PRIMARY KEY,
              word TEXT NOT NULL,
              payload_json BLOB NOT NULL,
              source_record_hash TEXT NOT NULL,
              lookup_keys_json TEXT NOT NULL
            );
            """
        )
        for processed, result in enumerate(
            _iter_worker_results(
                source_db_path=source_db_path,
                base_db_path=base_db_path,
                source_id=source_id,
                entry_ids=entry_ids,
                workers=workers,
            ),
            start=1,
        ):
            if result.changed:
                assert result.payload is not None
                changed_count += 1
                changed_hasher.update(result.entry_id.to_bytes(8, "big"))
                changed_hasher.update(result.payload)
                patch_conn.execute(
                    """
                    INSERT INTO patches
                    (entry_id, word, payload_json, source_record_hash, lookup_keys_json)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (
                        result.entry_id,
                        result.word,
                        result.payload,
                        result.source_record_hash,
                        json.dumps(result.lookup_keys, separators=(",", ":")),
                    ),
                )
            if processed % 100 == 0:
                patch_conn.commit()
            if (
                progress_callback is not None
                and progress_every
                and processed % progress_every == 0
            ):
                progress_callback(
                    processed,
                    len(entry_ids),
                    changed_count,
                    perf_counter() - started_at,
                )
        patch_conn.commit()
    return changed_count, changed_hasher.hexdigest()


def _iter_worker_results(
    *,
    source_db_path: Path,
    base_db_path: Path,
    source_id: str,
    entry_ids: Iterable[int],
    workers: int,
) -> Iterable[_WorkerResult]:
    initializer_args = (str(source_db_path), str(base_db_path), source_id)
    if workers == 1:
        _initialize_worker(*initializer_args)
        try:
            for entry_id in entry_ids:
                yield _process_entry(entry_id)
        finally:
            _close_worker_connections()
        return

    with ProcessPoolExecutor(
        max_workers=workers,
        initializer=_initialize_worker,
        initargs=initializer_args,
    ) as executor:
        yield from executor.map(_process_entry, entry_ids, chunksize=8)


def _initialize_worker(
    source_db_path: str,
    base_db_path: str,
    source_id: str,
) -> None:
    global _WORKER_SOURCE_CONN
    global _WORKER_BASE_CONN
    global _WORKER_PARSER
    global _WORKER_SOURCE_ID
    global _WORKER_SOURCE_RESOURCE_PATHS

    _WORKER_SOURCE_CONN = sqlite3.connect(f"file:{source_db_path}?mode=ro", uri=True)
    _WORKER_SOURCE_CONN.row_factory = sqlite3.Row
    _WORKER_BASE_CONN = sqlite3.connect(f"file:{base_db_path}?mode=ro", uri=True)
    _WORKER_BASE_CONN.row_factory = sqlite3.Row
    _WORKER_PARSER = LDOCEParser(
        max_senses_per_entry=None,
        max_examples_per_sense=None,
        max_collocations_per_entry=None,
        max_phrasal_verbs=None,
        max_thesaurus_entries=None,
        max_thesaurus_word_sets=None,
        max_thesaurus_examples=None,
    )
    _WORKER_SOURCE_ID = source_id
    _WORKER_SOURCE_RESOURCE_PATHS = _load_source_resource_paths(_WORKER_SOURCE_CONN)


def _close_worker_connections() -> None:
    global _WORKER_SOURCE_CONN
    global _WORKER_BASE_CONN
    global _WORKER_PARSER
    global _WORKER_SOURCE_RESOURCE_PATHS

    if _WORKER_SOURCE_CONN is not None:
        _WORKER_SOURCE_CONN.close()
    if _WORKER_BASE_CONN is not None:
        _WORKER_BASE_CONN.close()
    _WORKER_SOURCE_CONN = None
    _WORKER_BASE_CONN = None
    _WORKER_PARSER = None
    _WORKER_SOURCE_RESOURCE_PATHS = None


def _process_entry(entry_id: int) -> _WorkerResult:
    if (
        _WORKER_SOURCE_CONN is None
        or _WORKER_BASE_CONN is None
        or _WORKER_PARSER is None
        or _WORKER_SOURCE_RESOURCE_PATHS is None
    ):
        raise RuntimeError("incremental rebuild worker is not initialized")

    base_row = _WORKER_BASE_CONN.execute(
        """
        SELECT entries.word, entries.source_record_hash AS entry_source_record_hash,
               entries.source_ref, materialized_entries.payload_json,
               materialized_entries.source_record_hash AS payload_source_record_hash
        FROM entries
        JOIN materialized_entries ON materialized_entries.entry_id = entries.id
        WHERE entries.id = ?
        """,
        (entry_id,),
    ).fetchone()
    if base_row is None:
        raise ValueError(f"base artifact entry {entry_id} is missing")

    word = str(base_row["word"])
    source_row = _load_source_row(
        _WORKER_SOURCE_CONN,
        source_ref=base_row["source_ref"],
        word=word,
    )
    source_word = _normalize_word(source_row["word"])
    if source_word != word:
        raise ValueError(
            f"source word mismatch for entry {entry_id}: {source_word!r} != {word!r}"
        )
    html = _decode_legacy_definition(source_row["definition"])
    if not html:
        raise ValueError(f"source HTML is empty for {word!r}")
    source_record_hash = _legacy_sqlite_record_hash(word, html.encode("utf-8"))
    if (
        source_record_hash
        not in {
            base_row["entry_source_record_hash"],
            base_row["payload_source_record_hash"],
        }
        or base_row["entry_source_record_hash"]
        != base_row["payload_source_record_hash"]
    ):
        raise ValueError(f"source record hash differs for {word!r}; run a full rebuild")

    parsed = _WORKER_PARSER.parse(html, word)
    entry = ldoce_word_to_entry(parsed, source_id=_WORKER_SOURCE_ID)
    if entry is None:
        entry = _fallback_entry(
            source_id=_WORKER_SOURCE_ID,
            word=word,
            parser_name="ldoce",
        )
    entry = _entry_with_html_assets_and_links(
        entry,
        html=html,
        source_id=_WORKER_SOURCE_ID,
    )
    payload_data = entry.model_dump(mode="json", exclude_none=True)
    _rewrite_resource_api_urls(payload_data, _WORKER_SOURCE_ID)
    prune_missing_resource_references(
        payload_data,
        available_resource_paths=_WORKER_SOURCE_RESOURCE_PATHS,
    )
    runtime_entry = DictionaryEntry.model_validate(payload_data)
    payload = dump_entry_payload_json(runtime_entry)
    old_payload = base_row["payload_json"]
    old_payload_bytes = (
        bytes(old_payload)
        if isinstance(old_payload, bytes)
        else str(old_payload).encode("utf-8")
    )

    desired_lookup_keys = (
        (word, word.lower(), "exact"),
        *tuple(
            (key, key.lower(), relation)
            for key, relation in _structured_lookup_keys(word, runtime_entry)
        ),
    )
    existing_lookup_keys = tuple(
        (str(row[0]), str(row[1]), str(row[2]))
        for row in _WORKER_BASE_CONN.execute(
            """
            SELECT key, key_lower, relation
            FROM lookup_keys
            WHERE entry_id = ?
            ORDER BY relation, key_lower, key
            """,
            (entry_id,),
        )
    )
    lookup_changed = sorted(existing_lookup_keys) != sorted(desired_lookup_keys)
    changed = old_payload_bytes != payload or lookup_changed
    LDOCEParser._parse_cache.clear()
    return _WorkerResult(
        entry_id=entry_id,
        word=word,
        changed=changed,
        payload=payload if changed else None,
        source_record_hash=source_record_hash,
        lookup_keys=desired_lookup_keys if changed else (),
    )


def _load_source_row(
    conn: sqlite3.Connection,
    *,
    source_ref: object,
    word: str,
) -> sqlite3.Row:
    match = _SOURCE_REF_ROWID_RE.match(str(source_ref or ""))
    row = None
    if match:
        row = conn.execute(
            "SELECT rowid AS source_rowid, word, definition FROM entries WHERE rowid = ?",
            (int(match.group(1)),),
        ).fetchone()
    if row is None:
        row = conn.execute(
            """
            SELECT rowid AS source_rowid, word, definition
            FROM entries
            WHERE word = ? OR word_lower = ?
            ORDER BY rowid
            LIMIT 1
            """,
            (word, word.lower()),
        ).fetchone()
    if row is None:
        raise ValueError(f"source row is missing for {word!r}")
    return row


def _apply_patches(
    *,
    target_db_path: Path,
    patch_db_path: Path,
    compiler_version: str,
    generated_at: str,
) -> None:
    with closing(sqlite3.connect(target_db_path)) as conn:
        conn.execute("ATTACH DATABASE ? AS patch_db", (str(patch_db_path),))
        patches = conn.execute(
            """
            SELECT entry_id, payload_json, source_record_hash, lookup_keys_json
            FROM patch_db.patches
            ORDER BY entry_id
            """
        )
        conn.execute("BEGIN IMMEDIATE")
        try:
            for entry_id, payload, source_record_hash, lookup_keys_json in patches:
                cursor = conn.execute(
                    """
                    UPDATE materialized_entries
                    SET payload_json = ?, payload_size_bytes = ?,
                        compiler_version = ?, source_record_hash = ?,
                        coverage_json = NULL, created_at = ?
                    WHERE entry_id = ?
                    """,
                    (
                        payload,
                        len(payload),
                        compiler_version,
                        source_record_hash,
                        generated_at,
                        entry_id,
                    ),
                )
                if cursor.rowcount != 1:
                    raise ValueError(f"failed to update materialized entry {entry_id}")
                conn.execute("DELETE FROM lookup_keys WHERE entry_id = ?", (entry_id,))
                conn.executemany(
                    """
                    INSERT INTO lookup_keys (key, key_lower, entry_id, relation)
                    VALUES (?, ?, ?, ?)
                    """,
                    [
                        (key, key_lower, entry_id, relation)
                        for key, key_lower, relation in json.loads(lookup_keys_json)
                    ],
                )
            conn.commit()
        except Exception:
            conn.rollback()
            raise


def _reconcile_runtime_resources(
    *,
    target_db_path: Path,
    source_db_path: Path,
) -> tuple[int, int]:
    referenced_paths: set[str] = set()
    with closing(sqlite3.connect(source_db_path)) as source_conn:
        source_resource_index = _load_source_resource_index(source_conn)
        with closing(sqlite3.connect(target_db_path)) as target_conn:
            target_resource_paths = {
                str(row[0]) for row in target_conn.execute("SELECT path FROM resources")
            }
            for (payload_json,) in target_conn.execute(
                "SELECT payload_json FROM materialized_entries ORDER BY entry_id"
            ):
                payload = (
                    payload_json.decode("utf-8")
                    if isinstance(payload_json, bytes)
                    else str(payload_json)
                )
                referenced_paths.update(_entry_resource_paths(json.loads(payload)))

            missing_from_source = sorted(
                referenced_paths - source_resource_index.keys()
            )
            if missing_from_source:
                preview = ", ".join(missing_from_source[:5])
                raise ValueError(
                    f"incremental payloads reference {len(missing_from_source)} "
                    f"resources absent from the source: {preview}"
                )

            target_conn.execute("BEGIN IMMEDIATE")
            try:
                for path in sorted(referenced_paths - target_resource_paths):
                    source_path = source_resource_index[path]
                    source_row = source_conn.execute(
                        "SELECT content FROM resources WHERE path = ?",
                        (source_path,),
                    ).fetchone()
                    if source_row is None:
                        raise ValueError(
                            f"source resource disappeared during build: {path}"
                        )
                    content = bytes(source_row[0])
                    target_conn.execute(
                        """
                        INSERT INTO resources (path, media_type, content, content_hash)
                        VALUES (?, ?, ?, ?)
                        """,
                        (
                            path,
                            mimetypes.guess_type(path)[0] or "application/octet-stream",
                            content,
                            hashlib.sha256(content).hexdigest(),
                        ),
                    )
                target_conn.executemany(
                    "DELETE FROM resources WHERE path = ?",
                    [
                        (path,)
                        for path in sorted(target_resource_paths - referenced_paths)
                    ],
                )
                target_conn.commit()
            except Exception:
                target_conn.rollback()
                raise

            resource_count = int(
                target_conn.execute("SELECT COUNT(*) FROM resources").fetchone()[0]
            )
    if resource_count != len(referenced_paths):
        raise ValueError(
            "referenced runtime artifact resource count does not match its references"
        )
    return resource_count, len(referenced_paths)


def _load_source_resource_paths(conn: sqlite3.Connection) -> set[str]:
    return set(_load_source_resource_index(conn))


def _load_source_resource_index(conn: sqlite3.Connection) -> dict[str, object]:
    index: dict[str, object] = {}
    for (source_path,) in conn.execute("SELECT path FROM resources"):
        normalized = _decode_key(source_path).replace("\\", "/").lstrip("/")
        existing = index.get(normalized)
        if existing is not None and existing != source_path:
            raise ValueError(f"duplicate normalized source resource path: {normalized}")
        index[normalized] = source_path
    return index


def _build_output_manifest(
    *,
    manifest: DictionaryArtifactManifest,
    source_sha256: str,
    base_artifact_sha256: str,
    changed_payload_sha256: str,
    scanned_entry_count: int,
    changed_entry_count: int,
    resource_count: int,
    referenced_resource_count: int,
    build_revision: str,
    generated_at: str,
    source_db_path: Path,
    source_attestation: _SourceAttestation | None,
) -> DictionaryArtifactManifest:
    metadata = dict(manifest.metadata)
    incremental_metadata: dict[str, object] = {
        "schema_version": INCREMENTAL_REBUILD_SCHEMA_VERSION,
        "build_mode": "full-differential-incremental",
        "base_parser_version": manifest.parser_version,
        "build_revision": build_revision,
        "scanned_entry_count": scanned_entry_count,
        "changed_entry_count": changed_entry_count,
        "unchanged_entry_count": scanned_entry_count - changed_entry_count,
        "source_sha256": source_sha256,
        "base_artifact_sha256": base_artifact_sha256,
        "changed_payload_sha256": changed_payload_sha256,
        "generated_at": generated_at,
    }
    if source_attestation is not None:
        incremental_metadata["source_fingerprint_drift"] = {
            "base_source_hash": manifest.source_hash,
            "current_source_hash": _file_fingerprint(source_db_path),
            "attested_redirect_count": source_attestation.redirect_count,
            "attested_runtime_resource_count": (
                source_attestation.runtime_resource_count
            ),
            "source_resource_count": source_attestation.source_resource_count,
        }
    metadata.update(
        {
            "resource_count": resource_count,
            "referenced_resource_count": referenced_resource_count,
            "runtime_export_version": RUNTIME_EXPORT_VERSION,
            "incremental_rebuild": incremental_metadata,
        }
    )
    return manifest.model_copy(
        update={
            "source_hash": _file_fingerprint(source_db_path),
            "parser_version": LDOCE_RUNTIME_PARSER_VERSION,
            "metadata": metadata,
        },
        deep=True,
    )


def _publish_directory(staging_dir: Path, output_dir: Path) -> None:
    backup_dir = output_dir.with_name(f".{output_dir.name}.old")
    if backup_dir.exists():
        shutil.rmtree(backup_dir)
    if output_dir.exists():
        os.replace(output_dir, backup_dir)
    try:
        os.replace(staging_dir, output_dir)
    except Exception:
        if backup_dir.exists() and not output_dir.exists():
            os.replace(backup_dir, output_dir)
        raise
    if backup_dir.exists():
        shutil.rmtree(backup_dir)


def _deployable_file(path: Path, root: Path) -> DeployableArtifactFile:
    return DeployableArtifactFile(
        path=path.relative_to(root).as_posix(),
        size_bytes=path.stat().st_size,
        sha256=_sha256_file(path),
    )


def _sha256_file(path: Path) -> str:
    hasher = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            hasher.update(chunk)
    return hasher.hexdigest()


def _file_state(path: Path) -> tuple[int, int]:
    stat = path.stat()
    return stat.st_size, stat.st_mtime_ns


def _source_fingerprint_size(source_hash: str | None) -> int | None:
    match = re.match(r"^size:(\d+):mtime_ns:\d+$", str(source_hash or ""))
    return int(match.group(1)) if match else None


__all__ = [
    "DeployableArtifactFile",
    "INCREMENTAL_REBUILD_SCHEMA_VERSION",
    "LDOCEIncrementalRebuildResult",
    "LDOCE_RUNTIME_PARSER_VERSION",
    "compute_ldoce_build_revision",
    "rebuild_ldoce_runtime_artifact",
]
