"""Verify entry.v2 bytes, source/language identity, resources, coverage and lookups."""

from __future__ import annotations

import argparse
import asyncio
import json
import hashlib
import sqlite3
import time
from pathlib import Path

from noquitlingo_dictionary.artifacts.registry import DictionarySourceRegistry
from noquitlingo_dictionary.artifacts.validation import HTML_SEMANTIC_SUPPLEMENT_KEY

try:
    from scripts.validate_dictionary_artifact import (
        _entry_resource_refs,
        _resource_path_from_url,
    )
except ModuleNotFoundError:
    from validate_dictionary_artifact import (
        _entry_resource_refs,
        _resource_path_from_url,
    )
from noquitlingo_dictionary.schemas.artifact import DictionaryArtifactManifest
from noquitlingo_dictionary.schemas.entry import DictionaryEntry, ENTRY_SCHEMA_VERSION


def verify_source(path: Path, *, lean: bool) -> dict:
    raw_manifest = json.loads((path / "manifest.json").read_text("utf-8"))
    if (raw_manifest.get("metadata") or {}).get(
        "entry_schema_version"
    ) != ENTRY_SCHEMA_VERSION:
        raise ValueError("unsupported manifest entry schema")
    manifest = DictionaryArtifactManifest.model_validate(raw_manifest)
    started = time.perf_counter()
    report = {
        "source_id": manifest.source_id,
        "errors": [],
        "materialized_entries": 0,
        "translation_counts": {},
        "coverage_metrics": 0,
        "resource_references": 0,
    }

    def fail(message):
        if len(report["errors"]) < 100:
            report["errors"].append(message)
        report["error_count"] = report.get("error_count", 0) + 1

    with sqlite3.connect(
        f"file:{(path / manifest.artifact_file).as_posix()}?mode=ro", uri=True
    ) as conn:
        if conn.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            fail("SQLite integrity check")
        if conn.execute("PRAGMA foreign_key_check").fetchone():
            fail("SQLite foreign keys")
        errors = conn.execute("SELECT count(*) FROM import_errors").fetchone()[0]
        if errors:
            fail(f"import_errors: {errors}")
        entries = conn.execute("SELECT count(*) FROM entries").fetchone()[0]
        if entries != manifest.entry_count:
            fail(f"entry count mismatch: {entries} != {manifest.entry_count}")
        resources = {r[0] for r in conn.execute("SELECT path FROM resources")}
        for word, raw, size, schema, coverage in conn.execute(
            "SELECT e.word,m.payload_json,m.payload_size_bytes,m.schema_version,m.coverage_json FROM entries e JOIN materialized_entries m ON m.entry_id=e.id ORDER BY e.id"
        ):
            report["materialized_entries"] += 1
            try:
                if schema != ENTRY_SCHEMA_VERSION:
                    raise ValueError(f"unsupported schema: {schema}")
                payload = raw if isinstance(raw, bytes) else raw.encode()
                if len(payload) != size:
                    raise ValueError("payload byte size mismatch")
                entry = DictionaryEntry.model_validate_json(payload)
                if entry.source_id != manifest.source_id or entry.word != word:
                    raise ValueError("source/word identity mismatch")
                data = json.loads(payload)

                def translations(value):
                    if isinstance(value, dict):
                        for key, items in value.items():
                            if key == "metadata":
                                continue
                            if key.endswith("translations") and isinstance(items, list):
                                for item in items:
                                    language = item["language"]
                                    if language not in manifest.translation_languages:
                                        raise ValueError(
                                            f"translation outside package languages: {language}"
                                        )
                                    report["translation_counts"][language] = (
                                        report["translation_counts"].get(language, 0)
                                        + 1
                                    )
                            else:
                                translations(items)
                    elif isinstance(value, list):
                        for item in value:
                            translations(item)

                translations(data)
                refs = set(_entry_resource_refs(data))
                report["resource_references"] += len(refs)
                missing = refs - resources
                if missing:
                    raise ValueError(f"missing resources: {sorted(missing)[:3]}")
                if not lean:
                    if not coverage:
                        raise ValueError("missing audit coverage")
                    for metric in json.loads(coverage).get("metrics", []):
                        report["coverage_metrics"] += 1
                        if not metric["passed"]:
                            raise ValueError(f"coverage failed: {metric['name']}")
            except Exception as exc:
                fail(f"{word}: {exc}")
        if conn.execute(
            "SELECT count(*) FROM materialized_entries m LEFT JOIN entries e ON e.id=m.entry_id WHERE e.id IS NULL"
        ).fetchone()[0]:
            fail("orphan payload")
        if conn.execute(
            "SELECT count(*) FROM entries e LEFT JOIN materialized_entries m ON m.entry_id=e.id WHERE e.redirect_to IS NULL AND m.entry_id IS NULL"
        ).fetchone()[0]:
            fail("missing materialized payload")
    report.update(
        entry_count=entries,
        resource_count=len(resources),
        elapsed_seconds=time.perf_counter() - started,
        passed=not report.get("error_count", 0),
        size_bytes=(path / manifest.artifact_file).stat().st_size,
    )
    return report


def compare_export(audit: Path, runtime: Path) -> dict:
    """Compare every formal field, allowing only audit supplement and resource URL changes."""

    def canonical(raw):
        entry = json.loads(raw)
        metadata = entry.get("metadata", {})
        metadata.pop(HTML_SEMANTIC_SUPPLEMENT_KEY, None)
        if not metadata:
            entry.pop("metadata", None)

        def normalize(value):
            if isinstance(value, dict):
                api_url = value.get("api_url")
                resource_path = (
                    _resource_path_from_url(api_url)
                    if isinstance(api_url, str)
                    else None
                )
                if resource_path:
                    value["api_url"] = "packaged:" + resource_path
                for key, item in value.items():
                    if key != "metadata":
                        normalize(item)
            elif isinstance(value, list):
                for item in value:
                    normalize(item)

        normalize(entry)
        return json.dumps(
            entry, ensure_ascii=False, sort_keys=True, separators=(",", ":")
        ).encode()

    digest = hashlib.sha256()
    count = 0
    with (
        sqlite3.connect(
            f"file:{(audit / 'dictionary.db').as_posix()}?mode=ro", uri=True
        ) as original,
        sqlite3.connect(
            f"file:{(runtime / 'dictionary.db').as_posix()}?mode=ro", uri=True
        ) as exported,
    ):
        audit_rows = original.execute(
            "SELECT entry_id,payload_json FROM materialized_entries ORDER BY entry_id"
        )
        runtime_rows = exported.execute(
            "SELECT entry_id,payload_json FROM materialized_entries ORDER BY entry_id"
        )
        for row in audit_rows:
            other = runtime_rows.fetchone()
            expected = canonical(row[1])
            if other is None or row[0] != other[0] or expected != canonical(other[1]):
                raise ValueError(
                    f"formal content changed during runtime export: {audit.name}/{row[0]}"
                )
            digest.update(expected)
            count += 1
        if runtime_rows.fetchone() is not None:
            raise ValueError("unexpected extra runtime payload")
    return {
        "passed": True,
        "compared_payloads": count,
        "semantic_sha256": digest.hexdigest(),
    }


async def lookups(root: Path, words: list[str]) -> dict:
    registry = DictionarySourceRegistry(root)
    sources = (await registry.list_sources()).items
    result = {}
    for source in sources:
        if source.status != "ready":
            raise ValueError(f"source not ready: {source.source_id}")
        timings = []
        for word in [*words, "nonexistentwordzz_dictionary_entry_v2"]:
            start = time.perf_counter()
            ordinary = await registry.lookup(source.source_id, word)
            fast = json.loads(
                await registry.lookup_response_json_bytes(source.source_id, word)
            )
            if ordinary.found != fast["found"]:
                raise ValueError("lookup paths disagree")
            if ordinary.found:
                if ordinary.entry.model_dump(
                    mode="json"
                ) != DictionaryEntry.model_validate(fast["entry"]).model_dump(
                    mode="json"
                ):
                    raise ValueError("lookup content disagrees")
            if word.startswith("nonexistentwordzz") and ordinary.found:
                raise ValueError("unexpected missing-word hit")
            timings.append(time.perf_counter() - start)
        result[source.source_id] = {"words": len(timings), "max_seconds": max(timings)}
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--words-file", type=Path)
    parser.add_argument("--lean", action="store_true")
    args = parser.parse_args()
    paths = sorted(args.root.rglob("manifest.json"))
    if not paths:
        raise ValueError("no dictionary manifests")
    sources = [verify_source(p.parent, lean=args.lean) for p in paths]
    words = (
        args.words_file.read_text("utf-8").splitlines()[:50]
        if args.words_file
        else ["apple", "bank", "run", "a"]
    )
    result = {
        "passed": all(s["passed"] for s in sources),
        "sources": sources,
        "lookups": asyncio.run(lookups(args.root, words)),
    }
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(
        json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(
        json.dumps(
            {"passed": result["passed"], "source_count": len(sources)},
            ensure_ascii=True,
        )
    )
    return 0 if result["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
