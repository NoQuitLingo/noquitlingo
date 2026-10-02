from __future__ import annotations

import json
import sqlite3

import pytest
from pydantic import ValidationError

from lumoralingo_dictionary.artifacts.reader import DictionaryArtifactReader
from lumoralingo_dictionary.artifacts.registry import DictionarySourceRegistry
from lumoralingo_dictionary.artifacts.runtime_export import export_runtime_artifact
from lumoralingo_dictionary.compilers.entry_build import build_entry_artifacts
from lumoralingo_dictionary.compilers.wordnet import WordNetSource
from lumoralingo_dictionary.schemas.artifact import DictionaryArtifactManifest
from lumoralingo_dictionary.schemas.entry import (
    DictionaryBody,
    DictionaryDefinition,
    DictionaryEntry,
    DictionarySense,
    DictionaryTranslation,
)


def manifest(identity: str, languages=()) -> DictionaryArtifactManifest:
    return DictionaryArtifactManifest(
        source_id=identity,
        display_name=identity,
        kind="free",
        format="fixture",
        compiler_version="test.v2",
        translation_languages=list(languages),
    )


def test_translation_requires_language_and_rejects_legacy_content():
    assert DictionaryTranslation(text="  苹果 ", language="zh-hans").model_dump() == {
        "text": "苹果",
        "language": "zh-Hans",
    }
    for value in [
        {"text": "apple"},
        {"text": " ", "language": "en"},
        {"text": "x", "language": "Old English"},
    ]:
        with pytest.raises(ValidationError):
            DictionaryTranslation.model_validate(value)
    with pytest.raises(ValidationError):
        DictionaryDefinition.model_validate({"text": "fruit", "translation": "苹果"})
    with pytest.raises(ValidationError):
        DictionaryEntry(
            source_id="free_test", word="apple", headword="apple", translations=["苹果"]
        )


@pytest.mark.asyncio
async def test_language_artifacts_are_self_contained_and_export_retains_formal_content(
    tmp_path,
):
    original = DictionaryEntry(
        source_id="free_test",
        word="apple",
        headword="apple",
        senses=[
            DictionarySense(
                definitions=[
                    DictionaryDefinition(
                        text="a fruit",
                        translations=[
                            DictionaryTranslation(text="水果", language="zh")
                        ],
                    )
                ],
                metadata={
                    "upstream": {
                        "sense_id": "original-id",
                        "edge_metadata": {},
                        "target_pos": None,
                    }
                },
            )
        ],
        etymology=DictionaryBody(text="Old English origin"),
        encyclopedia=DictionaryBody(text="**Apple**", format="markdown"),
    )
    build_entry_artifacts(
        [(original, "source-sha", {"metrics": []})],
        root=tmp_path / "audit",
        manifests=[manifest("free_test_en"), manifest("free_test_zh", ["zh"])],
    )
    for identity, translated in [("free_test_en", False), ("free_test_zh", True)]:
        audit = tmp_path / "audit" / identity
        (audit / "NOTICE.md").write_text("Source attribution", encoding="utf-8")
        result = export_runtime_artifact(
            source_dir=audit, output_root=tmp_path / "runtime"
        )
        directory = result.output_dir
        assert (directory / "NOTICE.md").read_text("utf-8") == "Source attribution"
        parsed_manifest = DictionaryArtifactManifest.model_validate_json(
            (directory / "manifest.json").read_text("utf-8")
        )
        entry = (
            await DictionaryArtifactReader(
                parsed_manifest, directory / "dictionary.db"
            ).lookup("apple")
        ).entry
        assert entry is not None
        assert entry.senses[0].definitions[0].text == "a fruit"
        assert bool(entry.senses[0].definitions[0].translations) is translated
        assert entry.senses[0].metadata == original.senses[0].metadata
        assert entry.etymology == original.etymology
        assert entry.encyclopedia == original.encyclopedia
        assert entry.source_id == identity


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["lookup", "lookup_response_json_bytes"])
async def test_both_read_paths_reject_an_unsupported_row_version(tmp_path, method):
    m = manifest("free_test")
    entry = DictionaryEntry(source_id=m.source_id, word="a", headword="a")
    build_entry_artifacts(
        [(entry, "sha", {"metrics": []})], root=tmp_path, manifests=[m]
    )
    path = tmp_path / m.source_id / "dictionary.db"
    with sqlite3.connect(path) as conn:
        conn.execute("UPDATE materialized_entries SET schema_version='entry.v1'")
    with pytest.raises(ValueError, match="unsupported dictionary entry schema"):
        await getattr(DictionaryArtifactReader(m, path), method)("a")


@pytest.mark.asyncio
@pytest.mark.parametrize("declared", [None, "entry.v1"])
async def test_registration_requires_an_explicit_supported_manifest_version(
    tmp_path, declared
):
    m = manifest("free_test")
    build_entry_artifacts([], root=tmp_path, manifests=[m])
    path = tmp_path / m.source_id / "manifest.json"
    payload = json.loads(path.read_text("utf-8"))
    if declared is None:
        payload.pop("metadata")
    else:
        payload["metadata"]["entry_schema_version"] = declared
    path.write_text(json.dumps(payload), encoding="utf-8")
    registry = DictionarySourceRegistry(tmp_path)
    assert (await registry.list_sources()).items[0].status == "error"
    assert not (await registry.lookup(m.source_id, "a")).found


@pytest.mark.asyncio
async def test_runtime_validation_checks_content_without_requiring_removed_audit_coverage(
    tmp_path,
):
    from types import SimpleNamespace
    from scripts.validate_dictionary_artifact import run_validation

    m = manifest("free_test")
    build_entry_artifacts(
        [
            (
                DictionaryEntry(source_id=m.source_id, word="apple", headword="apple"),
                "sha",
                {"metrics": []},
            )
        ],
        root=tmp_path / "audit",
        manifests=[m],
    )
    export_runtime_artifact(
        source_dir=tmp_path / "audit" / m.source_id, output_root=tmp_path / "runtime"
    )
    args = SimpleNamespace(
        artifact_dir=tmp_path / "runtime",
        source="all",
        word=["apple"],
        validation_profile="audit",
    )
    audit = await run_validation(args)
    assert audit["completeness_failed"]
    args.validation_profile = "runtime"
    runtime = await run_validation(args)
    assert not runtime["completeness_failed"]
    assert not runtime["resource_integrity_failed"]
    args.artifact_dir = tmp_path / "audit"
    assert (await run_validation(args))["completeness_failed"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "url",
    [
        "https://audio.example.test/apple.ogg",
        "https://audio.example.test/assets/apple.ogg",
        "//audio.example.test/apple.ogg",
    ],
)
async def test_export_retains_external_audio_and_its_upstream_filename(tmp_path, url):
    from lumoralingo_dictionary.schemas.entry import DictionaryAudioRef
    from scripts.verify_dictionary_entry_v2 import compare_export

    m = manifest("free_test")
    entry = DictionaryEntry(
        source_id=m.source_id,
        word="apple",
        headword="apple",
        audio=[DictionaryAudioRef(original_path="upstream-apple.ogg", api_url=url)],
    )
    build_entry_artifacts(
        [(entry, "sha", {"metrics": []})], root=tmp_path / "audit", manifests=[m]
    )
    audit = tmp_path / "audit" / m.source_id
    exported = export_runtime_artifact(
        source_dir=audit, output_root=tmp_path / "runtime"
    )
    assert exported.referenced_resource_count == 0
    assert compare_export(audit, exported.output_dir)["compared_payloads"] == 1
    response = await DictionarySourceRegistry(tmp_path / "runtime").lookup(
        m.source_id, "apple"
    )
    assert response.entry.audio[0].original_path == "upstream-apple.ogg"
    assert response.entry.audio[0].api_url == url


def test_export_comparison_accepts_equivalent_resource_urls_without_an_original_path(
    tmp_path,
):
    from scripts.verify_dictionary_entry_v2 import compare_export
    from lumoralingo_dictionary.schemas.entry import DictionaryAudioRef

    m = manifest("free_test")
    entry = DictionaryEntry(
        source_id=m.source_id,
        word="apple",
        headword="apple",
        audio=[DictionaryAudioRef(api_url="/dict/resource?path=audio%2Fapple.mp3")],
    )
    build_entry_artifacts(
        [(entry, "sha", {"metrics": []})], root=tmp_path / "audit", manifests=[m]
    )
    audit = tmp_path / "audit" / m.source_id
    with sqlite3.connect(audit / "dictionary.db") as conn:
        conn.execute(
            "INSERT INTO resources(path,media_type,content,content_hash) VALUES(?,?,?,?)",
            ("audio/apple.mp3", "audio/mpeg", b"audio", "sha"),
        )
    exported = export_runtime_artifact(
        source_dir=audit, output_root=tmp_path / "runtime"
    )
    assert compare_export(audit, exported.output_dir)["compared_payloads"] == 1


def test_resource_verification_distinguishes_formal_references_from_opaque_provenance():
    from scripts.validate_dictionary_artifact import _entry_resource_refs
    from lumoralingo_dictionary.artifacts.runtime_export import (
        prune_missing_resource_references,
    )

    payload = {
        "audio": [
            {
                "original_path": "missing.mp3",
                "api_url": "/dict/resource?path=missing.mp3",
            }
        ],
        "metadata": {
            "upstream": {"audio": {"original_path": "missing.mp3"}, "null_target": None}
        },
    }
    assert set(_entry_resource_refs(payload)) == {"missing.mp3"}
    removed = prune_missing_resource_references(payload, available_resource_paths=set())
    assert removed == {"missing.mp3"}
    assert not _entry_resource_refs(payload)
    assert payload["metadata"]["upstream"]["audio"]["original_path"] == "missing.mp3"
    assert payload["metadata"]["upstream"]["null_target"] is None


def test_wordnet_resolves_all_relations_without_runtime_identity_lookups(tmp_path):
    xml = """<LexicalResource xmlns:dc="http://purl.org/dc/elements/1.1/"><Lexicon language="en" version="test">
    <LexicalEntry id="bank-n"><Lemma writtenForm="bank" partOfSpeech="n"><Pronunciation dc:source="speaker" variety="US">bank</Pronunciation></Lemma>
      <Form writtenForm="banks"/><Sense id="bank-river" synset="river"/>
      <Sense id="bank-finance" synset="finance"><SenseRelation relType="derivation" target="bank-v-sense" dc:type="automatic"/></Sense></LexicalEntry>
    <LexicalEntry id="bank-v"><Lemma writtenForm="bank" partOfSpeech="v"/><Sense id="bank-v-sense" synset="deposit"/></LexicalEntry>
    <LexicalEntry id="institution-n"><Lemma writtenForm="financial institution" partOfSpeech="n"/><Sense id="institution-sense" synset="institution"/></LexicalEntry>
    <Synset id="river" members="bank-n"><Definition>slope beside water</Definition></Synset>
    <Synset id="finance" members="bank-n"><Definition>accepts deposits</Definition><Example>a bank loan</Example>
      <SynsetRelation relType="hypernym" target="institution"/></Synset>
    <Synset id="deposit" members="bank-v"><Definition>deposit money</Definition></Synset>
    <Synset id="institution" members="institution-n"><Definition>collects funds</Definition></Synset>
    </Lexicon></LexicalResource>"""
    path = tmp_path / "wordnet.xml"
    path.write_text(xml, encoding="utf-8")
    source = WordNetSource(path)
    entry = source.entry("bank", source_id="free_wordnet_en")
    assert [s.definitions[0].text for s in entry.senses] == [
        "slope beside water",
        "accepts deposits",
        "deposit money",
    ]
    assert entry.forms[0].form == "banks"
    assert entry.pronunciations[0].metadata["upstream"]["dc:source"] == "speaker"
    derivation = next(
        t for t in entry.senses[1].related_terms if t.relation == "derivation"
    )
    assert derivation.metadata["upstream"]["dc:type"] == "automatic"
    _, _, coverage = next(
        source.iter_entries(source_id="free_wordnet_en", words={"bank"})
    )
    assert all(metric["passed"] for metric in coverage["metrics"])
    assert {metric["name"] for metric in coverage["metrics"]} >= {
        "expanded_explicit_relations",
        "forms",
        "examples",
        "pronunciations",
    }
    assert entry.senses[1].examples[0].text == "a bank loan"
    hypernym = next(
        t for t in entry.senses[1].related_terms if t.relation == "hypernym"
    )
    assert (hypernym.term, hypernym.definition, hypernym.relation_level) == (
        "financial institution",
        "collects funds",
        "concept",
    )
    assert hypernym.metadata["upstream"]["target_synset_id"] == "institution"
    assert entry.senses[1].metadata["upstream"]["sense_id"] == "bank-finance"
    path.write_text(xml.replace('synset="river"', 'synset="missing"'), encoding="utf-8")
    with pytest.raises(ValueError, match="missing synset"):
        WordNetSource(path)
