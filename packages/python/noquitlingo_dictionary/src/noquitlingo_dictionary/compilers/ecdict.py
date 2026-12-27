from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import sqlite3
import tempfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from time import perf_counter
from typing import Any, Callable, Iterable

from noquitlingo_dictionary.artifacts.serialization import dump_entry_payload_json
from noquitlingo_dictionary.artifacts.schema import initialize_artifact_schema
from noquitlingo_dictionary.schemas.artifact import (
    DictionaryArtifactManifest,
    DictionaryLicense,
)
from noquitlingo_dictionary.compilers.build_utils import sha256_file
from noquitlingo_dictionary.schemas.entry import (
    ENTRY_SCHEMA_VERSION,
    DictionaryTranslation,
    DictionaryDefinition,
    DictionaryEntry,
    DictionaryForm,
    DictionaryPronunciation,
    DictionarySense,
)


ECDICT_POS_LABELS = {
    "a": "adjective",
    "adj": "adjective",
    "adv": "adverb",
    "art": "article",
    "c": "conjunction",
    "conj": "conjunction",
    "d": "determiner",
    "e": "exclamation",
    "i": "preposition",
    "int": "interjection",
    "interj": "interjection",
    "j": "adjective",
    "m": "numeral",
    "n": "noun",
    "num": "numeral",
    "o": "pronoun",
    "p": "pronoun",
    "prep": "preposition",
    "pron": "pronoun",
    "q": "quantifier",
    "r": "adverb",
    "t": "article",
    "u": "interjection",
    "v": "verb",
    "vi": "intransitive verb",
    "vt": "transitive verb",
    "x": "unknown",
}

ECDICT_POS_PREFIX_RE = re.compile(r"^\s*([A-Za-z][A-Za-z-]*)\.?\s+(.+?)\s*$")
ECDICT_SPACE_ONLY_POS_PREFIXES = {"n", "v", "vi", "vt"}

ECDICT_EXCHANGE_LABELS = {
    "p": "past tense",
    "d": "past participle",
    "i": "present participle",
    "3": "third person singular",
    "s": "plural",
    "r": "comparative",
    "t": "superlative",
    "0": "lemma",
    "1": "exchange relation",
}


@dataclass(frozen=True)
class ECDICTRecord:
    id: int
    word: str
    sw: str
    phonetic: str | None = None
    definition: str | None = None
    translation: str | None = None
    pos: str | None = None
    collins: int | None = None
    oxford: int | None = None
    tag: str | None = None
    bnc: int | None = None
    frq: int | None = None
    exchange: str | None = None
    detail: str | None = None
    audio: str | None = None

    @classmethod
    def from_row(cls, row: sqlite3.Row) -> "ECDICTRecord":
        data = dict(row)
        return cls(**data)


@dataclass(frozen=True)
class ECDICTCompileResult:
    source_id: str
    output_dir: Path
    db_path: Path
    manifest_path: Path
    entry_count: int
    import_error_count: int
    elapsed_seconds: float
    rows_per_second: float


@dataclass(frozen=True)
class ECDICTCompileProgress:
    source_id: str
    entry_count: int
    import_error_count: int
    elapsed_seconds: float
    rows_per_second: float


class ECDICTCompiler:
    def __init__(
        self,
        *,
        source_db_path: str | Path,
        output_root: str | Path,
        source_id: str = "free_ecdict",
        display_name: str = "ECDICT",
        compiler_version: str = "ecdict.v3",
        batch_size: int = 1000,
    ):
        self.source_db_path = Path(source_db_path)
        self.output_root = Path(output_root)
        self.source_id = source_id
        self.display_name = display_name
        self.compiler_version = compiler_version
        self.batch_size = batch_size

    def compile(
        self,
        *,
        limit: int | None = None,
        words: Iterable[str] | None = None,
        progress_every: int | None = None,
        progress_callback: Callable[[ECDICTCompileProgress], None] | None = None,
    ) -> ECDICTCompileResult:
        if not self.source_db_path.exists():
            raise FileNotFoundError(self.source_db_path)

        output_dir = self.output_root / self.source_id
        self.output_root.mkdir(parents=True, exist_ok=True)
        staging_dir = Path(
            tempfile.mkdtemp(prefix=f".{self.source_id}.", dir=self.output_root)
        )
        staging_db_path = staging_dir / "dictionary.db"
        import_errors = 0
        entry_count = 0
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
                    source_conn, limit=limit, words=words
                ):
                    try:
                        record = ECDICTRecord.from_row(row)
                        self._write_record(target_conn, record)
                        entry_count += 1
                        if entry_count % self.batch_size == 0:
                            target_conn.commit()
                        if progress_every and entry_count % progress_every == 0:
                            self._emit_progress(
                                entry_count=entry_count,
                                import_errors=import_errors,
                                started_at=started_at,
                                progress_callback=progress_callback,
                            )
                    except Exception as exc:
                        import_errors += 1
                        self._write_import_error(target_conn, row, exc)
                target_conn.commit()
            finally:
                source_conn.close()
                target_conn.close()

            manifest = self._build_manifest(entry_count=entry_count)
            manifest_path = staging_dir / "manifest.json"
            manifest_path.write_text(
                manifest.model_dump_json(indent=2), encoding="utf-8"
            )
            self._publish(staging_dir, output_dir)
            elapsed_seconds = perf_counter() - started_at
            return ECDICTCompileResult(
                source_id=self.source_id,
                output_dir=output_dir,
                db_path=output_dir / "dictionary.db",
                manifest_path=output_dir / "manifest.json",
                entry_count=entry_count,
                import_error_count=import_errors,
                elapsed_seconds=elapsed_seconds,
                rows_per_second=(
                    entry_count / elapsed_seconds if elapsed_seconds > 0 else 0.0
                ),
            )
        except Exception:
            shutil.rmtree(staging_dir, ignore_errors=True)
            raise

    def _iter_source_rows(
        self,
        conn: sqlite3.Connection,
        *,
        limit: int | None,
        words: Iterable[str] | None,
    ):
        if words:
            seen = set()
            for word in words:
                normalized = " ".join((word or "").split())
                if not normalized or normalized.lower() in seen:
                    continue
                seen.add(normalized.lower())
                row = conn.execute(
                    "SELECT * FROM stardict WHERE word = ? COLLATE NOCASE LIMIT 1",
                    (normalized,),
                ).fetchone()
                if row is not None:
                    yield row
            return

        sql = "SELECT * FROM stardict ORDER BY id"
        params: tuple[Any, ...] = ()
        if limit is not None:
            sql += " LIMIT ?"
            params = (limit,)
        yield from conn.execute(sql, params)

    def _write_record(self, conn: sqlite3.Connection, record: ECDICTRecord) -> None:
        entry = ecdict_record_to_entry(record, source_id=self.source_id)
        payload = dump_entry_payload_json(entry)
        source_record_hash = _record_hash(record)
        coverage = ecdict_record_coverage(record, entry)
        created_at = datetime.now(timezone.utc).isoformat()

        conn.execute(
            """
            INSERT INTO entries
            (id, word, word_lower, entry_key, redirect_to, source_record_hash, source_ref)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                record.id,
                record.word,
                record.word.lower(),
                record.sw,
                None,
                source_record_hash,
                f"ecdict:{record.id}",
            ),
        )
        lookup_keys = {
            (record.word, "exact"),
            (record.sw, "simplified"),
        }
        for form in entry.forms:
            if form.form and form.form.lower() != record.word.lower():
                lookup_keys.add((form.form, "exchange"))
        for key, relation in lookup_keys:
            if not key:
                continue
            conn.execute(
                """
                INSERT INTO lookup_keys (key, key_lower, entry_id, relation)
                VALUES (?, ?, ?, ?)
                """,
                (key, key.lower(), record.id, relation),
            )
        conn.execute(
            """
            INSERT INTO materialized_entries
            (entry_id, payload_json, payload_size_bytes, schema_version,
             compiler_version, source_record_hash, coverage_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                record.id,
                payload,
                len(payload),
                ENTRY_SCHEMA_VERSION,
                self.compiler_version,
                source_record_hash,
                json.dumps(coverage, ensure_ascii=False, separators=(",", ":")),
                created_at,
            ),
        )

    def _write_import_error(
        self,
        conn: sqlite3.Connection,
        row: sqlite3.Row,
        exc: Exception,
    ) -> None:
        word = row["word"] if "word" in row.keys() else None
        source_ref = f"ecdict:{row['id']}" if "id" in row.keys() else None
        conn.execute(
            """
            INSERT INTO import_errors
            (word, source_ref, stage, message, detail_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                word,
                source_ref,
                "materialize",
                str(exc),
                None,
                datetime.now(timezone.utc).isoformat(),
            ),
        )

    def _build_manifest(self, *, entry_count: int) -> DictionaryArtifactManifest:
        return DictionaryArtifactManifest(
            source_id=self.source_id,
            display_name=self.display_name,
            kind="free",
            format="ecdict-sqlite",
            artifact_version=1,
            artifact_file="dictionary.db",
            source_hash=_file_fingerprint(self.source_db_path),
            compiler_version=self.compiler_version,
            parser_version="ecdict.v3",
            entry_languages=["en", "zh"],
            translation_languages=["zh"],
            entry_count=entry_count,
            capabilities=["entry"],
            license=DictionaryLicense(
                name="ECDICT",
                url="https://github.com/skywind3000/ECDICT",
                redistributable=True,
            ),
            metadata={
                "entry_schema_version": ENTRY_SCHEMA_VERSION,
                "source_table": "stardict",
                "source_file_size_bytes": self.source_db_path.stat().st_size,
            },
        )

    def _emit_progress(
        self,
        *,
        entry_count: int,
        import_errors: int,
        started_at: float,
        progress_callback: Callable[[ECDICTCompileProgress], None] | None,
    ) -> None:
        if progress_callback is None:
            return
        elapsed_seconds = perf_counter() - started_at
        progress_callback(
            ECDICTCompileProgress(
                source_id=self.source_id,
                entry_count=entry_count,
                import_error_count=import_errors,
                elapsed_seconds=elapsed_seconds,
                rows_per_second=(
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


def ecdict_record_to_entry(record: ECDICTRecord, *, source_id: str) -> DictionaryEntry:
    definition_lines = _split_lines(record.definition)
    translation_lines = _split_lines(record.translation)
    original_lines = definition_lines or translation_lines
    original_language = "en" if definition_lines else "zh"
    pos_weights = _parse_weighted_codes(record.pos)
    forms = _parse_exchange_forms(record.exchange)
    tags = _split_tokens(record.tag)
    senses = [
        DictionarySense(
            index=index,
            part_of_speech=_part_of_speech_from_definition(line),
            definitions=[
                DictionaryDefinition(
                    text=_strip_pos_prefix(line), language=original_language
                )
            ],
        )
        for index, line in enumerate(original_lines, start=1)
    ]
    pronunciations = []
    if record.phonetic:
        pronunciations.append(
            DictionaryPronunciation(
                value=record.phonetic,
                system="ecdict",
            )
        )

    metadata: dict[str, Any] = {
        "source": "ecdict",
        "upstream": {"row_id": record.id},
        "sw": record.sw,
    }
    if pos_weights:
        metadata["pos_weights"] = pos_weights
    for key, value in {
        "collins": record.collins,
        "oxford": record.oxford,
        "bnc": record.bnc,
        "frq": record.frq,
    }.items():
        if value is not None:
            metadata[key] = value
    exchange = _parse_exchange(record.exchange)
    if exchange:
        metadata["exchange"] = exchange
    if record.detail and record.detail != '""':
        metadata["has_detail"] = True

    return DictionaryEntry(
        source_id=source_id,
        word=record.word,
        headword=record.word,
        pronunciations=pronunciations,
        forms=forms,
        senses=senses,
        definitions=[
            DictionaryDefinition(
                text=_strip_pos_prefix(line), language=original_language
            )
            for line in original_lines
        ],
        translations=[
            DictionaryTranslation(text=text, language="zh")
            for text in translation_lines
        ],
        tags=tags,
        metadata=metadata,
    )


def _parse_exchange_forms(exchange: str | None) -> list[DictionaryForm]:
    forms: list[DictionaryForm] = []
    for code, values in _parse_exchange(exchange).items():
        label = ECDICT_EXCHANGE_LABELS.get(code, code)
        for value in values:
            if value:
                forms.append(DictionaryForm(form=value, label=label, tags=[code]))
    return forms


def _parse_exchange(exchange: str | None) -> dict[str, list[str]]:
    result: dict[str, list[str]] = {}
    for item in _split_exchange_items(exchange):
        if ":" not in item:
            continue
        code, value = item.split(":", 1)
        code = code.strip()
        value = value.strip()
        if not code or not value:
            continue
        result.setdefault(code, [])
        for part in value.split(","):
            part = part.strip()
            if part:
                result[code].append(part)
    return result


def _parse_weighted_codes(value: str | None) -> dict[str, int]:
    result: dict[str, int] = {}
    for item in _split_exchange_items(value):
        if ":" not in item:
            continue
        code, weight = item.split(":", 1)
        try:
            result[ECDICT_POS_LABELS.get(code, code)] = int(weight)
        except ValueError:
            result[ECDICT_POS_LABELS.get(code, code)] = 0
    return result


def _part_of_speech_from_definition(line: str) -> str | None:
    return _parse_pos_prefixed_definition(line)[0]


def _strip_pos_prefix(line: str) -> str:
    return _parse_pos_prefixed_definition(line)[1]


def _parse_pos_prefixed_definition(line: str) -> tuple[str | None, str]:
    stripped = line.strip()
    match = ECDICT_POS_PREFIX_RE.match(stripped)
    if match is None:
        return None, stripped

    prefix = match.group(1).strip().lower()
    rest = match.group(2).strip()
    if not rest or prefix not in ECDICT_POS_LABELS:
        return None, stripped

    has_dot = "." in stripped[: match.end(1) + 1]
    if not has_dot and prefix not in ECDICT_SPACE_ONLY_POS_PREFIXES:
        return None, stripped

    return ECDICT_POS_LABELS[prefix], rest


def _split_lines(value: str | None) -> list[str]:
    return [line.strip() for line in (value or "").splitlines() if line.strip()]


def _split_tokens(value: str | None) -> list[str]:
    return [item.strip() for item in (value or "").split() if item.strip()]


def _split_exchange_items(value: str | None) -> list[str]:
    return [item.strip() for item in (value or "").split("/") if item.strip()]


def _record_hash(record: ECDICTRecord) -> str:
    data = {
        "id": record.id,
        "word": record.word,
        "definition": record.definition,
        "translation": record.translation,
        "pos": record.pos,
        "exchange": record.exchange,
        "tag": record.tag,
    }
    encoded = json.dumps(data, ensure_ascii=False, sort_keys=True).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _file_fingerprint(path: Path) -> str:
    return "sha256:" + sha256_file(path)


def ecdict_record_coverage(
    record: ECDICTRecord,
    entry: DictionaryEntry,
) -> dict[str, Any]:
    source_counts = {
        "definitions": len(_split_lines(record.definition)),
        "translations": len(_split_lines(record.translation)),
        "forms": sum(
            len(values) for values in _parse_exchange(record.exchange).values()
        ),
        "pronunciations": 1 if record.phonetic else 0,
        "tags": len(_split_tokens(record.tag)),
    }
    entry_counts = {
        "definitions": len(entry.definitions),
        "translations": len(entry.translations),
        "forms": len(entry.forms),
        "pronunciations": len(entry.pronunciations),
        "tags": len(entry.tags),
    }
    metrics = []
    for name, source_count in source_counts.items():
        entry_count = entry_counts.get(name, 0)
        metrics.append(
            {
                "name": name,
                "source_count": source_count,
                "entry_count": entry_count,
                "threshold": 1.0,
                "passed": entry_count >= source_count,
            }
        )
    return {
        "source_id": entry.source_id,
        "word": record.word,
        "source_kind": "sqlite",
        "metrics": metrics,
        "exclusions": {},
    }
