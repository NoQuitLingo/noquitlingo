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
from typing import Any, Callable, Iterable

from lumoralingo_dictionary.artifacts.schema import initialize_artifact_schema
from lumoralingo_dictionary.artifacts.validation import build_html_coverage_report
from lumoralingo_dictionary.compilers.local_discovery import find_mdd_paths_for_mdx
from lumoralingo_dictionary.html import decode_dictionary_definition
from lumoralingo_dictionary.schemas.artifact import (
    DictionaryArtifactManifest,
    DictionaryLicense,
)
from lumoralingo_dictionary.schemas.entry import DictionaryEntry


HTML_ONLY_COVERAGE_EXCLUSIONS = {
    "definitions": "generic local HTML compiler preserves raw HTML but does not claim structured definitions",
    "examples": "generic local HTML compiler preserves raw HTML but does not claim structured examples",
    "audio_links": "generic local HTML compiler preserves raw HTML and MDD resources but does not claim structured audio refs",
    "image_assets": "generic local HTML compiler preserves raw HTML and MDD resources but does not claim structured image refs",
    "forms_inflections": "generic local HTML compiler preserves raw HTML but does not claim structured forms",
    "collocations": "generic local HTML compiler preserves raw HTML but does not claim structured collocations",
    "phrase_idiom_blocks": "generic local HTML compiler preserves raw HTML but does not claim structured phrases/idioms",
    "related_cross_reference_links": "generic local HTML compiler preserves raw HTML but does not claim structured cross references",
}


@dataclass(frozen=True)
class HtmlDictionaryRecord:
    word: str
    html: str | bytes
    source_ref: str | None = None


@dataclass(frozen=True)
class HtmlDictionaryResource:
    path: str | bytes
    content: bytes
    media_type: str | None = None


@dataclass(frozen=True)
class HtmlArtifactCompileResult:
    source_id: str
    output_dir: Path
    db_path: Path
    manifest_path: Path
    entry_count: int
    resource_count: int
    import_error_count: int
    elapsed_seconds: float
    entries_per_second: float


@dataclass(frozen=True)
class HtmlArtifactCompileProgress:
    source_id: str
    entry_count: int
    resource_count: int
    import_error_count: int
    elapsed_seconds: float
    entries_per_second: float


class HtmlArtifactCompiler:
    def __init__(
        self,
        *,
        records: Iterable[HtmlDictionaryRecord],
        output_root: str | Path,
        source_id: str,
        display_name: str,
        source_format: str = "html",
        kind: str = "local",
        source_hash: str | None = None,
        compiler_version: str = "html.v1",
        parser_version: str = "html.v1",
        resources: Iterable[HtmlDictionaryResource] | None = None,
        source_metadata: dict[str, Any] | None = None,
        license: DictionaryLicense | None = None,
        batch_size: int = 1000,
    ):
        self.records = records
        self.resources = resources or []
        self.output_root = Path(output_root)
        self.source_id = source_id
        self.display_name = display_name
        self.source_format = source_format
        self.kind = kind
        self.source_hash = source_hash
        self.compiler_version = compiler_version
        self.parser_version = parser_version
        self.source_metadata = source_metadata or {}
        self.license = license
        self.batch_size = batch_size

    def compile(
        self,
        *,
        limit: int | None = None,
        words: Iterable[str] | None = None,
        progress_every: int | None = None,
        progress_callback: Callable[[HtmlArtifactCompileProgress], None] | None = None,
    ) -> HtmlArtifactCompileResult:
        wanted_words = _normalize_word_filter(words)
        output_dir = self.output_root / self.source_id
        self.output_root.mkdir(parents=True, exist_ok=True)
        staging_dir = Path(
            tempfile.mkdtemp(prefix=f".{self.source_id}.", dir=self.output_root)
        )
        staging_db_path = staging_dir / "dictionary.db"
        entry_count = 0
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
                        if wanted_words is not None and record.word.lower() not in wanted_words:
                            continue
                        if record.word.lower() in seen_words:
                            continue
                        seen_words.add(record.word.lower())
                        entry_count += 1
                        self._write_record(conn, entry_id=entry_count, record=record)
                        if wanted_words is not None and seen_words >= wanted_words:
                            break
                        if entry_count % self.batch_size == 0:
                            conn.commit()
                        if progress_every and entry_count % progress_every == 0:
                            self._emit_progress(
                                entry_count=entry_count,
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
                            stage="html_materialize",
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
                resource_count=resource_count,
            )
            manifest_path = staging_dir / "manifest.json"
            manifest_path.write_text(
                manifest.model_dump_json(indent=2), encoding="utf-8"
            )
            self._publish(staging_dir, output_dir)
            elapsed_seconds = perf_counter() - started_at
            return HtmlArtifactCompileResult(
                source_id=self.source_id,
                output_dir=output_dir,
                db_path=output_dir / "dictionary.db",
                manifest_path=output_dir / "manifest.json",
                entry_count=entry_count,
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
    ) -> None:
        html = record.html if isinstance(record.html, str) else record.html.decode("utf-8")
        html_payload = html.encode("utf-8")
        source_record_hash = _html_record_hash(record.word, html_payload)
        coverage = build_html_coverage_report(
            source_id=self.source_id,
            word=record.word,
            html=html,
            entry=DictionaryEntry(
                source_id=self.source_id,
                word=record.word,
                headword=record.word,
                metadata={"capability": "html"},
            ),
            exclusions=HTML_ONLY_COVERAGE_EXCLUSIONS,
        ).model_dump(mode="json")
        created_at = datetime.now(timezone.utc).isoformat()
        conn.execute(
            """
            INSERT INTO entries
            (id, word, word_lower, entry_key, redirect_to, source_record_hash, source_ref)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                entry_id,
                record.word,
                record.word.lower(),
                record.word,
                None,
                source_record_hash,
                record.source_ref,
            ),
        )
        conn.execute(
            """
            INSERT INTO lookup_keys (key, key_lower, entry_id, relation)
            VALUES (?, ?, ?, ?)
            """,
            (record.word, record.word.lower(), entry_id, "exact"),
        )
        conn.execute(
            """
            INSERT INTO materialized_html_entries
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
                created_at,
            ),
        )

    def _write_resource(
        self, conn: sqlite3.Connection, resource: HtmlDictionaryResource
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
        resource_count: int,
    ) -> DictionaryArtifactManifest:
        metadata = {
            **self.source_metadata,
            "resource_count": resource_count,
            "html_only": True,
        }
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
            capabilities=["html"],
            license=self.license,
            metadata=metadata,
        )

    def _emit_progress(
        self,
        *,
        entry_count: int,
        resource_count: int,
        import_errors: int,
        started_at: float,
        progress_callback: Callable[[HtmlArtifactCompileProgress], None] | None,
    ) -> None:
        if progress_callback is None:
            return
        elapsed_seconds = perf_counter() - started_at
        progress_callback(
            HtmlArtifactCompileProgress(
                source_id=self.source_id,
                entry_count=entry_count,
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


class MDXHtmlArtifactCompiler:
    def __init__(
        self,
        *,
        mdx_path: str | Path,
        output_root: str | Path,
        source_id: str,
        display_name: str | None = None,
        mdd_path: str | Path | None = None,
        mdd_paths: Iterable[str | Path] | None = None,
        sidecar_paths: Iterable[str | Path] | None = None,
        compiler_version: str = "mdx-html.v1",
        batch_size: int = 1000,
    ):
        self.mdx_path = Path(mdx_path)
        if mdd_paths is not None:
            self.mdd_paths = tuple(Path(path) for path in mdd_paths)
        elif mdd_path is not None:
            self.mdd_paths = (Path(mdd_path),)
        else:
            self.mdd_paths = tuple(find_mdd_paths_for_mdx(self.mdx_path))
        self.sidecar_paths = tuple(Path(path) for path in (sidecar_paths or ()))
        self.output_root = Path(output_root)
        self.source_id = source_id
        self.display_name = display_name or self.mdx_path.stem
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
        if not self.mdx_path.exists():
            raise FileNotFoundError(self.mdx_path)
        source_hash = _file_fingerprint(self.mdx_path)
        for mdd_path in self.mdd_paths:
            if mdd_path.exists():
                source_hash += f";mdd={_file_fingerprint(mdd_path)}"
        for sidecar_path in self.sidecar_paths:
            if sidecar_path.exists():
                source_hash += f";sidecar={_file_fingerprint(sidecar_path)}"
        resources = None
        if include_resources:
            resources = _chain_iterables(
                self._iter_mdd_resources(),
                self._iter_sidecar_resources(),
            )
        compiler = HtmlArtifactCompiler(
            records=self._iter_mdx_records(),
            resources=resources,
            output_root=self.output_root,
            source_id=self.source_id,
            display_name=self.display_name,
            source_format="mdx-html",
            kind="local",
            source_hash=source_hash,
            compiler_version=self.compiler_version,
            parser_version="generic-html.v1",
            source_metadata={
                "mdx_path": str(self.mdx_path),
                "mdd_paths": [
                    str(path) for path in self.mdd_paths if path.exists()
                ],
                "sidecar_paths": [
                    str(path) for path in self.sidecar_paths if path.exists()
                ],
            },
            license=DictionaryLicense(
                name="Local user dictionary",
                redistributable=False,
            ),
            batch_size=self.batch_size,
        )
        return compiler.compile(
            limit=limit,
            words=words,
            progress_every=progress_every,
            progress_callback=progress_callback,
        )

    def _iter_mdx_records(self) -> Iterable[HtmlDictionaryRecord]:
        try:
            from readmdict import MDX
        except ImportError as exc:
            raise RuntimeError(
                "readmdict is required for MDX import; run uv sync --extra dictionary"
            ) from exc

        mdx = MDX(str(self.mdx_path))
        for key, value in mdx.items():
            word = _decode_key(key).strip()
            if not word:
                continue
            html = decode_dictionary_definition(value)
            if not html:
                continue
            yield HtmlDictionaryRecord(
                word=word,
                html=html,
                source_ref=f"mdx:{self.mdx_path.name}:{word}",
            )

    def _iter_mdd_resources(self) -> Iterable[HtmlDictionaryResource]:
        try:
            from readmdict import MDD
        except ImportError as exc:
            raise RuntimeError(
                "readmdict is required for MDD import; run uv sync --extra dictionary"
            ) from exc

        for mdd_path in self.mdd_paths:
            if not mdd_path.exists():
                continue
            mdd = MDD(str(mdd_path))
            for key, value in mdd.items():
                yield HtmlDictionaryResource(path=key, content=value)

    def _iter_sidecar_resources(self) -> Iterable[HtmlDictionaryResource]:
        for path in self.sidecar_paths:
            if not path.exists() or not path.is_file():
                continue
            resource_path = path.name
            try:
                resource_path = str(path.relative_to(self.mdx_path.parent))
            except ValueError:
                pass
            yield HtmlDictionaryResource(
                path=resource_path,
                content=path.read_bytes(),
                media_type=mimetypes.guess_type(path.name)[0],
            )


def _normalize_html_record(record: HtmlDictionaryRecord) -> HtmlDictionaryRecord:
    word = " ".join((record.word or "").strip().split())
    if not word:
        raise ValueError("html dictionary record word must not be empty")
    html = record.html
    if isinstance(html, bytes):
        decoded = decode_dictionary_definition(html)
        if decoded is None:
            raise ValueError("html dictionary record is not decodable")
        html = decoded
    if not str(html).strip():
        raise ValueError("html dictionary record html must not be empty")
    return HtmlDictionaryRecord(word=word, html=str(html), source_ref=record.source_ref)


def _chain_iterables(
    *iterables: Iterable[HtmlDictionaryResource],
) -> Iterable[HtmlDictionaryResource]:
    for iterable in iterables:
        yield from iterable


def _decode_key(value: str | bytes) -> str:
    if isinstance(value, str):
        return value
    for encoding in ("utf-8", "gbk", "utf-16"):
        try:
            return value.decode(encoding)
        except UnicodeDecodeError:
            continue
    return value.decode("utf-8", errors="replace")


def _normalize_resource_storage_path(value: str | bytes) -> str:
    normalized = _decode_key(value).replace("\\", "/").strip().lstrip("/")
    parts: list[str] = []
    for part in normalized.split("/"):
        if part in {"", "."}:
            continue
        if part == ".." or "\x00" in part or ":" in part:
            raise ValueError("dictionary resource path is not allowed")
        parts.append(part)
    if not parts:
        raise ValueError("dictionary resource path must not be empty")
    return "/".join(parts)


def _is_ignored_resource_path(path: str) -> bool:
    ignored_filenames = {"desktop.ini", "thumbs.db"}
    for part in path.split("/"):
        if part.startswith(".") or part == "__MACOSX":
            return True
    return path.rsplit("/", 1)[-1].lower() in ignored_filenames


def _normalize_word_filter(words: Iterable[str] | None) -> set[str] | None:
    if words is None:
        return None
    values = {
        " ".join((word or "").strip().split()).lower()
        for word in words
        if " ".join((word or "").strip().split())
    }
    return values or None


def _html_record_hash(word: str, html_payload: bytes) -> str:
    return hashlib.sha256(word.lower().encode("utf-8") + b"\0" + html_payload).hexdigest()


def _file_fingerprint(path: Path) -> str:
    stat = path.stat()
    return f"size:{stat.st_size}:mtime_ns:{stat.st_mtime_ns}"
