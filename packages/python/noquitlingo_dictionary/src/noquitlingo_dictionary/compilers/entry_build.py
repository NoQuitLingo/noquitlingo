from __future__ import annotations

import hashlib
import json
import sqlite3
import time
from pathlib import Path
from datetime import datetime, timezone
from typing import Any, Iterable

from noquitlingo_dictionary.artifacts.schema import initialize_artifact_schema
from noquitlingo_dictionary.artifacts.serialization import dump_entry_payload_json
from noquitlingo_dictionary.compilers.build_utils import project_entry_language
from noquitlingo_dictionary.schemas.artifact import DictionaryArtifactManifest
from noquitlingo_dictionary.schemas.entry import ENTRY_SCHEMA_VERSION, DictionaryEntry


def has_english_definition(entry: DictionaryEntry) -> bool:
    definitions = [(d, entry.language) for d in entry.definitions]
    definitions.extend(
        (d, s.language or entry.language) for s in entry.senses for d in s.definitions
    )
    return any(
        (definition.language or inherited) == "en"
        for definition, inherited in definitions
    )


class EntryArtifactWriter:
    """Write one independently usable language package, publishing its manifest last."""

    def __init__(self, root: Path, manifest: DictionaryArtifactManifest):
        self.root = Path(root)
        if (self.root / manifest.artifact_file).exists():
            raise FileExistsError(f"refusing to overwrite dictionary: {self.root}")
        self.root.mkdir(parents=True, exist_ok=True)
        self.manifest = manifest
        self.conn = sqlite3.connect(self.root / manifest.artifact_file)
        initialize_artifact_schema(self.conn)
        self.conn.execute("PRAGMA journal_mode = DELETE")
        self.conn.execute("PRAGMA synchronous = OFF")
        self.created_at = datetime.now(timezone.utc).isoformat()
        self.count = 0
        self.started = time.perf_counter()
        self.total_bytes = 0
        self.max_bytes = 0
        self.payload_sizes: list[int] = []
        self.coverage_failures = 0
        self.with_english_definition = 0
        self.source_entries_seen = 0
        self.excluded_without_definition = 0
        self.words_hash = hashlib.sha256()

    def write(self, entry: DictionaryEntry, source_hash: str, coverage: dict[str, Any]):
        if entry.source_id != self.manifest.source_id:
            raise ValueError("source identity mismatch")
        encoded = dump_entry_payload_json(entry)
        payload_size = len(encoded)
        cursor = self.conn.execute(
            "INSERT INTO entries(word,word_lower,entry_key,source_record_hash) VALUES(?,?,?,?)",
            (entry.word, entry.word.lower(), entry.headword, source_hash),
        )
        entry_id = cursor.lastrowid
        self.conn.execute(
            "INSERT INTO materialized_entries(entry_id,schema_version,payload_json,payload_size_bytes,source_record_hash,coverage_json,compiler_version,created_at) VALUES(?,?,?,?,?,?,?,?)",
            (
                entry_id,
                ENTRY_SCHEMA_VERSION,
                encoded,
                payload_size,
                source_hash,
                json.dumps(coverage, ensure_ascii=False, separators=(",", ":")),
                self.manifest.compiler_version,
                self.created_at,
            ),
        )
        keys = {(entry.word, "exact"), (entry.headword, "headword")}
        keys.update((form.form, "alias") for form in entry.forms if form.form)
        self.conn.executemany(
            "INSERT OR IGNORE INTO lookup_keys(key,key_lower,entry_id,relation) VALUES(?,?,?,?)",
            [(key, key.lower(), entry_id, relation) for key, relation in keys],
        )
        self.count += 1
        self.words_hash.update((entry.word + "\n").encode())
        self.total_bytes += payload_size
        self.max_bytes = max(self.max_bytes, payload_size)
        self.payload_sizes.append(payload_size)
        self.coverage_failures += sum(
            not metric["passed"] for metric in coverage.get("metrics", [])
        )
        self.with_english_definition += has_english_definition(entry)
        if self.count % 1000 == 0:
            self.conn.commit()
        if self.count % 10000 == 0:
            print(
                json.dumps(
                    {
                        "source_id": entry.source_id,
                        "entries": self.count,
                        "elapsed_seconds": round(time.perf_counter() - self.started, 2),
                    }
                ),
                flush=True,
            )

    def finish(self) -> DictionaryArtifactManifest:
        if self.coverage_failures:
            raise ValueError(f"source coverage failures: {self.coverage_failures}")
        self.conn.commit()
        if self.conn.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            raise ValueError("dictionary integrity check failed")
        if self.conn.execute("PRAGMA foreign_key_check").fetchone() is not None:
            raise ValueError("dictionary foreign key check failed")
        self.payload_sizes.sort()

        def percentile(q: float) -> int:
            return (
                self.payload_sizes[
                    min(int(len(self.payload_sizes) * q), len(self.payload_sizes) - 1)
                ]
                if self.payload_sizes
                else 0
            )

        stats = {
            "count": self.count,
            "elapsed_seconds": time.perf_counter() - self.started,
            "english_definition_count": self.with_english_definition,
            "source_entries_seen": self.source_entries_seen,
            "excluded_without_definition": self.excluded_without_definition,
            "payload_mean_bytes": self.total_bytes / self.count if self.count else 0,
            "payload_p95_bytes": percentile(0.95),
            "payload_p99_bytes": percentile(0.99),
            "payload_max_bytes": self.max_bytes,
            "warning_64k_count": sum(n > 65536 for n in self.payload_sizes),
            "review_256k_count": sum(n > 262144 for n in self.payload_sizes),
        }
        self.manifest = self.manifest.model_copy(
            update={
                "entry_count": self.count,
                "metadata": {
                    **self.manifest.metadata,
                    "entry_schema_version": ENTRY_SCHEMA_VERSION,
                    "build_stats": stats,
                    "lookup_key_count": self.conn.execute(
                        "SELECT count(*) FROM lookup_keys"
                    ).fetchone()[0],
                },
            }
        )
        self.conn.commit()
        self.conn.close()
        (self.root / "manifest.json").write_text(
            self.manifest.model_dump_json(indent=2), encoding="utf-8"
        )
        return self.manifest

    def close(self):
        self.conn.close()


def build_entry_artifacts(
    records: Iterable[tuple[DictionaryEntry, str, dict[str, Any]]],
    *,
    root: Path,
    manifests: list[DictionaryArtifactManifest],
) -> list[DictionaryArtifactManifest]:
    writers = [
        EntryArtifactWriter(root / manifest.source_id, manifest)
        for manifest in manifests
    ]
    try:
        for entry, source_hash, coverage in records:
            if any(not metric["passed"] for metric in coverage.get("metrics", [])):
                raise ValueError(f"source conversion coverage failed: {entry.word}")
            for writer in writers:
                writer.source_entries_seen += 1
                if writer.manifest.metadata.get(
                    "require_original_definition"
                ) and not has_english_definition(entry):
                    writer.excluded_without_definition += 1
                    continue
                # The first package is the audit representation; each variant owns
                # its originals and selected translations, never another DB's data.
                projected = project_entry_language(
                    entry,
                    source_id=writer.manifest.source_id,
                    languages=set(writer.manifest.translation_languages),
                )
                selected_coverage = {**coverage, "source_id": projected.source_id}
                if len(writers) > 1:
                    selected_coverage["metrics"] = [
                        m
                        for m in coverage.get("metrics", [])
                        if m["name"] != "translations"
                    ]
                    selected_coverage["language_projection"] = (
                        writer.manifest.translation_languages
                    )
                writer.write(projected, source_hash, selected_coverage)
        completed = []
        for writer in writers:
            writer.manifest.metadata["processed_words_sha256"] = (
                writer.words_hash.hexdigest()
            )
            completed.append(writer.finish())
        return completed
    finally:
        for writer in writers:
            writer.close()
