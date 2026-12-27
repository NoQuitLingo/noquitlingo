from __future__ import annotations

import asyncio
import json
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

from noquitlingo_dictionary.artifacts import (
    DictionarySourceCapabilityError,
    DictionarySourceNotFoundError,
    DictionarySourceRegistry,
    parse_source_concurrency_limits,
)
from noquitlingo_dictionary.artifacts.reader import DictionaryArtifactReader
from noquitlingo_dictionary.artifacts.schema import initialize_artifact_schema
from noquitlingo_dictionary.artifacts.serialization import dump_entry_payload_json
from noquitlingo_dictionary.compilers.html_artifact import (
    HtmlArtifactCompiler,
    HtmlDictionaryRecord,
    HtmlDictionaryResource,
)
from noquitlingo_dictionary.schemas.artifact import (
    DictionaryArtifactManifest,
    DictionaryLookupResponse,
    DictionaryRuntimeStatus,
    DictionarySourceSummary,
    validate_source_id,
)
from noquitlingo_dictionary.schemas.entry import DictionaryEntry


def _write_fixture_artifact(root: Path, source_id: str = "free_ecdict") -> Path:
    source_dir = root / source_id
    source_dir.mkdir(parents=True)
    manifest = {
        "source_id": source_id,
        "display_name": "Fixture ECDICT",
        "kind": "free",
        "format": "fixture",
        "artifact_version": 1,
        "artifact_file": "dictionary.db",
        "compiler_version": "test",
        "parser_version": "test",
        "entry_count": 1,
        "capabilities": ["entry"],
        "metadata": {"entry_schema_version": "entry.v2"},
        "license": {"name": "Fixture", "redistributable": True},
    }
    (source_dir / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

    entry_payload = {
        "source_id": source_id,
        "word": "run",
        "headword": "run",
        "pronunciations": [{"value": "run", "region": "us"}],
        "forms": [{"form": "ran", "label": "past tense"}],
        "senses": [
            {
                "index": 1,
                "part_of_speech": "verb",
                "definitions": [{"text": "to move quickly on foot"}],
                "examples": [{"text": "I run every morning."}],
                "collocations": [{"phrase": "run fast", "type": "collocation"}],
            }
        ],
        "phrases": [
            {
                "phrase": "run into",
                "type": "phrasal_verb",
                "definitions": [{"text": "to meet unexpectedly"}],
            }
        ],
        "related_terms": [{"term": "jog", "relation": "related"}],
    }
    payload_json = json.dumps(entry_payload).encode("utf-8")
    coverage = {
        "source_id": source_id,
        "word": "run",
        "metrics": [
            {
                "name": "definitions",
                "source_count": 1,
                "entry_count": 1,
                "threshold": 1.0,
                "passed": True,
            }
        ],
    }

    conn = sqlite3.connect(source_dir / "dictionary.db")
    initialize_artifact_schema(conn)
    conn.execute(
        """
        INSERT INTO entries
        (id, word, word_lower, entry_key, redirect_to, source_record_hash, source_ref)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (1, "run", "run", "run", None, "hash-run", "fixture:run"),
    )
    conn.execute(
        "INSERT INTO lookup_keys (key, key_lower, entry_id, relation) VALUES (?, ?, ?, ?)",
        ("run", "run", 1, "exact"),
    )
    conn.execute(
        "INSERT INTO lookup_keys (key, key_lower, entry_id, relation) VALUES (?, ?, ?, ?)",
        ("running", "running", 1, "alias"),
    )
    conn.execute(
        """
        INSERT INTO materialized_entries
        (entry_id, payload_json, payload_size_bytes, schema_version, compiler_version,
         source_record_hash, coverage_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            1,
            payload_json,
            len(payload_json),
            "entry.v2",
            "test",
            "hash-run",
            json.dumps(coverage),
            datetime.now(timezone.utc).isoformat(),
        ),
    )
    conn.commit()
    conn.close()
    return source_dir


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("method", "argument"),
    [
        ("lookup", "run"),
        ("lookup_response_json_bytes", "run"),
        ("lookup_html", "run"),
        ("lookup_resource", "audio/run.mp3"),
    ],
)
async def test_artifact_reads_never_create_a_missing_database(
    tmp_path, method, argument
):
    source_dir = _write_fixture_artifact(tmp_path)
    manifest = DictionaryArtifactManifest.model_validate_json(
        (source_dir / "manifest.json").read_text(encoding="utf-8")
    )
    missing = source_dir / "missing.db"
    reader = DictionaryArtifactReader(manifest, missing)

    with pytest.raises(sqlite3.OperationalError):
        await getattr(reader, method)(argument)

    assert not missing.exists(), "A runtime dictionary read must not create an artifact"


@pytest.mark.asyncio
async def test_read_only_artifact_uri_preserves_spaces_unicode_and_uri_delimiters(
    tmp_path,
):
    source_dir = _write_fixture_artifact(tmp_path)
    manifest = DictionaryArtifactManifest.model_validate_json(
        (source_dir / "manifest.json").read_text(encoding="utf-8")
    )
    # Both paths belong to this fixture; this never moves a registered artifact.
    database = source_dir / "dictionary # % & 中文.db"
    (source_dir / "dictionary.db").rename(database)
    before = database.read_bytes()
    reader = DictionaryArtifactReader(manifest, database)

    assert (await reader.lookup("run")).found is True
    payload = json.loads(await reader.lookup_response_json_bytes("running"))
    assert payload["found"] is True
    assert payload["entry"]["headword"] == "run"
    assert database.read_bytes() == before


def _write_cross_reference_fixture_artifact(root: Path) -> Path:
    source_id = "local_collins"
    subject_entry = DictionaryEntry(
        source_id=source_id,
        word="subject",
        headword="subject",
        senses=[
            {
                "index": 13,
                "part_of_speech": "PREP-PHRASE",
                "definitions": [
                    {
                        "text": "If an event will take place subject to a condition, it will take place only if that thing happens."
                    }
                ],
                "examples": [
                    {"text": "They agreed to a summit, subject to certain conditions."}
                ],
            }
        ],
    )
    subject_to_entry = DictionaryEntry(
        source_id=source_id,
        word="subject to",
        headword="subject to",
        links=[
            {
                "type": "cross_reference",
                "label": "subject",
                "target": "subject",
                "href": "entry://subject#subject_13",
                "relation": "cross_reference",
                "source_text": "subject",
            }
        ],
    )

    return _write_structured_fixture_artifact(root, subject_entry, subject_to_entry)


def _write_structured_fixture_artifact(root: Path, *entries: DictionaryEntry) -> Path:
    source_id = entries[0].source_id
    source_dir = root / source_id
    source_dir.mkdir(parents=True)
    manifest = {
        "source_id": source_id,
        "display_name": "Local Collins",
        "kind": "local",
        "format": "fixture",
        "artifact_version": 1,
        "artifact_file": "dictionary.db",
        "compiler_version": "test",
        "parser_version": "test",
        "entry_count": len(entries),
        "capabilities": ["entry"],
        "metadata": {"entry_schema_version": "entry.v2"},
        "license": {"name": "Fixture", "redistributable": False},
    }
    (source_dir / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

    conn = sqlite3.connect(source_dir / "dictionary.db")
    initialize_artifact_schema(conn)
    for entry_id, entry in enumerate(entries, start=1):
        word = entry.word
        payload_json = dump_entry_payload_json(entry)
        conn.execute(
            """
            INSERT INTO entries
            (id, word, word_lower, entry_key, redirect_to, source_record_hash, source_ref)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (entry_id, word, word.lower(), word, None, f"hash-{entry_id}", word),
        )
        conn.execute(
            "INSERT INTO lookup_keys (key, key_lower, entry_id, relation) VALUES (?, ?, ?, ?)",
            (word, word.lower(), entry_id, "exact"),
        )
        conn.execute(
            """
            INSERT INTO materialized_entries
            (entry_id, payload_json, payload_size_bytes, schema_version, compiler_version,
             source_record_hash, coverage_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                entry_id,
                payload_json,
                len(payload_json),
                "entry.v2",
                "test",
                f"hash-{entry_id}",
                None,
                datetime.now(timezone.utc).isoformat(),
            ),
        )
    conn.commit()
    conn.close()
    return source_dir


def test_dictionary_artifact_manifest_validates_source_id() -> None:
    manifest = DictionaryArtifactManifest(
        source_id="free_ecdict",
        display_name="ECDICT",
        kind="free",
        format="fixture",
    )

    assert manifest.source_id == "free_ecdict"
    with pytest.raises(ValueError):
        validate_source_id("../bad")


def test_parse_source_concurrency_limits() -> None:
    assert parse_source_concurrency_limits(
        "free_ecdict=2, free_wiktextract_en=8, local_fixture=0"
    ) == {
        "free_ecdict": 2,
        "free_wiktextract_en": 8,
    }
    with pytest.raises(ValueError):
        parse_source_concurrency_limits("free_ecdict")
    with pytest.raises(ValueError):
        parse_source_concurrency_limits("../bad=1")


def test_dictionary_entry_payload_serialization_prunes_defaults_and_preserves_metadata() -> (
    None
):
    entry = DictionaryEntry(
        source_id="free_fixture",
        word="run",
        headword="run",
        definitions=[{"text": "to move quickly"}],
        metadata={
            "empty_list": [],
            "empty_dict": {},
            "none_value": None,
            "nested": {"keep_false": False, "drop_empty": []},
            "zero": 0,
        },
    )

    payload = dump_entry_payload_json(entry)
    data = json.loads(payload)
    round_trip = DictionaryEntry.model_validate(data)

    assert "pronunciations" not in data
    assert "senses" not in data
    assert data["metadata"] == entry.metadata
    assert round_trip.metadata == entry.metadata
    assert round_trip.pronunciations == []
    assert round_trip.senses == []


@pytest.mark.asyncio
async def test_dictionary_artifact_reader_lookup_hit_alias_and_miss(tmp_path: Path):
    source_dir = _write_fixture_artifact(tmp_path)
    manifest = DictionaryArtifactManifest.model_validate_json(
        (source_dir / "manifest.json").read_text(encoding="utf-8")
    )
    reader = DictionaryArtifactReader(manifest, source_dir / "dictionary.db")

    hit = await reader.lookup("run")
    alias = await reader.lookup("running")
    miss = await reader.lookup("missing")

    assert hit.found is True
    assert hit.entry is not None
    assert hit.entry.headword == "run"
    assert hit.payload_size_bytes and hit.payload_size_bytes > 0
    assert hit.coverage is not None
    assert alias.found is True
    assert alias.entry is not None
    assert alias.entry.word == "run"
    assert miss.found is False
    assert miss.entry is None


@pytest.mark.asyncio
async def test_dictionary_artifact_reader_fast_json_lookup_skips_entry_validation(
    tmp_path: Path, monkeypatch
):
    source_dir = _write_fixture_artifact(tmp_path)
    manifest = DictionaryArtifactManifest.model_validate_json(
        (source_dir / "manifest.json").read_text(encoding="utf-8")
    )
    reader = DictionaryArtifactReader(manifest, source_dir / "dictionary.db")

    def _fail_model_validate(*_args, **_kwargs):
        raise AssertionError("fast JSON lookup should not parse DictionaryEntry")

    monkeypatch.setattr(DictionaryEntry, "model_validate", _fail_model_validate)

    payload = await reader.lookup_response_json_bytes("running")
    data = json.loads(payload)

    assert data["source_id"] == "free_ecdict"
    assert data["word"] == "running"
    assert data["found"] is True
    assert data["entry"]["headword"] == "run"
    assert data["source_record_hash"] == "hash-run"
    assert data["payload_size_bytes"] > 0
    assert data["coverage"]["metrics"][0]["name"] == "definitions"


@pytest.mark.asyncio
async def test_dictionary_source_registry_loads_manifest_and_looks_up(tmp_path: Path):
    _write_fixture_artifact(tmp_path)
    registry = DictionarySourceRegistry(tmp_path)

    sources = await registry.list_sources()
    detail = await registry.get_source("free_ecdict")
    lookup = await registry.lookup("free_ecdict", "run")

    assert [item.source_id for item in sources.items] == ["free_ecdict"]
    assert detail.status == "ready"
    assert detail.capabilities == ["entry"]
    assert lookup.found is True
    assert lookup.entry is not None
    assert lookup.entry.senses[0].definitions[0].text == "to move quickly on foot"


@pytest.mark.asyncio
async def test_dictionary_language_checks_precede_cached_hits(tmp_path: Path):
    manifest_path = _write_fixture_artifact(tmp_path) / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest.update(entry_languages=["zh"], translation_languages=["zh"])
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    registry = DictionarySourceRegistry(tmp_path)
    sources = await registry.list_sources()
    assert sources.for_language("zh").items == []
    assert sources.for_language("en").items[0].entry_languages == ["zh"]
    for lookup in (registry.lookup, registry.lookup_response_json_bytes):
        assert await lookup("free_ecdict", "run", learning_language="en")
        with pytest.raises(DictionarySourceNotFoundError):
            await lookup("free_ecdict", "run", learning_language="zh")


@pytest.mark.asyncio
async def test_dictionary_source_registry_offloads_manifest_discovery(
    tmp_path: Path, monkeypatch
):
    _write_fixture_artifact(tmp_path)
    registry = DictionarySourceRegistry(tmp_path)
    event_loop_thread = threading.get_ident()
    original = registry._discover_manifest_paths
    discovery_threads: list[int] = []

    def _discover_manifest_paths():
        discovery_threads.append(threading.get_ident())
        return original()

    monkeypatch.setattr(registry, "_discover_manifest_paths", _discover_manifest_paths)

    await registry.load()

    assert discovery_threads
    assert all(thread_id != event_loop_thread for thread_id in discovery_threads)


@pytest.mark.asyncio
async def test_dictionary_artifact_reader_offloads_entry_validation(
    tmp_path: Path, monkeypatch
):
    source_dir = _write_fixture_artifact(tmp_path)
    manifest = DictionaryArtifactManifest.model_validate_json(
        (source_dir / "manifest.json").read_text(encoding="utf-8")
    )
    reader = DictionaryArtifactReader(manifest, source_dir / "dictionary.db")
    event_loop_thread = threading.get_ident()
    original = reader._decode_entry_and_coverage
    validation_threads: list[int] = []

    def _decode_entry_and_coverage(payload_json, coverage_json):
        validation_threads.append(threading.get_ident())
        return original(payload_json, coverage_json)

    monkeypatch.setattr(
        reader,
        "_decode_entry_and_coverage",
        _decode_entry_and_coverage,
    )

    result = await reader.lookup("run")

    assert result.found is True
    assert validation_threads
    assert all(thread_id != event_loop_thread for thread_id in validation_threads)


@pytest.mark.asyncio
async def test_dictionary_source_registry_resolves_empty_cross_reference_to_target_sense(
    tmp_path: Path,
):
    _write_cross_reference_fixture_artifact(tmp_path)
    registry = DictionarySourceRegistry(tmp_path)

    lookup = await registry.lookup("local_collins", "subject to")

    assert lookup.found is True
    assert lookup.entry is not None
    assert lookup.entry.word == "subject to"
    assert lookup.entry.headword == "subject to"
    assert len(lookup.entry.senses) == 1
    assert lookup.entry.senses[0].index == 13
    assert (
        lookup.entry.senses[0]
        .definitions[0]
        .text.startswith("If an event will take place subject to a condition")
    )
    assert lookup.entry.links[0].href == "entry://subject#subject_13"


@pytest.mark.asyncio
async def test_dictionary_source_registry_fast_json_resolves_empty_cross_reference(
    tmp_path: Path,
):
    _write_cross_reference_fixture_artifact(tmp_path)
    registry = DictionarySourceRegistry(tmp_path)

    payload = await registry.lookup_response_json_bytes("local_collins", "subject to")
    lookup = json.loads(payload)

    assert lookup["found"] is True
    assert lookup["entry"]["word"] == "subject to"
    assert lookup["entry"]["senses"][0]["index"] == 13
    assert lookup["entry"]["senses"][0]["definitions"][0]["text"].startswith(
        "If an event will take place subject to a condition"
    )


def _cross_reference_entry(word: str, *targets: str) -> DictionaryEntry:
    return DictionaryEntry(
        source_id="local_collins",
        word=word,
        headword=word,
        links=[
            {"type": "cross_reference", "target": target, "href": f"entry://{target}"}
            for target in targets
        ],
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["lookup", "lookup_response_json_bytes"])
async def test_dictionary_source_registry_resolves_multiple_cross_references(
    tmp_path: Path, method: str
):
    source_id = "local_collins"
    _write_structured_fixture_artifact(
        tmp_path,
        _cross_reference_entry("chiseled", "chisel", "chiselled"),
        DictionaryEntry(
            source_id=source_id,
            word="chisel",
            headword="chisel",
            senses=[
                {
                    "index": 1,
                    "part_of_speech": "verb",
                    "definitions": [{"text": "To shape something with a chisel."}],
                }
            ],
        ),
        DictionaryEntry(
            source_id=source_id,
            word="chiselled",
            headword="chiselled",
            senses=[
                {
                    "index": 1,
                    "part_of_speech": "adjective",
                    "definitions": [{"text": "Having sharply defined features."}],
                }
            ],
        ),
    )
    registry = DictionarySourceRegistry(tmp_path)
    lookup = getattr(registry, method)
    responses = await asyncio.gather(
        lookup(source_id, "chiseled"), lookup(source_id, "chiseled")
    )
    for response in responses:
        result = (
            DictionaryLookupResponse.model_validate_json(response)
            if isinstance(response, bytes)
            else response
        )
        assert result.found and result.entry is not None
        assert result.entry.headword == "chiseled"
        assert [
            (s.index, s.part_of_speech, s.definitions[0].text)
            for s in result.entry.senses
        ] == [
            (1, "verb", "To shape something with a chisel."),
            (2, "adjective", "Having sharply defined features."),
        ]
        assert [link.target for link in result.entry.links] == ["chisel", "chiselled"]


@pytest.mark.asyncio
async def test_dictionary_source_registry_skips_cyclic_cross_references(tmp_path: Path):
    _write_structured_fixture_artifact(
        tmp_path,
        _cross_reference_entry("alias", "loop-a", "target"),
        _cross_reference_entry("loop-a", "loop-b"),
        _cross_reference_entry("loop-b", "loop-a"),
        DictionaryEntry(
            source_id="local_collins",
            word="target",
            headword="target",
            senses=[{"definitions": [{"text": "A reachable definition."}]}],
        ),
    )
    registry = DictionarySourceRegistry(tmp_path, source_concurrency_limit=1)

    result = await asyncio.wait_for(
        registry.lookup("local_collins", "alias"), timeout=5
    )

    assert result.entry is not None
    assert [definition.text for definition in result.entry.definitions] == [
        "A reachable definition."
    ]


@pytest.mark.asyncio
async def test_dictionary_source_registry_loads_child_registry_bundles(
    tmp_path: Path,
):
    _write_fixture_artifact(tmp_path, source_id="free_ecdict")
    bundle_root = tmp_path / "public-free"
    _write_fixture_artifact(bundle_root, source_id="free_wiktextract_en")
    (bundle_root / "registry.json").write_text(
        json.dumps(
            {
                "sources": [
                    {
                        "source_id": "free_wiktextract_en",
                        "manifest_path": "free_wiktextract_en/manifest.json",
                    }
                ]
            }
        ),
        encoding="utf-8",
    )

    registry = DictionarySourceRegistry(tmp_path)
    sources = await registry.list_sources()

    assert [item.source_id for item in sources.items] == [
        "free_ecdict",
        "free_wiktextract_en",
    ]


@pytest.mark.asyncio
async def test_artifact_query_service_looks_up_standard_source_responses(
    tmp_path: Path,
):
    from noquitlingo_dictionary.runtime.artifact_query import (
        ArtifactDictionaryQueryService,
    )

    _write_fixture_artifact(tmp_path, source_id="local_collins")
    _write_fixture_artifact(tmp_path, source_id="local_ldoce")
    service = ArtifactDictionaryQueryService(
        registry=DictionarySourceRegistry(tmp_path),
    )

    collins = await service.lookup_source("local_collins", "run")
    ldoce = await service.lookup_source("local_ldoce", "run")
    both = await service.lookup_sources("run", ["local_collins", "local_ldoce"])

    assert await service.is_ready() is True
    assert collins.found is True
    assert collins.entry is not None
    assert collins.entry.senses[0].definitions[0].text == "to move quickly on foot"
    assert ldoce.found is True
    assert ldoce.entry is not None
    assert ldoce.entry.senses[0].definitions[0].text == "to move quickly on foot"
    assert [result.source_id for result in both] == ["local_collins", "local_ldoce"]


@pytest.mark.asyncio
async def test_dictionary_source_registry_limits_uncached_work_per_source(
    tmp_path: Path, monkeypatch
):
    _write_fixture_artifact(tmp_path, source_id="free_ecdict")
    _write_fixture_artifact(tmp_path, source_id="free_other")
    original = DictionaryArtifactReader.lookup_response_json_bytes
    active_by_source = {"free_ecdict": 0, "free_other": 0}
    max_by_source = {"free_ecdict": 0, "free_other": 0}
    max_global = 0
    lock = asyncio.Lock()

    async def _slow_lookup(self, word: str):
        nonlocal max_global
        source_id = self.manifest.source_id
        async with lock:
            active_by_source[source_id] += 1
            max_by_source[source_id] = max(
                max_by_source[source_id],
                active_by_source[source_id],
            )
            max_global = max(max_global, sum(active_by_source.values()))
        try:
            await asyncio.sleep(0.05)
            return await original(self, word)
        finally:
            async with lock:
                active_by_source[source_id] -= 1

    monkeypatch.setattr(
        DictionaryArtifactReader,
        "lookup_response_json_bytes",
        _slow_lookup,
    )
    registry = DictionarySourceRegistry(tmp_path, source_concurrency_limit=1)

    await asyncio.gather(
        registry.lookup_response_json_bytes("free_ecdict", "run"),
        registry.lookup_response_json_bytes("free_ecdict", "missing"),
        registry.lookup_response_json_bytes("free_other", "run"),
        registry.lookup_response_json_bytes("free_other", "missing"),
    )

    assert max_by_source == {"free_ecdict": 1, "free_other": 1}
    assert max_global >= 2


@pytest.mark.asyncio
async def test_dictionary_source_registry_warmup_entry_cache(
    tmp_path: Path, monkeypatch
):
    _write_fixture_artifact(tmp_path, source_id="free_ecdict")
    HtmlArtifactCompiler(
        records=[HtmlDictionaryRecord(word="run", html="<span>run</span>")],
        output_root=tmp_path,
        source_id="local_html",
        display_name="Local HTML",
    ).compile()
    registry = DictionarySourceRegistry(tmp_path)

    report = await registry.warmup_entry_cache(
        ["run", "RUN", "missing", ""],
        concurrency=2,
    )

    assert report["requested_word_count"] == 2
    assert report["source_count"] == 1
    assert report["attempt_count"] == 2
    assert report["warmed_count"] == 2
    assert report["found_count"] == 1
    assert report["miss_count"] == 1
    assert list(report["sources"]) == ["free_ecdict"]

    async def _fail_lookup(*_args, **_kwargs):
        raise AssertionError("warm cache should satisfy this lookup")

    monkeypatch.setattr(
        DictionaryArtifactReader,
        "lookup_response_json_bytes",
        _fail_lookup,
    )
    warmed = json.loads(await registry.lookup_response_json_bytes("free_ecdict", "run"))

    assert warmed["found"] is True
    assert warmed["entry"]["headword"] == "run"


@pytest.mark.asyncio
async def test_dictionary_source_registry_marks_missing_artifact(tmp_path: Path):
    source_dir = tmp_path / "free_missing"
    source_dir.mkdir()
    (source_dir / "manifest.json").write_text(
        json.dumps(
            {
                "source_id": "free_missing",
                "display_name": "Missing",
                "kind": "free",
                "format": "fixture",
                "artifact_file": "dictionary.db",
                "capabilities": ["entry"],
                "metadata": {"entry_schema_version": "entry.v2"},
            }
        ),
        encoding="utf-8",
    )
    registry = DictionarySourceRegistry(tmp_path)

    sources = await registry.list_sources()
    lookup = await registry.lookup("free_missing", "run")

    assert sources.items[0].status == "missing"
    assert lookup.found is False


@pytest.mark.asyncio
async def test_html_artifact_compiler_writes_local_html_capability(tmp_path: Path):
    result = HtmlArtifactCompiler(
        records=[
            HtmlDictionaryRecord(
                word="run",
                html="""
                <html><body>
                  <span class="def">to move quickly</span>
                  <span class="example">I run every day.</span>
                  <a href="entry://running">running</a>
                </body></html>
                """,
                source_ref="fixture:run",
            )
        ],
        resources=[
            HtmlDictionaryResource(
                path=b"\\audio\\run.mp3",
                content=b"fixture-audio",
                media_type="audio/mpeg",
            ),
            HtmlDictionaryResource(
                path=".DS_Store",
                content=b"metadata",
            ),
        ],
        output_root=tmp_path,
        source_id="local_fixture",
        display_name="Local Fixture",
        source_format="mdx-html",
    ).compile()

    registry = DictionarySourceRegistry(tmp_path)
    sources = await registry.list_sources()
    entry_lookup = await registry.lookup("local_fixture", "run")
    html_lookup = await registry.lookup_html("local_fixture", "run")
    html_miss = await registry.lookup_html("local_fixture", "missing")
    resource_lookup = await registry.lookup_resource(
        "local_fixture", "\\audio\\run.mp3"
    )
    hidden_resource = await registry.lookup_resource("local_fixture", ".DS_Store")
    resource_miss = await registry.lookup_resource("local_fixture", "audio/missing.mp3")

    assert result.entry_count == 1
    assert result.resource_count == 1
    assert sources.items[0].capabilities == ["html"]
    assert entry_lookup.found is False
    assert html_lookup.found is True
    assert html_lookup.html is not None
    assert "to move quickly" in html_lookup.html
    assert html_lookup.coverage is not None
    assert all(metric["passed"] for metric in html_lookup.coverage["metrics"])
    assert html_miss.found is False
    assert resource_lookup.found is True
    assert resource_lookup.path == "audio/run.mp3"
    assert resource_lookup.media_type == "audio/mpeg"
    assert resource_lookup.content == b"fixture-audio"
    assert resource_lookup.content_size_bytes == len(b"fixture-audio")
    assert hidden_resource.found is False
    assert resource_miss.found is False
    with pytest.raises(ValueError):
        await registry.lookup_resource("local_fixture", "../audio/run.mp3")

    conn = sqlite3.connect(tmp_path / "local_fixture" / "dictionary.db")
    try:
        row = conn.execute(
            "SELECT media_type, content_hash FROM resources WHERE path = ?",
            ("audio/run.mp3",),
        ).fetchone()
    finally:
        conn.close()
    assert row is not None
    assert row[0] == "audio/mpeg"


@pytest.mark.asyncio
async def test_dictionary_source_registry_blocks_public_html_lookup(tmp_path: Path):
    HtmlArtifactCompiler(
        records=[
            HtmlDictionaryRecord(
                word="run",
                html="<span class='def'>to move quickly</span>",
            )
        ],
        output_root=tmp_path,
        source_id="free_html_fixture",
        display_name="Public HTML Fixture",
        kind="free",
    ).compile()

    registry = DictionarySourceRegistry(tmp_path)
    detail = await registry.get_source("free_html_fixture")

    assert detail.kind == "free"
    assert detail.capabilities == ["html"]
    with pytest.raises(DictionarySourceCapabilityError):
        await registry.lookup_html("free_html_fixture", "run")
    with pytest.raises(DictionarySourceCapabilityError):
        await registry.lookup_resource("free_html_fixture", "audio/run.mp3")


@pytest.mark.asyncio
async def test_dictionary_artifact_benchmark_report_shape(tmp_path: Path):
    from scripts.benchmark_dictionary_artifacts import run_benchmark

    _write_fixture_artifact(tmp_path)
    report = await run_benchmark(
        SimpleNamespace(
            artifact_dir=tmp_path,
            source="all",
            word=["run", "missing"],
            repeat=1,
            concurrency=2,
            cache_max_size=10,
        )
    )

    source_report = report["sources"]["free_ecdict"]
    assert report["available_sources"] == ["free_ecdict"]
    assert report["corpus_diversity"]["passed"] is False
    assert "short_simple_words" in report["corpus_diversity"]["missing_categories"]
    assert source_report["sequential"]["found_count"] == 1
    assert source_report["sequential"]["miss_count"] == 1
    assert "p99_ms" in source_report["sequential"]["summary"]
    assert source_report["concurrent_same_word"]["concurrency"] == 2
    assert source_report["semantic_summary"]["found_entry_count"] == 1
    assert source_report["semantic_summary"]["field_totals"]["definitions"] == 2
    assert source_report["semantic_summary"]["field_totals"]["examples"] == 1


@pytest.mark.asyncio
async def test_dictionary_artifact_lookup_prefers_exact_key_case(tmp_path: Path):
    source_dir = tmp_path / "free_wiktextract_en"
    source_dir.mkdir(parents=True)
    (source_dir / "manifest.json").write_text(
        json.dumps(
            {
                "source_id": "free_wiktextract_en",
                "display_name": "Wiktextract Fixture",
                "kind": "free",
                "format": "fixture",
                "artifact_version": 1,
                "artifact_file": "dictionary.db",
                "entry_count": 2,
                "capabilities": ["entry"],
                "metadata": {"entry_schema_version": "entry.v2"},
            }
        ),
        encoding="utf-8",
    )
    conn = sqlite3.connect(source_dir / "dictionary.db")
    initialize_artifact_schema(conn)
    for entry_id, word, definition in (
        (1, "boat", "small vessel"),
        (2, "BOAT", "best of all time"),
    ):
        payload = dump_entry_payload_json(
            DictionaryEntry(
                source_id="free_wiktextract_en",
                word=word,
                headword=word,
                definitions=[{"text": definition}],
            )
        )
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
                None,
                f"hash-{word}",
                f"fixture:{word}",
            ),
        )
        conn.execute(
            """
            INSERT INTO lookup_keys (key, key_lower, entry_id, relation)
            VALUES (?, ?, ?, ?)
            """,
            (word, word.lower(), entry_id, "exact"),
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
                "entry.v2",
                "test",
                f"hash-{word}",
                None,
                datetime.now(timezone.utc).isoformat(),
            ),
        )
    conn.commit()
    conn.close()

    registry = DictionarySourceRegistry(tmp_path)
    lower = await registry.lookup("free_wiktextract_en", "boat")
    upper = await registry.lookup("free_wiktextract_en", "BOAT")

    assert lower.entry is not None
    assert lower.entry.word == "boat"
    assert lower.entry.definitions[0].text == "small vessel"
    assert upper.entry is not None
    assert upper.entry.word == "BOAT"
    assert upper.entry.definitions[0].text == "best of all time"


@pytest.mark.asyncio
async def test_dictionary_artifact_benchmark_supports_html_sources(tmp_path: Path):
    from scripts.benchmark_dictionary_artifacts import run_benchmark

    HtmlArtifactCompiler(
        records=[
            HtmlDictionaryRecord(
                word="run",
                html="<span class='def'>to move quickly</span>",
            )
        ],
        output_root=tmp_path,
        source_id="local_fixture",
        display_name="Local Fixture",
    ).compile()

    report = await run_benchmark(
        SimpleNamespace(
            artifact_dir=tmp_path,
            source="all",
            word=["run", "missing"],
            repeat=1,
            concurrency=2,
            cache_max_size=10,
        )
    )

    source_report = report["sources"]["local_fixture"]
    assert report["corpus_diversity"]["passed"] is False
    assert source_report["lookup_capability"] == "html"
    assert source_report["sequential"]["found_count"] == 1
    assert source_report["sequential"]["payload_size"]["max_bytes"] > 0


@pytest.mark.asyncio
async def test_dictionary_artifact_validation_report_shape(tmp_path: Path):
    from scripts.validate_dictionary_artifact import run_validation

    _write_fixture_artifact(tmp_path)
    report = await run_validation(
        SimpleNamespace(
            artifact_dir=tmp_path,
            source="all",
            word=["run", "RUN", "missing"],
        )
    )

    words = report["sources"]["free_ecdict"]["words"]
    assert [item["word"] for item in words] == ["run", "RUN", "missing"]
    assert words[0]["coverage"]["metrics"][0]["name"] == "definitions"
    assert words[1]["found"] is True
    assert words[1]["coverage"]["metrics"][0]["name"] == "definitions"
    assert words[2]["found"] is False
    assert report["coverage_failed"] is False
    assert report["coverage_failures"] == []
    assert report["completeness_failed"] is False
    assert report["completeness_failures"] == []


@pytest.mark.asyncio
@pytest.mark.parametrize("nested", [False, True])
async def test_dictionary_artifact_validation_reports_missing_referenced_resources(
    tmp_path: Path,
    nested: bool,
):
    from scripts.validate_dictionary_artifact import run_validation

    bundle_root = tmp_path / "bundle" if nested else tmp_path
    source_dir = _write_fixture_artifact(bundle_root, source_id="local_fixture")
    if nested:
        (bundle_root / "registry.json").write_text(
            json.dumps({"sources": ["local_fixture/manifest.json"]}),
            encoding="utf-8",
        )
    manifest_path = source_dir / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["kind"] = "local"
    manifest["capabilities"] = ["entry", "assets"]
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

    db_path = source_dir / "dictionary.db"
    conn = sqlite3.connect(db_path)
    row = conn.execute(
        "SELECT payload_json FROM materialized_entries WHERE entry_id = 1"
    ).fetchone()
    payload = json.loads(
        row[0].decode("utf-8") if isinstance(row[0], bytes) else row[0]
    )
    payload["assets"] = [
        {
            "type": "image",
            "role": "illustration",
            "original_path": "img/missing.png",
            "api_url": "/api/dictionary/sources/local_fixture/assets/img/missing.png",
            "media_type": "image/png",
        }
    ]
    payload_json = json.dumps(payload).encode("utf-8")
    conn.execute(
        "UPDATE materialized_entries SET payload_json = ?, payload_size_bytes = ? WHERE entry_id = 1",
        (payload_json, len(payload_json)),
    )
    conn.commit()
    conn.close()

    report = await run_validation(
        SimpleNamespace(
            artifact_dir=tmp_path,
            source="all",
            word=["run"],
            resource_integrity_scope="all",
        )
    )

    assert report["resource_integrity_failed"] is True
    assert report["resource_integrity_failures"] == [
        {
            "source_id": "local_fixture",
            "word": "run",
            "entry_id": 1,
            "type": "missing_resource",
            "path": "img/missing.png",
            "field": "api_url",
        }
    ]


@pytest.mark.asyncio
async def test_dictionary_artifact_validation_reports_html_capability(tmp_path: Path):
    from scripts.validate_dictionary_artifact import run_validation

    HtmlArtifactCompiler(
        records=[
            HtmlDictionaryRecord(
                word="run",
                html="<span class='def'>to move quickly</span>",
            )
        ],
        output_root=tmp_path,
        source_id="local_fixture",
        display_name="Local Fixture",
    ).compile()

    report = await run_validation(
        SimpleNamespace(artifact_dir=tmp_path, source="all", word=["run", "missing"])
    )

    source = report["sources"]["local_fixture"]
    words = source["words"]
    assert source["capabilities"] == ["html"]
    assert words[0]["found"] is True
    assert words[0]["entry_found"] is None
    assert words[0]["html_found"] is True
    assert words[0]["html_coverage"]["source_kind"] == "html"
    assert words[1]["found"] is False
    assert report["completeness_failed"] is False


@pytest.mark.asyncio
async def test_dictionary_resource_validation_rejects_missing_registered_database(
    tmp_path,
):
    from scripts.validate_dictionary_artifact import run_validation

    source_dir = _write_fixture_artifact(tmp_path)
    # Owned fixture only; the manifest remains registered while its file is absent.
    (source_dir / "dictionary.db").unlink()
    report = await run_validation(
        SimpleNamespace(artifact_dir=tmp_path, source="all", word=["run"])
    )
    assert report["resource_integrity_failed"] is True
    assert report["resource_integrity_failures"] == [
        {"source_id": "free_ecdict", "type": "artifact_db_missing"}
    ]
    assert not (source_dir / "dictionary.db").exists()


def test_dictionary_artifact_validation_collects_failed_coverage() -> None:
    from scripts.validate_dictionary_artifact import collect_coverage_failures

    failures = collect_coverage_failures(
        {
            "sources": {
                "free_fixture": {
                    "words": [
                        {
                            "word": "run",
                            "coverage": {
                                "metrics": [
                                    {
                                        "name": "definitions",
                                        "source_count": 2,
                                        "entry_count": 1,
                                        "threshold": 1.0,
                                        "passed": False,
                                    }
                                ]
                            },
                        },
                        {"word": "missing", "coverage": None},
                    ]
                }
            }
        }
    )

    assert failures == [
        {
            "source_id": "free_fixture",
            "word": "run",
            "coverage": "coverage",
            "metric": "definitions",
            "source_count": 2,
            "entry_count": 1,
            "threshold": 1.0,
        }
    ]


@pytest.mark.asyncio
async def test_self_host_registry_requires_complete_root_registry(
    tmp_path: Path,
) -> None:
    (tmp_path / "orphan-artifact").mkdir()
    registry = DictionarySourceRegistry(tmp_path, require_registry=True)

    with pytest.raises(ValueError, match="registry.json is required"):
        await registry.list_sources()


@pytest.mark.asyncio
async def test_self_host_registry_accepts_an_empty_artifact_directory(
    tmp_path: Path,
) -> None:
    registry = DictionarySourceRegistry(tmp_path, require_registry=True)

    response = await registry.list_sources()

    assert response.items == []
    assert response.runtime.state == "unconfigured"


def test_dictionary_runtime_is_invalid_when_any_registered_source_is_missing() -> None:
    runtime = DictionaryRuntimeStatus.from_sources(
        [
            DictionarySourceSummary(
                source_id="free_ecdict",
                display_name="Free ECDICT",
                kind="free",
                format="sqlite",
                capabilities=["entry"],
                status="ready",
            ),
            DictionarySourceSummary(
                source_id="local_ldoce",
                display_name="Local LDOCE",
                kind="local",
                format="sqlite",
                capabilities=["entry"],
                status="missing",
            ),
        ]
    )

    assert runtime.state == "invalid"
    assert runtime.source_count == 2
    assert runtime.queryable_source_count == 1
    assert [issue.code for issue in runtime.issues] == ["dictionary_artifacts_invalid"]
