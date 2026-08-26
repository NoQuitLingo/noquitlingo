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
from typing import Callable, Iterable, Literal

from lumoralingo_dictionary.adapters import collins_word_to_entry, ldoce_word_to_entry
from lumoralingo_dictionary.artifacts.schema import initialize_artifact_schema
from lumoralingo_dictionary.artifacts.serialization import dump_entry_payload_json
from lumoralingo_dictionary.compilers.html_artifact import (
    HtmlDictionaryRecord,
    HtmlDictionaryResource,
    MDXHtmlArtifactCompiler,
    _chain_iterables,
    _file_fingerprint,
    _is_ignored_resource_path,
    _normalize_html_record,
    _normalize_resource_storage_path,
    _normalize_word_filter,
)
from lumoralingo_dictionary.compilers.legacy_sqlite import (
    _build_structured_html_coverage,
    _entry_with_html_assets_and_links,
    _entry_with_semantic_supplement,
    _fallback_entry,
    _structured_lookup_keys,
)
from lumoralingo_dictionary.parsers.collins import CollinsParser
from lumoralingo_dictionary.parsers.generic_html import parse_generic_html_entry
from lumoralingo_dictionary.parsers.ldoce import LDOCEParser
from lumoralingo_dictionary.schemas.artifact import (
    DictionaryArtifactManifest,
    DictionaryLicense,
)
from lumoralingo_dictionary.schemas.entry import DictionaryEntry


StructuredHtmlParserName = Literal["generic", "collins", "ldoce"]


@dataclass(frozen=True)
class StructuredHtmlArtifactCompileResult:
    source_id: str
    output_dir: Path
    db_path: Path
    manifest_path: Path
    entry_count: int
    structured_entry_count: int
    parsed_entry_count: int
    fallback_entry_count: int
    redirect_count: int
    resource_count: int
    import_error_count: int
    elapsed_seconds: float
    entries_per_second: float


@dataclass(frozen=True)
class StructuredHtmlArtifactCompileProgress:
    source_id: str
    entry_count: int
    structured_entry_count: int
    parsed_entry_count: int
    fallback_entry_count: int
    redirect_count: int
    resource_count: int
    import_error_count: int
    elapsed_seconds: float
    entries_per_second: float


class StructuredHtmlArtifactCompiler:
    def __init__(
        self,
        *,
        records: Iterable[HtmlDictionaryRecord],
        output_root: str | Path,
        source_id: str,
        display_name: str,
        parser: StructuredHtmlParserName = "generic",
        source_format: str = "html-structured",
        kind: str = "local",
        source_hash: str | None = None,
        compiler_version: str = "structured-html.v1",
        parser_version: str | None = None,
        resources: Iterable[HtmlDictionaryResource] | None = None,
        source_metadata: dict[str, object] | None = None,
        license: DictionaryLicense | None = None,
        batch_size: int = 1000,
        include_html: bool = True,
    ):
        self.records = records
        self.resources = resources or []
        self.output_root = Path(output_root)
        self.source_id = source_id
        self.display_name = display_name
        self.parser_name = parser
        self.source_format = source_format
        self.kind = kind
        self.source_hash = source_hash
        self.compiler_version = compiler_version
        self.parser_version = parser_version or f"{parser}.structured-html.v1"
        self.source_metadata = source_metadata or {}
        self.license = license
        self.batch_size = batch_size
        self.include_html = include_html
        self._parser = _create_parser(parser)

    def compile(
        self,
        *,
        limit: int | None = None,
        words: Iterable[str] | None = None,
        progress_every: int | None = None,
        progress_callback: Callable[[StructuredHtmlArtifactCompileProgress], None]
        | None = None,
    ) -> StructuredHtmlArtifactCompileResult:
        wanted_words = _normalize_word_filter(words)
        output_dir = self.output_root / self.source_id
        self.output_root.mkdir(parents=True, exist_ok=True)
        staging_dir = Path(
            tempfile.mkdtemp(prefix=f".{self.source_id}.", dir=self.output_root)
        )
        staging_db_path = staging_dir / "dictionary.db"
        entry_count = 0
        structured_entry_count = 0
        parsed_entry_count = 0
        fallback_entry_count = 0
        redirect_count = 0
        resource_count = 0
        import_errors = 0
        seen_words: set[str] = set()
        started_at = perf_counter()

        try:
            conn = sqlite3.connect(staging_db_path)
            initialize_artifact_schema(conn)
            conn.execute("PRAGMA journal_mode = DELETE")
            conn.execute("PRAGMA synchronous = OFF")
            try:
                for raw_record in self.records:
                    if limit is not None and entry_count >= limit:
                        break
                    try:
                        record = _normalize_html_record(raw_record)
                        record_key = record.word.lower()
                        if wanted_words is not None and record_key not in wanted_words:
                            continue
                        if record_key in seen_words:
                            continue
                        seen_words.add(record_key)
                        entry_count += 1
                        write_result = self._write_record(
                            conn,
                            entry_id=entry_count,
                            record=record,
                        )
                        if write_result["structured"]:
                            structured_entry_count += 1
                        if write_result["parsed"]:
                            parsed_entry_count += 1
                        if write_result["fallback"]:
                            fallback_entry_count += 1
                        if write_result["redirect"]:
                            redirect_count += 1
                        if wanted_words is not None and seen_words >= wanted_words:
                            break
                        if entry_count % self.batch_size == 0:
                            conn.commit()
                        if progress_every and entry_count % progress_every == 0:
                            self._emit_progress(
                                entry_count=entry_count,
                                structured_entry_count=structured_entry_count,
                                parsed_entry_count=parsed_entry_count,
                                fallback_entry_count=fallback_entry_count,
                                redirect_count=redirect_count,
                                resource_count=resource_count,
                                import_errors=import_errors,
                                started_at=started_at,
                                progress_callback=progress_callback,
                            )
                    except Exception as exc:
                        import_errors += 1
                        self._write_import_error(
                            conn,
                            word=getattr(raw_record, "word", None),
                            source_ref=getattr(raw_record, "source_ref", None),
                            stage="structured_html_materialize",
                            exc=exc,
                        )

                for raw_resource in self.resources:
                    try:
                        if self._write_resource(conn, raw_resource):
                            resource_count += 1
                    except Exception as exc:
                        import_errors += 1
                        self._write_import_error(
                            conn,
                            word=None,
                            source_ref=None,
                            stage="resource_materialize",
                            exc=exc,
                        )
                conn.commit()
            finally:
                conn.close()

            manifest = self._build_manifest(
                entry_count=entry_count,
                structured_entry_count=structured_entry_count,
                parsed_entry_count=parsed_entry_count,
                fallback_entry_count=fallback_entry_count,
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
            return StructuredHtmlArtifactCompileResult(
                source_id=self.source_id,
                output_dir=output_dir,
                db_path=output_dir / "dictionary.db",
                manifest_path=output_dir / "manifest.json",
                entry_count=entry_count,
                structured_entry_count=structured_entry_count,
                parsed_entry_count=parsed_entry_count,
                fallback_entry_count=fallback_entry_count,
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

    def _write_record(
        self,
        conn: sqlite3.Connection,
        *,
        entry_id: int,
        record: HtmlDictionaryRecord,
    ) -> dict[str, bool]:
        html = (
            record.html if isinstance(record.html, str) else record.html.decode("utf-8")
        )
        html_payload = html.encode("utf-8")
        source_record_hash = _html_record_hash(record.word, html_payload)
        redirect_to = _extract_redirect_target(html)
        self._write_entry_index(
            conn,
            entry_id=entry_id,
            word=record.word,
            redirect_to=redirect_to,
            source_record_hash=source_record_hash,
            source_ref=record.source_ref,
        )
        if redirect_to:
            if self.include_html:
                self._write_html_entry(
                    conn,
                    entry_id=entry_id,
                    word=record.word,
                    html=html,
                    source_record_hash=source_record_hash,
                    entry=None,
                )
            return {
                "structured": False,
                "parsed": False,
                "fallback": False,
                "redirect": True,
            }

        entry = self._parse_entry(word=record.word, html=html)
        parsed = entry is not None
        if entry is None:
            entry = _fallback_entry(
                source_id=self.source_id,
                word=record.word,
                parser_name=self.parser_name,
            )
        entry = _entry_with_html_assets_and_links(
            entry,
            html=html,
            source_id=self.source_id,
        )
        entry = _entry_with_semantic_supplement(entry, html=html)
        coverage = _build_structured_html_coverage(
            source_id=self.source_id,
            word=record.word,
            html=html,
            entry=entry,
        )
        self._write_structured_entry(
            conn,
            entry_id=entry_id,
            word=record.word,
            entry=entry,
            source_record_hash=source_record_hash,
            coverage=coverage,
        )
        if self.include_html:
            self._write_html_entry(
                conn,
                entry_id=entry_id,
                word=record.word,
                html=html,
                source_record_hash=source_record_hash,
                entry=entry,
                coverage=coverage,
            )
        return {
            "structured": True,
            "parsed": parsed,
            "fallback": not parsed,
            "redirect": False,
        }

    def _parse_entry(self, *, word: str, html: str) -> DictionaryEntry | None:
        if self.parser_name == "collins":
            parsed = self._parser.parse(html, word)
            return collins_word_to_entry(parsed, source_id=self.source_id)
        if self.parser_name == "ldoce":
            parsed = self._parser.parse(html, word)
            return ldoce_word_to_entry(parsed, source_id=self.source_id)
        return parse_generic_html_entry(
            html=html,
            word=word,
            source_id=self.source_id,
        )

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
        coverage: dict[str, object],
    ) -> None:
        payload = dump_entry_payload_json(entry)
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
                "entry.v1",
                self.compiler_version,
                source_record_hash,
                json.dumps(coverage, ensure_ascii=False, separators=(",", ":")),
                datetime.now(timezone.utc).isoformat(),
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
        entry: DictionaryEntry | None,
        coverage: dict[str, object] | None = None,
    ) -> None:
        if coverage is None:
            coverage = _build_structured_html_coverage(
                source_id=self.source_id,
                word=word,
                html=html,
                entry=entry
                or _fallback_entry(
                    source_id=self.source_id,
                    word=word,
                    parser_name=self.parser_name,
                ),
            )
        html_payload = html.encode("utf-8")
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
        self,
        conn: sqlite3.Connection,
        resource: HtmlDictionaryResource,
    ) -> bool:
        path = _normalize_resource_storage_path(resource.path)
        if _is_ignored_resource_path(path):
            return False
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
        return True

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

    def _build_manifest(
        self,
        *,
        entry_count: int,
        structured_entry_count: int,
        parsed_entry_count: int,
        fallback_entry_count: int,
        redirect_count: int,
        resource_count: int,
        import_errors: int,
    ) -> DictionaryArtifactManifest:
        capabilities = ["entry"]
        if self.include_html:
            capabilities.append("html")
        return DictionaryArtifactManifest(
            source_id=self.source_id,
            display_name=self.display_name,
            kind=self.kind,  # type: ignore[arg-type]
            format=self.source_format,
            artifact_version=1,
            artifact_file="dictionary.db",
            source_hash=self.source_hash,
            compiler_version=self.compiler_version,
            parser_version=self.parser_version,
            entry_count=entry_count,
            capabilities=capabilities,
            license=self.license,
            metadata={
                **self.source_metadata,
                "source_parser": self.parser_name,
                "structured_entry_count": structured_entry_count,
                "parsed_entry_count": parsed_entry_count,
                "fallback_entry_count": fallback_entry_count,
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
        parsed_entry_count: int,
        fallback_entry_count: int,
        redirect_count: int,
        resource_count: int,
        import_errors: int,
        started_at: float,
        progress_callback: Callable[[StructuredHtmlArtifactCompileProgress], None]
        | None,
    ) -> None:
        if progress_callback is None:
            return
        elapsed_seconds = perf_counter() - started_at
        progress_callback(
            StructuredHtmlArtifactCompileProgress(
                source_id=self.source_id,
                entry_count=entry_count,
                structured_entry_count=structured_entry_count,
                parsed_entry_count=parsed_entry_count,
                fallback_entry_count=fallback_entry_count,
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


class MDXStructuredArtifactCompiler:
    def __init__(
        self,
        *,
        mdx_path: str | Path,
        output_root: str | Path,
        source_id: str,
        parser: StructuredHtmlParserName = "generic",
        display_name: str | None = None,
        mdd_path: str | Path | None = None,
        mdd_paths: Iterable[str | Path] | None = None,
        sidecar_paths: Iterable[str | Path] | None = None,
        compiler_version: str = "mdx-structured.v2",
        batch_size: int = 1000,
        include_html: bool = True,
    ):
        self.mdx_path = Path(mdx_path)
        self.output_root = Path(output_root)
        self.source_id = source_id
        self.parser_name = parser
        self.display_name = display_name or self.mdx_path.stem
        self.compiler_version = compiler_version
        self.batch_size = batch_size
        self.include_html = include_html
        self._html_compiler = MDXHtmlArtifactCompiler(
            mdx_path=self.mdx_path,
            output_root=output_root,
            source_id=source_id,
            display_name=display_name,
            mdd_path=mdd_path,
            mdd_paths=mdd_paths,
            sidecar_paths=sidecar_paths,
            batch_size=batch_size,
        )

    def compile(
        self,
        *,
        limit: int | None = None,
        words: Iterable[str] | None = None,
        progress_every: int | None = None,
        progress_callback: Callable[[StructuredHtmlArtifactCompileProgress], None]
        | None = None,
        include_resources: bool = True,
    ) -> StructuredHtmlArtifactCompileResult:
        if not self.mdx_path.exists():
            raise FileNotFoundError(self.mdx_path)
        source_hash = _file_fingerprint(self.mdx_path)
        for mdd_path in self._html_compiler.mdd_paths:
            if mdd_path.exists():
                source_hash += f";mdd={_file_fingerprint(mdd_path)}"
        for sidecar_path in self._html_compiler.sidecar_paths:
            if sidecar_path.exists():
                source_hash += f";sidecar={_file_fingerprint(sidecar_path)}"
        resources = None
        if include_resources:
            resources = _chain_iterables(
                self._html_compiler._iter_mdd_resources(),
                self._html_compiler._iter_sidecar_resources(),
            )
        compiler = StructuredHtmlArtifactCompiler(
            records=self._html_compiler._iter_mdx_records(),
            resources=resources,
            output_root=self.output_root,
            source_id=self.source_id,
            display_name=self.display_name,
            parser=self.parser_name,
            source_format="mdx-structured",
            kind="local",
            source_hash=source_hash,
            compiler_version=self.compiler_version,
            parser_version=f"{self.parser_name}.mdx-structured.v1",
            source_metadata={
                "mdx_path": str(self.mdx_path),
                "mdd_paths": [
                    str(path) for path in self._html_compiler.mdd_paths if path.exists()
                ],
                "sidecar_paths": [
                    str(path)
                    for path in self._html_compiler.sidecar_paths
                    if path.exists()
                ],
            },
            license=DictionaryLicense(
                name="Local user dictionary",
                redistributable=False,
            ),
            batch_size=self.batch_size,
            include_html=self.include_html,
        )
        return compiler.compile(
            limit=limit,
            words=words,
            progress_every=progress_every,
            progress_callback=progress_callback,
        )


def infer_structured_html_parser(
    *,
    source_id: str,
    display_name: str | None = None,
) -> StructuredHtmlParserName:
    marker = f"{source_id} {display_name or ''}".lower()
    if "collinscobuildoverhaul" in marker:
        return "collins"
    if "ldoce6" in marker:
        return "ldoce"
    return "generic"


def _create_parser(
    parser: StructuredHtmlParserName,
) -> CollinsParser | LDOCEParser | None:
    if parser == "collins":
        return CollinsParser(
            max_senses_per_entry=None,
            max_examples_per_sense=None,
            max_synonyms_per_sense=None,
            max_phrasal_verbs=None,
            max_inflections=None,
        )
    if parser == "ldoce":
        return LDOCEParser(
            max_senses_per_entry=None,
            max_examples_per_sense=None,
            max_collocations_per_entry=None,
            max_phrasal_verbs=None,
            max_thesaurus_entries=None,
            max_thesaurus_word_sets=None,
            max_thesaurus_examples=None,
        )
    return None


def _extract_redirect_target(html: str) -> str | None:
    stripped = (html or "").strip()
    if not stripped.startswith("@@@LINK="):
        return None
    target = " ".join(stripped.removeprefix("@@@LINK=").strip().split())
    return target or None


def _html_record_hash(word: str, html_payload: bytes) -> str:
    return hashlib.sha256(
        word.lower().encode("utf-8") + b"\0" + html_payload
    ).hexdigest()
