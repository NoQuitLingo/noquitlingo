from __future__ import annotations

import os
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path

import pytest

from app.services.content.reading.epub_index_builder import (
    build_epub_unit_index_entries,
)
from app.services.content_providers import epub_provider as provider_module
from app.services.content_providers.epub.artifact import (
    build_parsed_epub_artifact,
    compute_source_item_id,
    compute_source_sha256,
    project_artifact_articles,
)
from app.services.content_providers.epub.artifact_codec import (
    EpubArtifactCodecError,
    artifact_envelope,
    artifact_from_envelope,
    artifact_semantic_payload,
    canonical_json_bytes,
    compute_artifact_key,
    iter_artifact_envelope_bytes,
    iter_artifact_semantic_payload_bytes,
)
from app.services.content_providers.epub.artifact_store import (
    EpubArtifactCorruptError,
    FilesystemEpubArtifactStore,
    InMemoryEpubArtifactStore,
)
from app.services.content_providers.epub.package_reader import read_epub_package
from app.services.content_providers.epub_provider import (
    EpubArtifactConsistencyError,
    EpubProvider,
)
from app.services.core.source_id import parse_epub_source_id
from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    EpubResource,
    write_epub_fixture,
)


def _write_book(path: Path, sentence: str = "A stable learning sentence.") -> Path:
    return write_epub_fixture(
        path,
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="Text/chapter.xhtml",
                    title="Chapter",
                    body=(
                        "<h1>Chapter</h1><p>"
                        f"{sentence} Another sentence provides enough reading text. "
                        "A third sentence makes this a prose learning unit."
                        "</p>"
                    ),
                )
            ],
            spine_ids=["chapter"],
        ),
    )


def _build(path: Path):
    return build_parsed_epub_artifact(
        read_epub_package(path),
        source_sha256=compute_source_sha256(path),
        source_item_id=compute_source_item_id(path),
    )


def _clear_provider_caches() -> None:
    provider_module._epub_cache.clear()
    provider_module._artifact_cache.clear()


def test_filesystem_artifact_round_trip_is_content_addressed_and_path_independent(
    tmp_path: Path,
) -> None:
    source = _write_book(tmp_path / "book.epub")
    artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")

    store.save(artifact)
    loaded = store.load(
        artifact.artifact_key,
        source_path=source,
        expected_source_sha256=artifact.source_sha256,
        expected_build_fingerprint=artifact.build_fingerprint,
    )
    rebuilt = _build(source)

    assert loaded is not None
    assert artifact.artifact_key == compute_artifact_key(artifact)
    assert rebuilt.artifact_key == artifact.artifact_key
    assert artifact.artifact_key != artifact.build_fingerprint
    assert loaded.package.epub_path == str(source)
    assert loaded.parse_report["artifact_key"] == artifact.artifact_key
    assert loaded.articles[0]["artifact_key"] == artifact.artifact_key
    assert loaded.articles[0]["blocks"][0].model_dump(mode="json") == (
        artifact.articles[0]["blocks"][0].model_dump(mode="json")
    )
    # New absent instructions must not add null keys to historical canonicals.
    payload = artifact_semantic_payload(artifact)
    assert all(
        "first_line_indent_em" not in block and "text_align" not in block
        for owner in [*payload["documents"], *payload["articles"]]
        for block in owner["blocks"]
    )


def test_source_layout_survives_canonical_codec_and_article_projection(tmp_path):
    source = write_epub_fixture(
        tmp_path / "source-layout.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="Text/chapter.xhtml",
                    title="Chapter",
                    head="<style>h1{text-align:center}p{text-indent:1.2em;text-align:justify}</style>",
                    body="<h1>Chapter</h1><p>One sentence. A second sentence. A third sentence.</p>",
                )
            ],
            spine_ids=["chapter"],
        ),
    )
    artifact = _build(source)
    loaded = artifact_from_envelope(artifact_envelope(artifact))
    expected = [(None, "center"), (1.2, "justify")]
    assert [
        (block.first_line_indent_em, block.text_align)
        for block in loaded.documents[0].blocks
    ] == expected
    assert [
        (block.first_line_indent_em, block.text_align)
        for block in loaded.articles[0]["blocks"]
    ] == expected
    assert loaded.artifact_key == artifact.artifact_key


def test_artifact_preserves_linked_css_strikethrough_as_inline_semantics(
    tmp_path: Path,
) -> None:
    source = write_epub_fixture(
        tmp_path / "css-strikethrough.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="Text/chapter.xhtml",
                    title="Chapter Five",
                    head=(
                        '<link rel="stylesheet" type="text/css" '
                        'href="../Styles/book.css"/>'
                    ),
                    body=(
                        "<h1>Chapter Five</h1>"
                        '<p><span class="strike">I do not think I want to know '
                        "if they believe I <i>am</i> dangerous.</span></p>"
                    ),
                )
            ],
            resources=[
                EpubResource(
                    item_id="styles",
                    href="Styles/book.css",
                    data=b"span.strike { text-decoration: line-through; }",
                    media_type="text/css",
                )
            ],
            spine_ids=["chapter"],
        ),
    )

    artifact = _build(source)
    paragraph = next(
        block
        for article in artifact.articles
        for block in article["blocks"]
        if "believe" in (block.text or "")
    )
    spans = {
        (span.kind, paragraph.text[span.start : span.end])
        for span in paragraph.inline_spans
    }

    assert (
        "strikethrough",
        "I do not think I want to know if they believe I am dangerous.",
    ) in spans
    assert ("emphasis", "am") in spans
    assert artifact.documents[0].semantic_counts["strikethrough"] == 1
    text_decoration = next(
        disposition
        for disposition in artifact.documents[0].css_property_dispositions
        if disposition.category == "supported"
        and disposition.property_name == "text-decoration"
    )
    assert text_decoration.declaration_count == 1
    assert text_decoration.matched_element_count == 1


def test_streamed_artifact_codec_matches_existing_canonical_bytes(
    tmp_path: Path,
) -> None:
    source = _write_book(tmp_path / "streamed-codec.epub")
    artifact = _build(source)

    streamed_payload = b"".join(iter_artifact_semantic_payload_bytes(artifact))
    streamed_envelope = b"".join(iter_artifact_envelope_bytes(artifact))

    assert streamed_payload == canonical_json_bytes(artifact_semantic_payload(artifact))
    assert streamed_envelope == canonical_json_bytes(artifact_envelope(artifact))


def test_project_artifact_articles_shares_one_report_copy_per_projection(
    tmp_path: Path,
) -> None:
    source = _write_book(tmp_path / "shared-report.epub")
    artifact = _build(source)
    report = {"quality_status": "ready", "large": "x" * 4096}
    articles = tuple(
        {**dict(artifact.articles[0]), "index": index, "parse_report": report}
        for index in range(8)
    )
    artifact = artifact.__class__(
        artifact_format_version=artifact.artifact_format_version,
        artifact_key=artifact.artifact_key,
        build_fingerprint=artifact.build_fingerprint,
        source_sha256=artifact.source_sha256,
        source_item_id=artifact.source_item_id,
        parser_schema_version=artifact.parser_schema_version,
        unit_model_version=artifact.unit_model_version,
        index_schema_version=artifact.index_schema_version,
        package=artifact.package,
        documents=artifact.documents,
        articles=articles,
        parse_report=report,
    )

    projected = project_artifact_articles(artifact)

    assert len(projected) == 8
    assert projected[0]["parse_report"] is projected[-1]["parse_report"]
    assert projected[0]["parse_report"] is not report


def test_artifact_round_trip_persists_compacted_wrappers_and_legacy_evidence(
    tmp_path: Path,
) -> None:
    source = write_epub_fixture(
        tmp_path / "wrapped.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="Text/chapter.xhtml",
                    title="Chapter",
                    body=(
                        "<h1>Chapter</h1><p>"
                        "<span>First sentence.</span> "
                        '<span data-wr-id="second">Second sentence.</span>'
                        "</p>"
                    ),
                )
            ],
            spine_ids=["chapter"],
        ),
    )
    artifact = _build(source)
    document = artifact.documents[0]
    store = InMemoryEpubArtifactStore()

    store.save(artifact)
    loaded = store.load(artifact.artifact_key, source_path=source)

    assert loaded is not None
    assert not [item for item in document.dispositions if item.tag == "span"]
    assert [block.text for block in document.blocks] == [
        "Chapter",
        "First sentence. Second sentence.",
    ]
    assert document.previous_sentence_count == 2
    assert document.previous_sentence_anchor_pairs == ((0, 0), (1, 1))
    assert loaded.documents[0].blocks == document.blocks
    assert loaded.documents[0].previous_sentence_anchor_pairs == (
        document.previous_sentence_anchor_pairs
    )


def test_artifact_round_trip_persists_css_property_dispositions(
    tmp_path: Path,
) -> None:
    source = write_epub_fixture(
        tmp_path / "css-diagnostics.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="Text/chapter.xhtml",
                    title="Chapter",
                    body=(
                        "<style>.sample { font-variant: small-caps; color: red; }"
                        '</style><p class="sample">Chapter text.</p>'
                    ),
                )
            ],
            spine_ids=["chapter"],
        ),
    )
    artifact = _build(source)
    store = InMemoryEpubArtifactStore()

    store.save(artifact)
    loaded = store.load(artifact.artifact_key, source_path=source)

    assert loaded is not None
    assert loaded.documents[0].css_property_dispositions == (
        artifact.documents[0].css_property_dispositions
    )
    assert loaded.parse_report["css_property_dispositions"] == [
        {
            "category": "deferred",
            "property_name": "font-variant",
            "declaration_count": 1,
            "matched_element_count": 0,
        },
        {
            "category": "reader_owned",
            "property_name": "color",
            "declaration_count": 1,
            "matched_element_count": 0,
        },
    ]


def test_index_and_bundle_are_consistent_projections_of_one_artifact(
    tmp_path: Path,
) -> None:
    _write_book(tmp_path / "book.epub")
    store = InMemoryEpubArtifactStore()
    _clear_provider_caches()
    provider = EpubProvider(artifact_store=store)
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"

    entries = build_epub_unit_index_entries(provider, "book.epub")
    assert entries
    for entry in entries:
        detail = entry["detail_json"]
        bundle = provider.fetch_sync(
            filename="book.epub",
            chapter_index=entry["unit_index"],
            expected_artifact_key=detail["artifact_key"],
        )
        bundle_sentence_count = sum(
            len(block.sentences or []) for block in bundle.blocks
        )

        assert bundle.metadata["artifact_key"] == detail["artifact_key"]
        assert entry["progress_total"] == bundle_sentence_count
        assert bundle.metadata["document_spans"] == detail["document_spans"]


def test_nested_alt_image_pages_survive_artifact_and_index_projection(
    tmp_path: Path,
) -> None:
    documents = [
        EpubDocument(
            item_id=f"page-{index}",
            href=f"Text/page-{index}.xhtml",
            title=f"Illustration {index}",
            body=(
                "<div><div>"
                f'<img src="../Images/page-{index}.jpg" alt="Comic Book Images"/>'
                "</div></div>"
            ),
        )
        for index in range(1, 4)
    ]
    resources = [
        EpubResource(
            item_id=f"image-{index}",
            href=f"Images/page-{index}.jpg",
            data=f"fixture-image-{index}".encode(),
            media_type="image/jpeg",
        )
        for index in range(1, 4)
    ]
    write_epub_fixture(
        tmp_path / "image-pages.epub",
        EpubFixtureSpec(
            documents=documents,
            resources=resources,
            spine_ids=[document.item_id for document in documents],
        ),
    )
    store = InMemoryEpubArtifactStore()
    _clear_provider_caches()
    provider = EpubProvider(artifact_store=store)
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"

    articles = provider.get_articles("image-pages.epub")
    entries = build_epub_unit_index_entries(provider, "image-pages.epub")

    assert articles
    assert sum(len(article["raw_images"]) for article in articles) == 3
    assert {article["content_profile"] for article in articles} == {"image_pages"}
    assert {article["progress_unit"] for article in articles} == {"page"}
    assert entries
    assert {entry["progress_unit"] for entry in entries} == {"page"}
    assert all(
        entry["capabilities_json"]["supports_sentence_study"] is False
        for entry in entries
    )
    parsed_source_ids = [parse_epub_source_id(entry["source_id"]) for entry in entries]
    assert all(parsed is not None for parsed in parsed_source_ids)
    assert {parsed[0] for parsed in parsed_source_ids if parsed} == {
        provider.get_book_id("image-pages.epub")
    }


def test_mixed_cjk_image_epub_indexes_as_prose_without_lowering_threshold(
    tmp_path: Path,
) -> None:
    write_epub_fixture(
        tmp_path / "mixed-cjk.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="Text/chapter.xhtml",
                    title="正文",
                    body=(
                        "<div><div>第一句。第二句！第三句？</div>"
                        '<div><img src="../Images/figure.jpg" alt="Figure"/></div>'
                        "</div>"
                    ),
                )
            ],
            resources=[
                EpubResource(
                    item_id="figure",
                    href="Images/figure.jpg",
                    data=b"fixture-image",
                    media_type="image/jpeg",
                )
            ],
            spine_ids=["chapter"],
        ),
    )
    store = InMemoryEpubArtifactStore()
    _clear_provider_caches()
    provider = EpubProvider(artifact_store=store)
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"

    articles = provider.get_articles("mixed-cjk.epub")
    entries = build_epub_unit_index_entries(provider, "mixed-cjk.epub")

    assert len(articles) == 1
    assert articles[0]["block_sentence_count"] == 3
    assert articles[0]["content_profile"] == "prose"
    assert len(articles[0]["raw_images"]) == 1
    assert len(entries) == 1
    assert entries[0]["progress_unit"] == "sentence"
    assert entries[0]["progress_total"] == 3
    assert entries[0]["detail_json"]["content_language"] == "zh"
    assert entries[0]["capabilities_json"]["supports_sentence_study"] is False


def test_artifact_store_rejects_tampered_addressed_bytes(tmp_path: Path) -> None:
    source = _write_book(tmp_path / "book.epub")
    artifact = _build(source)
    store = InMemoryEpubArtifactStore()
    store.save(artifact)
    store.corrupt(artifact.artifact_key)

    with pytest.raises(EpubArtifactCorruptError, match="failed validation"):
        store.load(artifact.artifact_key, source_path=source)


def test_filesystem_store_rejects_tampered_existing_artifact_on_save(
    tmp_path: Path,
) -> None:
    source = _write_book(tmp_path / "book.epub")
    artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(artifact)
    path = store.root / artifact.artifact_key[:2] / f"{artifact.artifact_key}.json.gz"
    path.write_bytes(b"truncated")

    with pytest.raises(EpubArtifactCorruptError, match="publication validation"):
        store.save(artifact)


def test_filesystem_store_removes_temp_file_when_stream_validation_fails(
    tmp_path: Path,
) -> None:
    source = _write_book(tmp_path / "book.epub")
    artifact = replace(_build(source), artifact_key="0" * 64)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")

    with pytest.raises(EpubArtifactCodecError, match="artifact key does not match"):
        store.save(artifact)

    assert not list(store.root.rglob("*.json.gz"))
    assert not list(store.root.rglob("*.tmp"))


def test_filesystem_store_concurrent_writers_converge(tmp_path: Path) -> None:
    source = _write_book(tmp_path / "book.epub")
    artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")

    with ThreadPoolExecutor(max_workers=4) as executor:
        list(executor.map(lambda _index: store.save(artifact), range(8)))

    assert store.load(artifact.artifact_key, source_path=source) is not None
    assert len(list((tmp_path / "artifacts").rglob("*.json.gz"))) == 1
    assert not list((tmp_path / "artifacts").rglob("*.tmp"))


def test_artifact_gc_protects_active_and_inflight_grace_entries(tmp_path: Path) -> None:
    first = _build(_write_book(tmp_path / "first.epub", "First sentence."))
    second = _build(_write_book(tmp_path / "second.epub", "Second sentence."))
    third = _build(_write_book(tmp_path / "third.epub", "Third sentence."))
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    for artifact in (first, second, third):
        store.save(artifact)

    old_time = 1_000.0
    now = old_time + 100.0

    def stored_path(key: str) -> Path:
        return store.root / key[:2] / f"{key}.json.gz"

    os.utime(stored_path(first.artifact_key), (old_time, old_time))
    os.utime(stored_path(second.artifact_key), (old_time, old_time))
    os.utime(stored_path(third.artifact_key), (now - 5.0, now - 5.0))

    result = store.collect_garbage(
        protected_keys={first.artifact_key},
        grace_seconds=10,
        now=now,
    )

    assert result.deleted == 1
    assert result.retained_protected == 1
    assert result.retained_in_grace == 1
    assert store.load(first.artifact_key) is not None
    assert store.load(second.artifact_key) is None
    assert store.load(third.artifact_key) is not None


def test_retired_active_artifact_gets_a_fresh_grace_window(tmp_path: Path) -> None:
    source = _write_book(tmp_path / "book.epub")
    artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(artifact)
    stored_path = (
        store.root / artifact.artifact_key[:2] / f"{artifact.artifact_key}.json.gz"
    )
    os.utime(stored_path, (1_000.0, 1_000.0))

    assert store.retain_for_grace(artifact.artifact_key, now=2_000.0)
    result = store.collect_garbage(
        protected_keys=set(),
        grace_seconds=60,
        now=2_030.0,
    )

    assert result.deleted == 0
    assert result.retained_in_grace == 1
    assert store.load(artifact.artifact_key, source_path=source) is not None


def test_provider_repairs_only_the_exact_active_artifact(tmp_path: Path) -> None:
    source = _write_book(tmp_path / "book.epub")
    store = InMemoryEpubArtifactStore()
    _clear_provider_caches()
    provider = EpubProvider(artifact_store=store)
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"

    candidate = provider.fetch_sync(filename="book.epub", chapter_index=0)
    active_key = candidate.metadata["artifact_key"]
    assert isinstance(active_key, str)
    assert store.delete(active_key)

    _clear_provider_caches()
    repaired_provider = EpubProvider(artifact_store=store)
    repaired_provider.EPUB_DIR = tmp_path
    repaired_provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"
    repaired = repaired_provider.fetch_sync(
        filename="book.epub",
        chapter_index=0,
        expected_artifact_key=active_key,
    )
    assert repaired.metadata["artifact_key"] == active_key
    assert store.load(active_key, source_path=source) is not None

    assert store.delete(active_key)
    _write_book(source, "Parser output now differs.")
    _clear_provider_caches()
    mismatched_provider = EpubProvider(artifact_store=store)
    mismatched_provider.EPUB_DIR = tmp_path
    mismatched_provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"

    with pytest.raises(EpubArtifactConsistencyError, match="does not match active key"):
        mismatched_provider.fetch_sync(
            filename="book.epub",
            chapter_index=0,
            expected_artifact_key=active_key,
        )
    assert store.load(active_key, source_path=source) is None
