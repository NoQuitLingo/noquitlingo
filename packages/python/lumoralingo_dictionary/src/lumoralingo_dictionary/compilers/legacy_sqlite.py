from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Callable, Iterable

from lumoralingo_dictionary.compilers.html_artifact import (
    HtmlArtifactCompileProgress,
    HtmlArtifactCompileResult,
    HtmlArtifactCompiler,
    HtmlDictionaryRecord,
    HtmlDictionaryResource,
)
from lumoralingo_dictionary.schemas.artifact import DictionaryLicense


LEGACY_SQLITE_HTML_REQUIRED_ENTRY_COLUMNS = {
    "word",
    "word_lower",
    "definition",
}
LEGACY_SQLITE_HTML_REQUIRED_RESOURCE_COLUMNS = {
    "path",
    "content",
}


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


def _html_record_from_row(row: sqlite3.Row | tuple[object, object]) -> HtmlDictionaryRecord:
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
    stat = path.stat()
    return f"size:{stat.st_size}:mtime_ns:{stat.st_mtime_ns}"
