from __future__ import annotations

import hashlib
import json
import mimetypes
import os
import shutil
import sqlite3
import tempfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from time import perf_counter
from typing import Any, Callable, Iterable, Literal
from urllib.parse import parse_qs, unquote, urlparse

from bs4 import BeautifulSoup

from lumoralingo_dictionary.adapters import collins_word_to_entry, ldoce_word_to_entry
from lumoralingo_dictionary.artifacts.schema import initialize_artifact_schema
from lumoralingo_dictionary.artifacts.serialization import dump_entry_payload_json
from lumoralingo_dictionary.artifacts.validation import (
    HTML_SEMANTIC_SUPPLEMENT_KEY,
    build_html_coverage_report,
    build_html_semantic_supplement,
)
from lumoralingo_dictionary.compilers.html_artifact import (
    HTML_ONLY_COVERAGE_EXCLUSIONS,
    HtmlArtifactCompileProgress,
    HtmlArtifactCompileResult,
    HtmlArtifactCompiler,
    HtmlDictionaryRecord,
    HtmlDictionaryResource,
)
from lumoralingo_dictionary.html import decode_dictionary_definition
from lumoralingo_dictionary.parsers.collins import (
    COLLINS_RUNTIME_PARSER_VERSION,
    CollinsParser,
)
from lumoralingo_dictionary.parsers.ldoce import (
    LDOCE_RUNTIME_PARSER_VERSION,
    LDOCEParser,
)
from lumoralingo_dictionary.schemas.artifact import (
    DictionaryArtifactManifest,
    DictionaryLicense,
)
from lumoralingo_dictionary.schemas.entry import ENTRY_SCHEMA_VERSION, DictionaryEntry
from lumoralingo_dictionary.schemas.entry import DictionaryAssetRef, DictionaryLink


LEGACY_SQLITE_HTML_REQUIRED_ENTRY_COLUMNS = {
    "word",
    "word_lower",
    "definition",
}
LEGACY_SQLITE_HTML_REQUIRED_RESOURCE_COLUMNS = {
    "path",
    "content",
}
LegacySQLiteStructuredParser = Literal["collins", "ldoce"]


@dataclass(frozen=True)
class LegacySQLiteStructuredCompileResult:
    source_id: str
    output_dir: Path
    db_path: Path
    manifest_path: Path
    entry_count: int
    structured_entry_count: int
    redirect_count: int
    resource_count: int
    import_error_count: int
    elapsed_seconds: float
    entries_per_second: float


@dataclass(frozen=True)
class LegacySQLiteStructuredCompileProgress:
    source_id: str
    entry_count: int
    structured_entry_count: int
    redirect_count: int
    resource_count: int
    import_error_count: int
    elapsed_seconds: float
    entries_per_second: float


class LegacySQLiteHtmlArtifactCompiler:
    def __init__(
        self,
        *,
        source_db_path: str | Path,
        output_root: str | Path,
        source_id: str,
        display_name: str | None = None,
        compiler_version: str = "legacy-sqlite-html.v1",
        batch_size: int = 1000,
    ):
        self.source_db_path = Path(source_db_path)
        self.output_root = Path(output_root)
        self.source_id = source_id
        self.display_name = display_name or self.source_db_path.stem
        self.compiler_version = compiler_version
        self.batch_size = batch_size

    def compile(
        self,
        *,
        limit: int | None = None,
        words: Iterable[str] | None = None,
        progress_every: int | None = None,
        progress_callback: Callable[[HtmlArtifactCompileProgress], None] | None = None,
        include_resources: bool = True,
    ) -> HtmlArtifactCompileResult:
        if not self.source_db_path.exists():
            raise FileNotFoundError(self.source_db_path)

        self._validate_source_schema()
        compiler = HtmlArtifactCompiler(
            records=self._iter_records(limit=limit, words=words),
            resources=self._iter_resources() if include_resources else None,
            output_root=self.output_root,
            source_id=self.source_id,
            display_name=self.display_name,
            source_format="legacy-sqlite-html",
            kind="local",
            source_hash=_file_fingerprint(self.source_db_path),
            compiler_version=self.compiler_version,
            parser_version="generic-html.v1",
            source_metadata={
                "source_db_path": str(self.source_db_path),
                "source_file_size_bytes": self.source_db_path.stat().st_size,
                "source_entries_table": "entries",
                "source_resources_table": "resources",
            },
            license=DictionaryLicense(
                name="Local user dictionary",
                redistributable=False,
            ),
            batch_size=self.batch_size,
        )
        return compiler.compile(
            progress_every=progress_every,
            progress_callback=progress_callback,
        )

    def _validate_source_schema(self) -> None:
        with sqlite3.connect(str(self.source_db_path)) as conn:
            entry_columns = _table_columns(conn, "entries")
            missing_entry_columns = (
                LEGACY_SQLITE_HTML_REQUIRED_ENTRY_COLUMNS - entry_columns
            )
            if missing_entry_columns:
                missing = ", ".join(sorted(missing_entry_columns))
                raise ValueError(
                    f"legacy sqlite dictionary is missing entries columns: {missing}"
                )

            resource_columns = _table_columns(conn, "resources")
            if resource_columns:
                missing_resource_columns = (
                    LEGACY_SQLITE_HTML_REQUIRED_RESOURCE_COLUMNS - resource_columns
                )
                if missing_resource_columns:
                    missing = ", ".join(sorted(missing_resource_columns))
                    raise ValueError(
                        "legacy sqlite dictionary is missing resources columns: "
                        f"{missing}"
                    )

    def _iter_records(
        self,
        *,
        limit: int | None,
        words: Iterable[str] | None,
    ) -> Iterable[HtmlDictionaryRecord]:
        with sqlite3.connect(str(self.source_db_path)) as conn:
            if words:
                seen: set[str] = set()
                emitted = 0
                for word in words:
                    if limit is not None and emitted >= limit:
                        break
                    normalized = " ".join((word or "").strip().split())
                    if not normalized:
                        continue
                    key = normalized.lower()
                    if key in seen:
                        continue
                    seen.add(key)
                    row = conn.execute(
                        """
                        SELECT word, definition
                        FROM entries
                        WHERE word = ? OR word_lower = ?
                        ORDER BY rowid
                        LIMIT 1
                        """,
                        (normalized, key),
                    ).fetchone()
                    if row is not None:
                        emitted += 1
                        yield _html_record_from_row(row)
                return

            sql = "SELECT word, definition FROM entries ORDER BY rowid"
            params: tuple[int, ...] = ()
            if limit is not None:
                sql += " LIMIT ?"
                params = (limit,)
            for row in conn.execute(sql, params):
                yield _html_record_from_row(row)

    def _iter_resources(self) -> Iterable[HtmlDictionaryResource]:
        with sqlite3.connect(str(self.source_db_path)) as conn:
            if not _table_columns(conn, "resources"):
                return
            for row in conn.execute(
                "SELECT path, content FROM resources ORDER BY path"
            ):
                yield HtmlDictionaryResource(path=row[0], content=row[1])


class LegacySQLiteStructuredArtifactCompiler:
    def __init__(
        self,
        *,
        source_db_path: str | Path,
        output_root: str | Path,
        source_id: str,
        parser: LegacySQLiteStructuredParser,
        display_name: str | None = None,
        compiler_version: str = "legacy-sqlite-structured.v2",
        batch_size: int = 1000,
        include_html: bool = True,
    ):
        self.source_db_path = Path(source_db_path)
        self.output_root = Path(output_root)
        self.source_id = source_id
        self.parser_name = parser
        self.display_name = display_name or self.source_db_path.stem
        self.compiler_version = compiler_version
        self.batch_size = batch_size
        self.include_html = include_html
        self._parser = _create_unlimited_parser(parser)

    def compile(
        self,
        *,
        limit: int | None = None,
        words: Iterable[str] | None = None,
        progress_every: int | None = None,
        progress_callback: (
            Callable[[LegacySQLiteStructuredCompileProgress], None] | None
        ) = None,
        include_resources: bool = True,
    ) -> LegacySQLiteStructuredCompileResult:
        if not self.source_db_path.exists():
            raise FileNotFoundError(self.source_db_path)

        self._validate_source_schema()
        output_dir = self.output_root / self.source_id
        self.output_root.mkdir(parents=True, exist_ok=True)
        staging_dir = Path(
            tempfile.mkdtemp(prefix=f".{self.source_id}.", dir=self.output_root)
        )
        staging_db_path = staging_dir / "dictionary.db"
        entry_count = 0
        structured_entry_count = 0
        redirect_count = 0
        resource_count = 0
        import_errors = 0
        started_at = perf_counter()

        try:
            source_conn = sqlite3.connect(str(self.source_db_path))
            source_conn.row_factory = sqlite3.Row
            target_conn = sqlite3.connect(staging_db_path)
            initialize_artifact_schema(target_conn)
            target_conn.execute("PRAGMA journal_mode = DELETE")
            target_conn.execute("PRAGMA synchronous = OFF")

            try:
                for row in self._iter_source_rows(
                    source_conn,
                    limit=limit,
                    words=words,
                ):
                    try:
                        write_result = self._write_source_row(
                            target_conn,
                            entry_id=entry_count + 1,
                            row=row,
                        )
                        entry_count += 1
                        if write_result["structured"]:
                            structured_entry_count += 1
                        if write_result["redirect"]:
                            redirect_count += 1
                        if entry_count % self.batch_size == 0:
                            target_conn.commit()
                        if progress_every and entry_count % progress_every == 0:
                            self._emit_progress(
                                entry_count=entry_count,
                                structured_entry_count=structured_entry_count,
                                redirect_count=redirect_count,
                                resource_count=resource_count,
                                import_errors=import_errors,
                                started_at=started_at,
                                progress_callback=progress_callback,
                            )
                    except Exception as exc:
                        import_errors += 1
                        self._write_import_error(
                            target_conn,
                            word=row["word"] if "word" in row.keys() else None,
                            source_ref=_source_ref_from_row(row),
                            stage="structured_materialize",
                            exc=exc,
                        )

                if include_resources:
                    for resource in self._iter_resources():
                        try:
                            self._write_resource(target_conn, resource)
                            resource_count += 1
                            if resource_count % self.batch_size == 0:
                                target_conn.commit()
                            if progress_every and resource_count % progress_every == 0:
                                self._emit_progress(
                                    entry_count=entry_count,
                                    structured_entry_count=structured_entry_count,
                                    redirect_count=redirect_count,
                                    resource_count=resource_count,
                                    import_errors=import_errors,
                                    started_at=started_at,
                                    progress_callback=progress_callback,
                                )
                        except Exception as exc:
                            import_errors += 1
                            self._write_import_error(
                                target_conn,
                                word=None,
                                source_ref=None,
                                stage="resource_materialize",
                                exc=exc,
                            )

                target_conn.commit()
            finally:
                source_conn.close()
                target_conn.close()

            manifest = self._build_manifest(
                entry_count=entry_count,
                structured_entry_count=structured_entry_count,
                redirect_count=redirect_count,
                resource_count=resource_count,
                import_errors=import_errors,
            )
            manifest_path = staging_dir / "manifest.json"
            manifest_path.write_text(
                manifest.model_dump_json(indent=2), encoding="utf-8"
            )
            self._publish(staging_dir, output_dir)
            elapsed_seconds = perf_counter() - started_at
            return LegacySQLiteStructuredCompileResult(
                source_id=self.source_id,
                output_dir=output_dir,
                db_path=output_dir / "dictionary.db",
                manifest_path=output_dir / "manifest.json",
                entry_count=entry_count,
                structured_entry_count=structured_entry_count,
                redirect_count=redirect_count,
                resource_count=resource_count,
                import_error_count=import_errors,
                elapsed_seconds=elapsed_seconds,
                entries_per_second=(
                    entry_count / elapsed_seconds if elapsed_seconds > 0 else 0.0
                ),
            )
        except Exception:
            shutil.rmtree(staging_dir, ignore_errors=True)
            raise

    def _validate_source_schema(self) -> None:
        with sqlite3.connect(str(self.source_db_path)) as conn:
            entry_columns = _table_columns(conn, "entries")
            missing_entry_columns = (
                LEGACY_SQLITE_HTML_REQUIRED_ENTRY_COLUMNS - entry_columns
            )
            if missing_entry_columns:
                missing = ", ".join(sorted(missing_entry_columns))
                raise ValueError(
                    f"legacy sqlite dictionary is missing entries columns: {missing}"
                )

            resource_columns = _table_columns(conn, "resources")
            if resource_columns:
                missing_resource_columns = (
                    LEGACY_SQLITE_HTML_REQUIRED_RESOURCE_COLUMNS - resource_columns
                )
                if missing_resource_columns:
                    missing = ", ".join(sorted(missing_resource_columns))
                    raise ValueError(
                        "legacy sqlite dictionary is missing resources columns: "
                        f"{missing}"
                    )

    def _iter_source_rows(
        self,
        conn: sqlite3.Connection,
        *,
        limit: int | None,
        words: Iterable[str] | None,
    ) -> Iterable[sqlite3.Row]:
        if words:
            seen: set[str] = set()
            emitted = 0
            for word in words:
                if limit is not None and emitted >= limit:
                    break
                normalized = _normalize_word(word)
                if not normalized:
                    continue
                key = normalized.lower()
                if key in seen:
                    continue
                seen.add(key)
                row = conn.execute(
                    """
                    SELECT rowid AS source_rowid, word, definition
                    FROM entries
                    WHERE word = ? OR word_lower = ?
                    ORDER BY rowid
                    LIMIT 1
                    """,
                    (normalized, key),
                ).fetchone()
                if row is not None:
                    emitted += 1
                    yield row
            return

        sql = (
            "SELECT rowid AS source_rowid, word, definition FROM entries ORDER BY rowid"
        )
        params: tuple[int, ...] = ()
        if limit is not None:
            sql += " LIMIT ?"
            params = (limit,)
        yield from conn.execute(sql, params)

    def _iter_resources(self) -> Iterable[HtmlDictionaryResource]:
        with sqlite3.connect(str(self.source_db_path)) as conn:
            if not _table_columns(conn, "resources"):
                return
            for row in conn.execute(
                "SELECT path, content FROM resources ORDER BY path"
            ):
                yield HtmlDictionaryResource(path=row[0], content=row[1])

    def _write_source_row(
        self,
        conn: sqlite3.Connection,
        *,
        entry_id: int,
        row: sqlite3.Row,
    ) -> dict[str, bool]:
        word = _normalize_word(row["word"])
        if not word:
            raise ValueError("legacy sqlite entry word must not be empty")

        html = _decode_legacy_definition(row["definition"])
        if not html or not html.strip():
            raise ValueError("legacy sqlite entry definition is not decodable")
        html = str(html)
        html_payload = html.encode("utf-8")
        source_record_hash = _legacy_sqlite_record_hash(word, html_payload)
        source_ref = _source_ref_from_row(row)
        redirect_to = _extract_legacy_redirect_target(html)

        entry = None
        if not redirect_to:
            entry = self._parse_structured_entry(word=word, html=html)
            if entry is None:
                entry = _fallback_entry(
                    source_id=self.source_id,
                    word=word,
                    parser_name=self.parser_name,
                )
            entry = _entry_with_html_assets_and_links(
                entry,
                html=html,
                source_id=self.source_id,
            )
            entry = _entry_with_semantic_supplement(entry, html=html)

        self._write_entry_index(
            conn,
            entry_id=entry_id,
            word=word,
            redirect_to=redirect_to,
            source_record_hash=source_record_hash,
            source_ref=source_ref,
        )

        if redirect_to:
            if self.include_html:
                self._write_html_entry(
                    conn,
                    entry_id=entry_id,
                    word=word,
                    html=html,
                    source_record_hash=source_record_hash,
                    structured_entry=None,
                )
            return {"structured": False, "redirect": True}

        assert entry is not None
        coverage = _build_structured_html_coverage(
            source_id=self.source_id,
            word=word,
            html=html,
            entry=entry,
        )
        self._write_structured_entry(
            conn,
            entry_id=entry_id,
            word=word,
            entry=entry,
            source_record_hash=source_record_hash,
            coverage=coverage,
        )
        if self.include_html:
            self._write_html_entry(
                conn,
                entry_id=entry_id,
                word=word,
                html=html,
                source_record_hash=source_record_hash,
                structured_entry=entry,
                coverage=coverage,
            )
        return {"structured": True, "redirect": False}

    def _write_entry_index(
        self,
        conn: sqlite3.Connection,
        *,
        entry_id: int,
        word: str,
        redirect_to: str | None,
        source_record_hash: str,
        source_ref: str | None,
    ) -> None:
        conn.execute(
            """
            INSERT INTO entries
            (id, word, word_lower, entry_key, redirect_to, source_record_hash, source_ref)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                entry_id,
                word,
                word.lower(),
                word,
                redirect_to,
                source_record_hash,
                source_ref,
            ),
        )
        conn.execute(
            """
            INSERT INTO lookup_keys (key, key_lower, entry_id, relation)
            VALUES (?, ?, ?, ?)
            """,
            (word, word.lower(), entry_id, "exact"),
        )

    def _write_structured_entry(
        self,
        conn: sqlite3.Connection,
        *,
        entry_id: int,
        word: str,
        entry: DictionaryEntry,
        source_record_hash: str,
        coverage: dict[str, Any],
    ) -> None:
        payload = dump_entry_payload_json(entry)
        created_at = datetime.now(timezone.utc).isoformat()
        for key, relation in _structured_lookup_keys(word, entry):
            conn.execute(
                """
                INSERT INTO lookup_keys (key, key_lower, entry_id, relation)
                VALUES (?, ?, ?, ?)
                """,
                (key, key.lower(), entry_id, relation),
            )
        conn.execute(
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
                ENTRY_SCHEMA_VERSION,
                self.compiler_version,
                source_record_hash,
                json.dumps(coverage, ensure_ascii=False, separators=(",", ":")),
                created_at,
            ),
        )

    def _write_html_entry(
        self,
        conn: sqlite3.Connection,
        *,
        entry_id: int,
        word: str,
        html: str,
        source_record_hash: str,
        structured_entry: DictionaryEntry | None,
        coverage: dict[str, Any] | None = None,
    ) -> None:
        html_payload = html.encode("utf-8")
        entry = structured_entry or DictionaryEntry(
            source_id=self.source_id,
            word=word,
            headword=word,
            metadata={"capability": "html"},
        )
        exclusions = None if structured_entry else HTML_ONLY_COVERAGE_EXCLUSIONS
        if coverage is None:
            coverage = build_html_coverage_report(
                source_id=self.source_id,
                word=word,
                html=html,
                entry=entry,
                exclusions=exclusions,
            ).model_dump(mode="json")
        conn.execute(
            """
            INSERT OR REPLACE INTO materialized_html_entries
            (entry_id, html, html_size_bytes, compiler_version,
             source_record_hash, coverage_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                entry_id,
                html_payload,
                len(html_payload),
                self.compiler_version,
                source_record_hash,
                json.dumps(coverage, ensure_ascii=False, separators=(",", ":")),
                datetime.now(timezone.utc).isoformat(),
            ),
        )

    def _write_resource(
        self, conn: sqlite3.Connection, resource: HtmlDictionaryResource
    ) -> None:
        path = _decode_key(resource.path).replace("\\", "/").lstrip("/")
        content = bytes(resource.content)
        media_type = resource.media_type or mimetypes.guess_type(path)[0]
        conn.execute(
            """
            INSERT OR REPLACE INTO resources
            (path, media_type, content, content_hash)
            VALUES (?, ?, ?, ?)
            """,
            (
                path,
                media_type or "application/octet-stream",
                content,
                hashlib.sha256(content).hexdigest(),
            ),
        )

    def _write_import_error(
        self,
        conn: sqlite3.Connection,
        *,
        word: str | None,
        source_ref: str | None,
        stage: str,
        exc: Exception,
    ) -> None:
        conn.execute(
            """
            INSERT INTO import_errors
            (word, source_ref, stage, message, detail_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                word,
                source_ref,
                stage,
                str(exc),
                None,
                datetime.now(timezone.utc).isoformat(),
            ),
        )

    def _parse_structured_entry(
        self,
        *,
        word: str,
        html: str,
    ) -> DictionaryEntry | None:
        if self.parser_name == "collins":
            parsed = self._parser.parse(html, word)
            return collins_word_to_entry(parsed, source_id=self.source_id)
        parsed = self._parser.parse(html, word)
        return ldoce_word_to_entry(parsed, source_id=self.source_id)

    def _build_manifest(
        self,
        *,
        entry_count: int,
        structured_entry_count: int,
        redirect_count: int,
        resource_count: int,
        import_errors: int,
    ):
        capabilities = ["entry"]
        if self.include_html:
            capabilities.append("html")
        return DictionaryArtifactManifest(
            source_id=self.source_id,
            display_name=self.display_name,
            kind="local",
            format="legacy-sqlite-structured",
            artifact_version=1,
            artifact_file="dictionary.db",
            source_hash=_file_fingerprint(self.source_db_path),
            compiler_version=self.compiler_version,
            parser_version=(
                LDOCE_RUNTIME_PARSER_VERSION
                if self.parser_name == "ldoce"
                else COLLINS_RUNTIME_PARSER_VERSION
            ),
            entry_count=entry_count,
            capabilities=capabilities,
            license=DictionaryLicense(
                name="Local user dictionary",
                redistributable=False,
            ),
            metadata={
                "entry_schema_version": ENTRY_SCHEMA_VERSION,
                "source_db_path": str(self.source_db_path),
                "source_file_size_bytes": self.source_db_path.stat().st_size,
                "source_entries_table": "entries",
                "source_resources_table": "resources",
                "source_parser": self.parser_name,
                "structured_entry_count": structured_entry_count,
                "redirect_count": redirect_count,
                "resource_count": resource_count,
                "import_error_count": import_errors,
                "html_retained": self.include_html,
                "semantic_supplement": True,
            },
        )

    def _emit_progress(
        self,
        *,
        entry_count: int,
        structured_entry_count: int,
        redirect_count: int,
        resource_count: int,
        import_errors: int,
        started_at: float,
        progress_callback: (
            Callable[[LegacySQLiteStructuredCompileProgress], None] | None
        ),
    ) -> None:
        if progress_callback is None:
            return
        elapsed_seconds = perf_counter() - started_at
        progress_callback(
            LegacySQLiteStructuredCompileProgress(
                source_id=self.source_id,
                entry_count=entry_count,
                structured_entry_count=structured_entry_count,
                redirect_count=redirect_count,
                resource_count=resource_count,
                import_error_count=import_errors,
                elapsed_seconds=elapsed_seconds,
                entries_per_second=(
                    entry_count / elapsed_seconds if elapsed_seconds > 0 else 0.0
                ),
            )
        )

    @staticmethod
    def _publish(staging_dir: Path, output_dir: Path) -> None:
        backup_dir = output_dir.with_name(f".{output_dir.name}.old")
        if backup_dir.exists():
            shutil.rmtree(backup_dir)
        if output_dir.exists():
            os.replace(output_dir, backup_dir)
        os.replace(staging_dir, output_dir)
        if backup_dir.exists():
            shutil.rmtree(backup_dir)


def _html_record_from_row(
    row: sqlite3.Row | tuple[object, object],
) -> HtmlDictionaryRecord:
    word = str(row[0])
    return HtmlDictionaryRecord(
        word=word,
        html=row[1],
        source_ref=f"legacy-sqlite:{word}",
    )


def _table_columns(conn: sqlite3.Connection, table_name: str) -> set[str]:
    table_exists = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
        (table_name,),
    ).fetchone()
    if table_exists is None:
        return set()
    return {row[1] for row in conn.execute(f"PRAGMA table_info({table_name})")}


def _file_fingerprint(path: Path) -> str:
    from lumoralingo_dictionary.compilers.build_utils import sha256_file

    return "sha256:" + sha256_file(path)


def _create_unlimited_parser(
    parser: LegacySQLiteStructuredParser,
) -> CollinsParser | LDOCEParser:
    if parser == "collins":
        return CollinsParser(
            max_senses_per_entry=None,
            max_examples_per_sense=None,
            max_synonyms_per_sense=None,
            max_phrasal_verbs=None,
            max_inflections=None,
        )
    return LDOCEParser(
        max_senses_per_entry=None,
        max_examples_per_sense=None,
        max_collocations_per_entry=None,
        max_phrasal_verbs=None,
        max_thesaurus_entries=None,
        max_thesaurus_word_sets=None,
        max_thesaurus_examples=None,
    )


def _normalize_word(word: object) -> str:
    return " ".join(str(word or "").strip().split())


def _source_ref_from_row(row: sqlite3.Row) -> str:
    source_rowid = row["source_rowid"] if "source_rowid" in row.keys() else row["word"]
    return f"legacy-sqlite:{source_rowid}:{row['word']}"


def _legacy_sqlite_record_hash(word: str, html_payload: bytes) -> str:
    payload = word.lower().encode("utf-8") + b"\0" + html_payload
    return hashlib.sha256(payload).hexdigest()


def _extract_legacy_redirect_target(html: str) -> str | None:
    stripped = (html or "").strip()
    if not stripped.startswith("@@@LINK="):
        return None
    target = stripped.removeprefix("@@@LINK=").strip()
    return _normalize_word(target) or None


def _structured_lookup_keys(
    word: str,
    entry: DictionaryEntry,
) -> Iterable[tuple[str, str]]:
    emitted = {word.lower()}
    if entry.headword and entry.headword.lower() not in emitted:
        emitted.add(entry.headword.lower())
        yield entry.headword, "headword"
    for form in entry.forms:
        if form.form and form.form.lower() not in emitted:
            emitted.add(form.form.lower())
            yield form.form, "form"


def _decode_key(value: str | bytes) -> str:
    if isinstance(value, str):
        return value
    for encoding in ("utf-8", "gbk", "utf-16"):
        try:
            return value.decode(encoding)
        except UnicodeDecodeError:
            continue
    return value.decode("utf-8", errors="replace")


def _decode_legacy_definition(value: object) -> str | None:
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, bytes):
        return decode_dictionary_definition(value)
    if value is None:
        return None
    return str(value).strip()


def _entry_with_html_assets_and_links(
    entry: DictionaryEntry,
    *,
    html: str,
    source_id: str,
) -> DictionaryEntry:
    soup = BeautifulSoup(html or "", "lxml")
    assets = _extract_html_assets(soup, source_id=source_id)
    links = _extract_html_links(soup)
    if not assets and not links:
        return entry

    enriched = entry.model_copy(deep=True)
    enriched.assets = _dedupe_assets([*enriched.assets, *assets])
    enriched.links = _dedupe_links([*enriched.links, *links])
    return enriched


def _extract_html_assets(
    soup: BeautifulSoup,
    *,
    source_id: str,
) -> list[DictionaryAssetRef]:
    assets: list[DictionaryAssetRef] = []
    for tag in soup.select(
        "img[src], image[href], object[data], audio[src], source[src], a[href]"
    ):
        raw_ref = tag.get("src") or tag.get("href") or tag.get("data")
        if not raw_ref:
            continue
        raw_text = str(raw_ref).strip()
        resource_path = _resource_path_from_html_ref(raw_text)
        media_type = mimetypes.guess_type(resource_path or raw_text)[0]
        if _is_audio_control_image(tag, resource_path or raw_text):
            continue
        if not _is_asset_tag(tag.name, raw_text, media_type):
            continue
        if not _is_external_url(raw_text) and resource_path is None:
            continue
        asset_type = _asset_type_from_media_type(media_type)
        caption = _first_non_empty(
            tag.get("alt"),
            tag.get("title"),
            _html_tag_text(tag),
        )
        assets.append(
            DictionaryAssetRef(
                type=asset_type,
                role=_asset_role(asset_type, resource_path=resource_path),
                original_path=resource_path,
                api_url=(
                    raw_text
                    if _is_external_url(raw_text)
                    else _asset_api_url(source_id, resource_path)
                ),
                media_type=media_type,
                caption=caption,
                metadata={"source_tag": tag.name},
            )
        )
    return _dedupe_assets(assets)


def _extract_html_links(soup: BeautifulSoup) -> list[DictionaryLink]:
    links: list[DictionaryLink] = []
    for tag in soup.select("a[href], .xref, .crossRef, .ref, .XR"):
        href_value = tag.get("href")
        href = str(href_value).strip() if href_value else None
        if href and _is_media_resource_href(href):
            continue
        label = _html_tag_text(tag) or None
        target = _link_target_from_href(href) if href else None
        if target is None and not href and label:
            target = _normalize_word(label)
        if not href and not label and not target:
            continue
        external = bool(href and _is_external_url(href))
        links.append(
            DictionaryLink(
                type="external" if external else "cross_reference",
                label=label,
                target=None if external else target,
                href=href,
                relation="external" if external else "cross_reference",
                source_text=label,
                metadata={"source_tag": tag.name},
            )
        )
    return _dedupe_links(links)


def _resource_path_from_html_ref(value: str) -> str | None:
    text = unquote(str(value or "").strip()).replace("\\", "/")
    if not text or text.startswith(("#", "data:", "javascript:")):
        return None
    if _is_external_url(text):
        return None

    parsed = urlparse(text)
    if parsed.path.endswith("/dict/resource"):
        query_path = parse_qs(parsed.query).get("path")
        if query_path:
            return _safe_resource_path(query_path[0])
    marker = "/assets/"
    if marker in parsed.path:
        return _safe_resource_path(parsed.path.split(marker, 1)[1])
    if parsed.scheme == "sound":
        return _safe_resource_path(f"{parsed.netloc}{parsed.path}")
    if parsed.scheme and parsed.scheme not in {"file"}:
        return None
    raw_path = (
        f"{parsed.netloc}{parsed.path}"
        if parsed.scheme == "file"
        else parsed.path
        if parsed.scheme
        else text.split("?", 1)[0].split("#", 1)[0]
    )
    return _safe_resource_path(raw_path)


def _safe_resource_path(value: str) -> str | None:
    path = unquote(str(value or "")).replace("\\", "/").lstrip("/")
    parts = [part for part in path.split("/") if part]
    if not parts:
        return None
    if any(part in {".", ".."} for part in parts):
        return None
    if parts[0].endswith(":"):
        return None
    return "/".join(parts)


def _link_target_from_href(href: str | None) -> str | None:
    if not href:
        return None
    text = unquote(str(href).strip()).replace("\\", "/")
    if not text or text.startswith(("#", "javascript:", "data:")):
        return None
    parsed = urlparse(text)
    if parsed.scheme in {"entry", "dict", "bword", "word"}:
        target = _normalize_word(f"{parsed.netloc}{parsed.path}".replace("_", " "))
        return target or None
    if parsed.scheme:
        return None
    if _is_media_resource_href(text):
        return None
    path = text.split("?", 1)[0].split("#", 1)[0].strip("/")
    if not path or "/" in path or "." in path:
        return None
    target = _normalize_word(path.replace("_", " "))
    return target or None


def _is_media_resource_href(href: str) -> bool:
    value = str(href or "").strip().lower()
    if value.startswith("sound://"):
        return True
    resource_path = _resource_path_from_html_ref(value)
    candidate = resource_path or value.split("?", 1)[0].split("#", 1)[0]
    if _looks_like_media_path(candidate):
        return True
    return False


def _is_asset_tag(tag_name: str | None, raw_ref: str, media_type: str | None) -> bool:
    name = str(tag_name or "").lower()
    if name in {"img", "image", "object", "audio", "source"}:
        return True
    if name == "a" and _is_media_resource_href(raw_ref):
        return True
    return str(media_type or "").startswith(("audio/", "image/", "video/"))


def _is_audio_control_image(tag, ref: str | None) -> bool:
    name = str(getattr(tag, "name", "") or "").lower()
    if name not in {"img", "image"}:
        return False

    parent_link = tag.find_parent("a", href=True)
    if parent_link and _is_media_resource_href(str(parent_link.get("href") or "")):
        return True

    path = str(ref or "").replace("\\", "/").split("?", 1)[0].split("#", 1)[0]
    basename = path.rsplit("/", 1)[-1].lower()
    return basename.startswith("spkr_") and basename.endswith(
        (".gif", ".png", ".svg", ".webp")
    )


def _asset_type_from_media_type(
    media_type: str | None,
) -> Literal["audio", "image", "video", "other"]:
    value = str(media_type or "")
    if value.startswith("audio/"):
        return "audio"
    if value.startswith("image/"):
        return "image"
    if value.startswith("video/"):
        return "video"
    return "other"


def _asset_role(asset_type: str, *, resource_path: str | None = None) -> str | None:
    if asset_type == "audio":
        path = str(resource_path or "").lower().replace("\\", "/")
        if path.startswith("exa/") or "/exa/" in path:
            return "example"
        return "pronunciation"
    if asset_type == "image":
        return "illustration"
    return None


def _looks_like_media_path(value: str) -> bool:
    return (
        str(value or "")
        .split("?", 1)[0]
        .split("#", 1)[0]
        .endswith(
            (
                ".mp3",
                ".wav",
                ".ogg",
                ".m4a",
                ".png",
                ".jpg",
                ".jpeg",
                ".gif",
                ".webp",
                ".svg",
            )
        )
    )


def _asset_api_url(source_id: str, resource_path: str | None) -> str | None:
    if not resource_path:
        return None
    return f"/api/dictionary/sources/{source_id}/assets/{resource_path}"


def _is_external_url(value: str) -> bool:
    parsed = urlparse(str(value or ""))
    return parsed.scheme in {"http", "https"}


def _html_tag_text(tag) -> str:
    return " ".join(tag.get_text(" ", strip=True).split())


def _first_non_empty(*values: object) -> str | None:
    for value in values:
        text = " ".join(str(value or "").strip().split())
        if text:
            return text
    return None


def _dedupe_assets(items: list[DictionaryAssetRef]) -> list[DictionaryAssetRef]:
    seen: set[tuple[str, str | None, str | None, str | None]] = set()
    deduped: list[DictionaryAssetRef] = []
    for item in items:
        key = (item.type, item.original_path, item.api_url, item.caption)
        if key in seen:
            continue
        seen.add(key)
        deduped.append(item)
    return deduped


def _dedupe_links(items: list[DictionaryLink]) -> list[DictionaryLink]:
    seen: set[tuple[str, str | None, str | None, str | None]] = set()
    deduped: list[DictionaryLink] = []
    for item in items:
        key = (item.type, item.target, item.href, item.label)
        if key in seen:
            continue
        seen.add(key)
        deduped.append(item)
    return deduped


def _entry_with_semantic_supplement(
    entry: DictionaryEntry,
    *,
    html: str,
) -> DictionaryEntry:
    supplement = build_html_semantic_supplement(html=html, entry=entry)
    if not supplement:
        return entry
    enriched = entry.model_copy(deep=True)
    enriched.metadata[HTML_SEMANTIC_SUPPLEMENT_KEY] = supplement
    return enriched


def _fallback_entry(
    *,
    source_id: str,
    word: str,
    parser_name: str,
) -> DictionaryEntry:
    return DictionaryEntry(
        source_id=source_id,
        word=word,
        headword=word,
        metadata={
            "source_schema": f"{parser_name}.fallback.v1",
            "parser_fallback": True,
            "parser_fallback_reason": "parser_returned_no_structured_entry",
        },
    )


def _build_structured_html_coverage(
    *,
    source_id: str,
    word: str,
    html: str,
    entry: DictionaryEntry,
) -> dict[str, Any]:
    supplement = entry.metadata.get(HTML_SEMANTIC_SUPPLEMENT_KEY)
    source_counts = None
    if isinstance(supplement, dict) and isinstance(
        supplement.get("source_counts"),
        dict,
    ):
        source_counts = supplement["source_counts"]
    return build_html_coverage_report(
        source_id=source_id,
        word=word,
        html=html,
        entry=entry,
        source_counts=source_counts,
    ).model_dump(mode="json")
