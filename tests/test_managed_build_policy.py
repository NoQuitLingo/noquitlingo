"""Rebuild policy is recorded evidence, never source or byte identity."""

from types import SimpleNamespace

import pytest

from app.services.content.index.managed_build_policy import (
    current_managed_build_policy,
    record_managed_build_policy,
)


@pytest.mark.parametrize(
    "kind,format_name",
    [
        ("epub", "epub"),
        ("epub", "mobi"),
        ("epub", "azw"),
        ("epub", "azw3"),
        ("pdf", "pdf"),
        ("comic", "cbz"),
        ("audiobook", None),
    ],
)
def test_recording_policy_preserves_immutable_identity_and_unrelated_state(
    kind, format_name
):
    detail = {
        "source_format": format_name,
        "unrelated": {"retained": True},
        "index_fingerprint": "a" * 64,
        "managed_converter_version": -1,
    }
    item = SimpleNamespace(
        detail_json=detail, checksum="source", active_epub_artifact_key="artifact"
    )
    policy = current_managed_build_policy(kind, source_format=format_name)
    assert len(policy.fingerprint) == 64
    record_managed_build_policy(item, kind=kind)
    assert item.detail_json is not detail
    assert item.detail_json["unrelated"] == detail["unrelated"]
    assert item.detail_json["index_fingerprint"] == "a" * 64
    assert item.detail_json["managed_build_policy"] == policy.fingerprint
    assert item.detail_json.get("managed_converter_version") == policy.converter_version
    assert (item.checksum, item.active_epub_artifact_key) == ("source", "artifact")
    assert "managed_build_policy" not in detail
    first = item.detail_json.copy()
    record_managed_build_policy(item, kind=kind)
    assert item.detail_json == first


@pytest.mark.parametrize(
    "module,constant,affected",
    [
        (
            "app.services.content.reading.epub_import_builder",
            "EPUB_IMPORT_BUILD_VERSION",
            {"epub"},
        ),
        (
            "app.services.content.reading.epub_unit_migration",
            "EPUB_REFERENCE_MIGRATION_POLICY_VERSION",
            {"epub"},
        ),
        (
            "app.services.content.reading.reading_content_indexer",
            "EPUB_WORD_COUNT_MODEL_VERSION",
            {"epub"},
        ),
        (
            "app.services.content_providers.epub.artifact",
            "EPUB_PARSER_SCHEMA_VERSION",
            {"epub"},
        ),
        (
            "app.services.content.reading.pdf_import",
            "PDF_IMPORT_BUILD_VERSION",
            {"pdf"},
        ),
        (
            "app.services.content.reading.reading_content_indexer",
            "PDF_UNIT_MODEL_VERSION",
            {"pdf"},
        ),
        (
            "app.services.content.comic.comic_import",
            "COMIC_IMPORT_BUILD_VERSION",
            {"comic"},
        ),
        (
            "app.services.content.audiobook.audiobook_import",
            "AUDIOBOOK_IMPORT_BUILD_VERSION",
            {"audiobook"},
        ),
        (
            "app.models.content.cover_variant_schemas",
            "COVER_VARIANT_RECIPE",
            {"epub", "pdf", "comic"},
        ),
    ],
)
def test_version_change_only_invalidates_its_affected_domains(
    monkeypatch, module, constant, affected
):
    import importlib

    kinds = ("epub", "pdf", "comic", "audiobook")
    before = {
        kind: current_managed_build_policy(kind, source_format="epub") for kind in kinds
    }
    owner = importlib.import_module(module)
    monkeypatch.setattr(owner, constant, getattr(owner, constant) + 1)
    assert {
        kind
        for kind in kinds
        if current_managed_build_policy(kind, source_format="epub") != before[kind]
    } == affected


def test_converter_version_does_not_reparse_native_epub(monkeypatch):
    from app.services.content.reading import book_conversion_service

    native = current_managed_build_policy("epub", source_format="epub")
    converted = current_managed_build_policy("epub", source_format="mobi")
    monkeypatch.setattr(
        book_conversion_service,
        "LOCAL_BOOK_MATERIALIZATION_VERSION",
        converted.converter_version + 1,
    )
    assert current_managed_build_policy("epub", source_format="epub") == native
    for format_name in ("mobi", "azw", "azw3"):
        assert (
            current_managed_build_policy("epub", source_format=format_name) != converted
        )


@pytest.mark.parametrize(
    "kind,format_name", [("rss", None), ("epub", None), ("epub", "pdf")]
)
def test_unknown_policy_cannot_be_recorded(kind, format_name):
    item = SimpleNamespace(detail_json={"source_format": format_name})
    with pytest.raises(ValueError):
        record_managed_build_policy(item, kind=kind)
    assert "managed_build_policy" not in item.detail_json
