from __future__ import annotations

import json
import logging
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier
from zipfile import ZIP_DEFLATED, ZipFile

import pytest

from app.services.content_providers import epub_provider as provider_module
from app.services.content_providers.epub import artifact as artifact_module
from app.services.content_providers.epub import artifact_access as access_module
from app.services.content_providers.epub.artifact import (
    build_parsed_epub_artifact,
    compute_source_item_id,
    compute_source_sha256,
    project_artifact_articles,
)
from app.services.content_providers.epub.artifact_access import (
    EPUB_ACCESS_MAX_FRAGMENT_BYTES,
    EpubArtifactAccessCorruptError,
)
from app.services.content_providers.epub.artifact_codec import (
    EpubArtifactCodecError,
    artifact_envelope,
    artifact_semantic_payload,
    canonical_json_bytes,
    iter_artifact_envelope_bytes,
)
from app.services.content_providers.epub.artifact_store import (
    FilesystemEpubArtifactStore,
)
from app.services.content_providers.epub.package_reader import read_epub_package
from app.services.content_providers.epub_provider import EpubProvider
from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    write_epub_fixture,
)


def _write_book(path: Path, *, prefix: str = "Chapter") -> Path:
    documents = [
        EpubDocument(
            item_id=f"chapter-{index}",
            href=f"Text/chapter-{index}.xhtml",
            title=f"{prefix} {index + 1}",
            body=(
                f"<h1>{prefix} {index + 1}</h1>"
                f"<p>Sentence {index + 1}A is stable. "
                f"Sentence {index + 1}B provides context. "
                f"Sentence {index + 1}C completes this learning unit.</p>"
            ),
        )
        for index in range(3)
    ]
    return write_epub_fixture(
        path,
        EpubFixtureSpec(
            documents=documents,
            spine_ids=[document.item_id for document in documents],
        ),
    )


def _build(path: Path):
    return build_parsed_epub_artifact(
        read_epub_package(path),
        source_sha256=compute_source_sha256(path),
        source_item_id=compute_source_item_id(path),
    )


def _artifact_path(store: FilesystemEpubArtifactStore, artifact_key: str) -> Path:
    return store.root / artifact_key[:2] / f"{artifact_key}.json.gz"


def _access_path(store: FilesystemEpubArtifactStore, artifact_key: str) -> Path:
    return store.root / artifact_key[:2] / f"{artifact_key}.access.zip"


def _rewrite_access_zip(
    path: Path,
    *,
    mutate_manifest=None,
    index_bytes: bytes | None = None,
) -> None:
    with ZipFile(path) as archive:
        manifest = json.loads(archive.read("manifest.json"))
        current_index = archive.read("seek.gzidx")
    if mutate_manifest is not None:
        mutate_manifest(manifest)
    with ZipFile(path, "w", compression=ZIP_DEFLATED) as archive:
        archive.writestr("manifest.json", canonical_json_bytes(manifest))
        archive.writestr(
            "seek.gzidx",
            current_index if index_bytes is None else index_bytes,
        )


def _provider(
    source: Path,
    store: FilesystemEpubArtifactStore,
    *,
    indexed_reads: bool,
) -> EpubProvider:
    provider = EpubProvider(
        artifact_store=store,
        indexed_gzip_reads_enabled=indexed_reads,
    )
    provider.EPUB_DIR = source.parent
    provider.LOCAL_CACHE_EPUB_DIR = source.parent
    return provider


def _clear_provider_caches() -> None:
    with provider_module._cache_lock:
        provider_module._epub_cache.clear()
        provider_module._artifact_cache.clear()
        provider_module._source_sha256_cache.clear()


def test_layout_records_standalone_canonical_fragments(tmp_path: Path) -> None:
    artifact = _build(_write_book(tmp_path / "layout.epub"))
    observed = []

    encoded = b"".join(
        iter_artifact_envelope_bytes(
            artifact,
            layout_callback=observed.append,
        )
    )

    assert encoded == canonical_json_bytes(artifact_envelope(artifact))
    assert len(observed) == 1
    layout = observed[0]
    assert layout.envelope_size == len(encoded)
    assert [fragment.kind for fragment in layout.fragments].count("package") == 1
    assert [fragment.kind for fragment in layout.fragments].count("parse_report") == 1
    articles = [fragment for fragment in layout.fragments if fragment.kind == "article"]
    assert [fragment.ordinal for fragment in articles] == list(
        range(len(artifact.articles))
    )

    payload = artifact_semantic_payload(artifact)
    for fragment in articles:
        selected = encoded[fragment.offset : fragment.offset + fragment.length]
        assert json.loads(selected) == payload["articles"][fragment.ordinal]


def test_filesystem_store_publishes_random_access_sidecar_and_reads_every_article(
    tmp_path: Path,
) -> None:
    source = _write_book(tmp_path / "random.epub")
    artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")

    store.save(artifact)

    access_path = _access_path(store, artifact.artifact_key)
    assert access_path.is_file()
    with ZipFile(access_path) as archive:
        assert set(archive.namelist()) == {"manifest.json", "seek.gzidx"}

    legacy_articles = project_artifact_articles(artifact)
    assert len(legacy_articles) == 3
    for chapter_index, legacy in enumerate(legacy_articles):
        loaded = store.load_access_article(
            artifact.artifact_key,
            chapter_index,
            source_path=source,
            expected_source_sha256=artifact.source_sha256,
            expected_source_item_id=artifact.source_item_id,
            expected_build_fingerprint=artifact.build_fingerprint,
        )
        assert loaded is not None
        assert loaded.selected_index == chapter_index
        assert loaded.package.epub_path == str(source)
        assert loaded.article["artifact_key"] == artifact.artifact_key
        assert loaded.article["source_item_id"] == artifact.source_item_id
        assert set(loaded.metrics) == {
            "descriptor_ms",
            "gzip_identity_ms",
            "seek_index_import_ms",
            "pread_ms",
            "fragment_decode_ms",
            "fragment_bytes",
            "access_total_ms",
        }
        for key, value in legacy.items():
            if key == "blocks":
                assert [
                    block.model_dump(mode="json") for block in loaded.article[key]
                ] == [block.model_dump(mode="json") for block in value]
            elif key != "parse_report":
                assert loaded.article[key] == value

    report = store.access_store.load_parse_report(
        artifact.artifact_key,
        expected_source_sha256=artifact.source_sha256,
    )
    assert report is not None
    assert report["artifact_key"] == artifact.artifact_key
    assert report["quality_status"] == artifact.parse_report["quality_status"]

    first_access_bytes = access_path.read_bytes()
    assert store.access_store.delete(artifact.artifact_key)
    store.save(artifact)
    assert access_path.read_bytes() == first_access_bytes


def test_existing_canonical_artifact_backfills_access_without_mutation(
    tmp_path: Path,
) -> None:
    source = _write_book(tmp_path / "backfill.epub")
    artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(artifact, publish_access=False)
    artifact_path = _artifact_path(store, artifact.artifact_key)
    canonical_bytes = artifact_path.read_bytes()
    canonical_mtime_ns = artifact_path.stat().st_mtime_ns

    created = store.backfill_access_sidecar(artifact.artifact_key)

    assert created.status == "created"
    assert created.access_bytes > 0
    assert artifact_path.read_bytes() == canonical_bytes
    assert artifact_path.stat().st_mtime_ns == canonical_mtime_ns
    loaded = store.load_access_article(
        artifact.artifact_key,
        1,
        source_path=source,
        expected_source_sha256=artifact.source_sha256,
        expected_source_item_id=artifact.source_item_id,
        expected_build_fingerprint=artifact.build_fingerprint,
    )
    assert loaded is not None
    assert loaded.selected_index == 1

    existing = store.backfill_access_sidecar(artifact.artifact_key)

    assert existing.status == "already_present"
    assert existing.access_bytes == created.access_bytes
    assert artifact_path.read_bytes() == canonical_bytes
    assert artifact_path.stat().st_mtime_ns == canonical_mtime_ns


@pytest.mark.parametrize("failure", ["native-unavailable", "build", "validation"])
def test_access_repair_failure_retains_previous_sidecar_and_canonical(
    tmp_path: Path, monkeypatch, failure: str
) -> None:
    artifact = _build(_write_book(tmp_path / "repair.epub"))
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(artifact)
    canonical = _artifact_path(store, artifact.artifact_key)
    access = _access_path(store, artifact.artifact_key)
    _rewrite_access_zip(
        access, mutate_manifest=lambda value: value.update(schema_version=1)
    )
    old_access = access.read_bytes()
    canonical_bytes = canonical.read_bytes()

    def fail(*_args, **_kwargs):
        # Never remove the old derived file before a replacement is ready.
        assert access.read_bytes() == old_access
        raise EpubArtifactAccessCorruptError("controlled repair failure")

    if failure == "native-unavailable":
        monkeypatch.setattr(store, "can_publish_access_sidecars", lambda: False)
    elif failure == "build":
        monkeypatch.setattr(access_module, "_build_seek_index", fail)
    else:
        monkeypatch.setattr(store.access_store, "_validate_sampled_fragments", fail)

    result = store.backfill_access_sidecar(artifact.artifact_key)

    assert result.status == (
        "unavailable" if failure == "native-unavailable" else "failed"
    )
    assert access.read_bytes() == old_access
    assert canonical.read_bytes() == canonical_bytes
    assert not list(access.parent.glob("*.access.tmp"))
    assert store.load(artifact.artifact_key) is not None


def test_access_backfill_reports_missing_canonical(tmp_path: Path) -> None:
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")

    result = store.backfill_access_sidecar("a" * 64)

    assert result.status == "canonical_missing"
    assert result.access_bytes == 0


def test_access_backfill_reports_unavailable_native_reader(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    source = _write_book(tmp_path / "backfill-unavailable.epub")
    artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(artifact, publish_access=False)
    monkeypatch.setattr(access_module, "_indexed_gzip", None)
    monkeypatch.setattr(
        access_module,
        "_indexed_gzip_import_error",
        ImportError("native extension unavailable"),
    )

    result = store.backfill_access_sidecar(artifact.artifact_key)

    assert result.status == "unavailable"
    assert not _access_path(store, artifact.artifact_key).exists()


@pytest.mark.parametrize(
    "previous_parser", [False, True], ids=["current-parser", "previous-parser"]
)
def test_indexed_and_legacy_provider_bundles_are_exactly_equal(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    previous_parser: bool,
) -> None:
    source = _write_book(tmp_path / "bundle-equality.epub")
    with monkeypatch.context() as build_context:
        if previous_parser:
            build_context.setattr(
                artifact_module,
                "EPUB_PARSER_SCHEMA_VERSION",
                artifact_module.EPUB_PARSER_SCHEMA_VERSION - 1,
            )
        artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(artifact)
    file_ref = f"local-cache/{source.name}"

    legacy_provider = _provider(source, store, indexed_reads=False)
    expected = [
        legacy_provider.fetch_sync(
            filename=file_ref,
            chapter_index=chapter_index,
            expected_artifact_key=artifact.artifact_key,
        ).model_dump(mode="json")
        for chapter_index in range(len(artifact.articles))
    ]
    _clear_provider_caches()
    indexed_provider = _provider(source, store, indexed_reads=True)

    def fail_legacy(*_args, **_kwargs):
        raise AssertionError("indexed bundle read called the whole-artifact loader")

    monkeypatch.setattr(indexed_provider, "_load_epub", fail_legacy)
    actual = [
        indexed_provider.fetch_sync(
            filename=file_ref,
            chapter_index=chapter_index,
            expected_artifact_key=artifact.artifact_key,
        ).model_dump(mode="json")
        for chapter_index in range(len(artifact.articles))
    ]

    assert actual == expected


def test_corrupt_access_sidecar_falls_back_to_the_legacy_bundle(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    source = _write_book(tmp_path / "fallback.epub")
    artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(artifact)
    file_ref = f"local-cache/{source.name}"
    expected = _provider(source, store, indexed_reads=False).fetch_sync(
        filename=file_ref,
        chapter_index=1,
        expected_artifact_key=artifact.artifact_key,
    )
    _access_path(store, artifact.artifact_key).write_bytes(b"corrupt")
    store.access_store.invalidate(artifact.artifact_key)
    _clear_provider_caches()
    provider = _provider(source, store, indexed_reads=True)
    original_load = provider._load_epub
    legacy_calls = 0

    def count_legacy(*args, **kwargs):
        nonlocal legacy_calls
        legacy_calls += 1
        return original_load(*args, **kwargs)

    monkeypatch.setattr(provider, "_load_epub", count_legacy)
    actual = provider.fetch_sync(
        filename=file_ref,
        chapter_index=1,
        expected_artifact_key=artifact.artifact_key,
    )

    assert legacy_calls == 1
    assert actual.model_dump(mode="json") == expected.model_dump(mode="json")


def test_indexed_read_requires_the_active_expected_artifact_key(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    source = _write_book(tmp_path / "candidate.epub")
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    provider = _provider(source, store, indexed_reads=True)
    file_ref = f"local-cache/{source.name}"

    def fail_access(*_args, **_kwargs):
        raise AssertionError("candidate reads must not use an access sidecar")

    monkeypatch.setattr(store, "load_access_article", fail_access)
    bundle = provider.fetch_sync(filename=file_ref, chapter_index=0)

    artifact_key = bundle.metadata["artifact_key"]
    assert isinstance(artifact_key, str)
    assert _artifact_path(store, artifact_key).is_file()
    assert not _access_path(store, artifact_key).exists()

    from app.services.content.reading.epub_index_builder import (
        build_epub_index_candidate,
    )

    candidate = build_epub_index_candidate(provider, file_ref)
    assert candidate.article_count == 3
    assert _access_path(store, artifact_key).is_file()


def test_access_sidecar_is_bound_to_the_exact_canonical_gzip(tmp_path: Path) -> None:
    first_source = _write_book(tmp_path / "first.epub", prefix="First")
    second_source = _write_book(tmp_path / "second.epub", prefix="Second")
    first = _build(first_source)
    second = _build(second_source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(first)
    store.save(second)

    _access_path(store, first.artifact_key).write_bytes(
        _access_path(store, second.artifact_key).read_bytes()
    )
    store.access_store.invalidate(first.artifact_key)

    with pytest.raises(EpubArtifactAccessCorruptError):
        store.load_access_article(
            first.artifact_key,
            0,
            source_path=first_source,
            expected_source_sha256=first.source_sha256,
            expected_source_item_id=first.source_item_id,
        )


def test_artifact_key_validation_rejects_access_path_traversal(tmp_path: Path) -> None:
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")

    with pytest.raises(ValueError, match="lowercase SHA-256"):
        store.access_store.access_path("../outside")


def test_access_manifest_rejects_overlapping_fragment_ranges(tmp_path: Path) -> None:
    source = _write_book(tmp_path / "bad-range.epub")
    artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(artifact)
    access_path = _access_path(store, artifact.artifact_key)

    def overlap_package(manifest):
        manifest["articles"][0]["offset"] = manifest["package"]["offset"]

    _rewrite_access_zip(access_path, mutate_manifest=overlap_package)
    store.access_store.invalidate(artifact.artifact_key)

    with pytest.raises(EpubArtifactAccessCorruptError):
        store.load_access_article(
            artifact.artifact_key,
            0,
            source_path=source,
            expected_source_sha256=artifact.source_sha256,
            expected_source_item_id=artifact.source_item_id,
        )


def test_access_manifest_rejects_oversized_fragment_before_pread(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    source = _write_book(tmp_path / "oversized-range.epub")
    artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(artifact)
    access_path = _access_path(store, artifact.artifact_key)

    def oversize_article(manifest):
        manifest["articles"][0]["length"] = EPUB_ACCESS_MAX_FRAGMENT_BYTES + 1

    _rewrite_access_zip(access_path, mutate_manifest=oversize_article)
    store.access_store.invalidate(artifact.artifact_key)

    def fail_pread(*_args, **_kwargs):
        raise AssertionError("oversized fragment reached positional read")

    monkeypatch.setattr(store.access_store, "_pread_fragments", fail_pread)
    with pytest.raises(EpubArtifactAccessCorruptError):
        store.load_access_article(
            artifact.artifact_key,
            0,
            source_path=source,
            expected_source_sha256=artifact.source_sha256,
            expected_source_item_id=artifact.source_item_id,
        )


def test_access_reader_rejects_a_corrupt_exported_seek_index(tmp_path: Path) -> None:
    source = _write_book(tmp_path / "bad-index.epub")
    artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(artifact)
    access_path = _access_path(store, artifact.artifact_key)
    _rewrite_access_zip(access_path, index_bytes=b"not-an-index")
    store.access_store.invalidate(artifact.artifact_key)

    with pytest.raises(EpubArtifactAccessCorruptError):
        store.load_access_article(
            artifact.artifact_key,
            0,
            source_path=source,
            expected_source_sha256=artifact.source_sha256,
            expected_source_item_id=artifact.source_item_id,
        )


def test_access_reader_rejects_a_valid_index_from_another_gzip(tmp_path: Path) -> None:
    first_source = _write_book(tmp_path / "first-index.epub", prefix="First")
    second_source = _write_book(tmp_path / "second-index.epub", prefix="Second")
    first = _build(first_source)
    second = _build(second_source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(first)
    store.save(second)
    with ZipFile(_access_path(store, second.artifact_key)) as archive:
        wrong_index = archive.read("seek.gzidx")
    first_access = _access_path(store, first.artifact_key)
    _rewrite_access_zip(first_access, index_bytes=wrong_index)
    store.access_store.invalidate(first.artifact_key)

    with pytest.raises(EpubArtifactAccessCorruptError):
        store.load_access_article(
            first.artifact_key,
            0,
            source_path=first_source,
            expected_source_sha256=first.source_sha256,
            expected_source_item_id=first.source_item_id,
        )


def test_concurrent_access_publication_converges(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    source = _write_book(tmp_path / "concurrent-publish.epub")
    artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(artifact)
    artifact_path = _artifact_path(store, artifact.artifact_key)
    access_path = _access_path(store, artifact.artifact_key)
    access_path.unlink()
    store.access_store.invalidate(artifact.artifact_key)
    envelope_digest, _size, layout = store._artifact_envelope_digest(artifact)
    assert layout is not None

    barrier = Barrier(2)
    original_write = access_module._write_access_zip

    def synchronized_write(*args, **kwargs) -> None:
        original_write(*args, **kwargs)
        barrier.wait(timeout=10)

    monkeypatch.setattr(access_module, "_write_access_zip", synchronized_write)

    def publish() -> Path:
        access_store = access_module.EpubArtifactAccessStore(store.root)
        return access_store.publish(
            artifact,
            layout,
            artifact_path=artifact_path,
            envelope_sha256=envelope_digest.hex(),
        )

    with ThreadPoolExecutor(max_workers=2) as executor:
        published = list(executor.map(lambda _index: publish(), range(2)))

    assert published == [access_path, access_path]
    assert access_path.is_file()
    assert not list(store.root.rglob("*.access.tmp"))
    loaded = store.access_store.load_article(
        artifact.artifact_key,
        1,
        source_path=source,
        expected_source_sha256=artifact.source_sha256,
        expected_source_item_id=artifact.source_item_id,
        expected_build_fingerprint=artifact.build_fingerprint,
    )
    assert loaded is not None
    assert loaded.article["title"] == artifact.articles[1]["title"]


def test_access_reader_is_safe_under_concurrent_reads(tmp_path: Path) -> None:
    source = _write_book(tmp_path / "concurrent.epub")
    artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(artifact)

    def read(chapter_index: int) -> str:
        result = store.load_access_article(
            artifact.artifact_key,
            chapter_index,
            source_path=source,
            expected_source_sha256=artifact.source_sha256,
            expected_source_item_id=artifact.source_item_id,
        )
        assert result is not None
        return str(result.article["title"])

    indexes = [0, 1, 2] * 8
    with ThreadPoolExecutor(max_workers=8) as executor:
        titles = list(executor.map(read, indexes))

    assert titles == [f"Chapter {index + 1}" for index in indexes]


def test_missing_access_sidecar_falls_back_to_the_legacy_bundle(
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    source = _write_book(tmp_path / "missing-sidecar.epub")
    artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(artifact)
    file_ref = f"local-cache/{source.name}"
    expected = _provider(source, store, indexed_reads=False).fetch_sync(
        filename=file_ref,
        chapter_index=2,
        expected_artifact_key=artifact.artifact_key,
    )
    store.access_store.delete(artifact.artifact_key)
    _clear_provider_caches()

    with caplog.at_level(logging.INFO, logger=provider_module.__name__):
        actual = _provider(source, store, indexed_reads=True).fetch_sync(
            filename=file_ref,
            chapter_index=2,
            expected_artifact_key=artifact.artifact_key,
        )

    assert actual.model_dump(mode="json") == expected.model_dump(mode="json")
    fallback_record = next(
        record
        for record in caplog.records
        if "access_fallback_reason=missing_sidecar" in record.getMessage()
    )
    assert fallback_record.levelno == logging.INFO


def test_active_request_repair_does_not_build_access_sidecar(
    tmp_path: Path,
) -> None:
    source = _write_book(tmp_path / "request-repair.epub")
    artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(artifact)
    assert store.delete(artifact.artifact_key)
    _clear_provider_caches()

    repaired = _provider(source, store, indexed_reads=True).fetch_sync(
        filename=f"local-cache/{source.name}",
        chapter_index=1,
        expected_artifact_key=artifact.artifact_key,
    )

    assert repaired.metadata["artifact_key"] == artifact.artifact_key
    assert _artifact_path(store, artifact.artifact_key).is_file()
    assert not _access_path(store, artifact.artifact_key).exists()

    store.save(artifact)
    assert _access_path(store, artifact.artifact_key).is_file()


def test_native_read_failure_falls_back_to_the_legacy_bundle(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    source = _write_book(tmp_path / "native-fallback.epub")
    artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(artifact)
    file_ref = f"local-cache/{source.name}"
    expected = _provider(source, store, indexed_reads=False).fetch_sync(
        filename=file_ref,
        chapter_index=0,
        expected_artifact_key=artifact.artifact_key,
    )
    _clear_provider_caches()
    monkeypatch.setattr(access_module, "_indexed_gzip", None)
    monkeypatch.setattr(
        access_module,
        "_indexed_gzip_import_error",
        ImportError("native reader unavailable"),
    )

    actual = _provider(source, store, indexed_reads=True).fetch_sync(
        filename=file_ref,
        chapter_index=0,
        expected_artifact_key=artifact.artifact_key,
    )

    assert actual.model_dump(mode="json") == expected.model_dump(mode="json")


def test_save_repairs_a_corrupt_access_sidecar(tmp_path: Path) -> None:
    source = _write_book(tmp_path / "repair.epub")
    artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(artifact)
    access_path = _access_path(store, artifact.artifact_key)
    access_path.write_bytes(b"corrupt")
    store.access_store.invalidate(artifact.artifact_key)

    store.save(artifact)

    loaded = store.load_access_article(
        artifact.artifact_key,
        1,
        source_path=source,
        expected_source_sha256=artifact.source_sha256,
        expected_source_item_id=artifact.source_item_id,
    )
    assert loaded is not None
    assert loaded.selected_index == 1


def test_indexed_hit_log_contains_bounded_timing_fields(
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    source = _write_book(tmp_path / "access-log.epub")
    artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(artifact)
    _clear_provider_caches()

    with caplog.at_level(logging.INFO, logger=provider_module.__name__):
        _provider(source, store, indexed_reads=True).fetch_sync(
            filename=f"local-cache/{source.name}",
            chapter_index=1,
            expected_artifact_key=artifact.artifact_key,
        )

    record = next(
        record for record in caplog.records if "access_hit=true" in record.getMessage()
    )
    assert record.levelno == logging.INFO
    message = record.getMessage()
    for field in (
        "artifact_key=",
        "unit_index=1",
        "access_fallback_reason=none",
        "source_identity_ms=",
        "gzip_identity_ms=",
        "seek_index_import_ms=",
        "pread_ms=",
        "fragment_decode_ms=",
        "access_total_ms=",
        "bundle_projection_ms=",
        "fragment_bytes=",
        "provider_access_ms=",
        "provider_total_ms=",
    ):
        assert field in message


def test_source_digest_is_cached_by_file_version_for_indexed_reads(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    source = _write_book(tmp_path / "source-digest-cache.epub")
    artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(artifact)
    _clear_provider_caches()
    calls = 0
    original = provider_module.compute_source_sha256

    def count_digest(path):
        nonlocal calls
        calls += 1
        return original(path)

    monkeypatch.setattr(provider_module, "compute_source_sha256", count_digest)
    provider = _provider(source, store, indexed_reads=True)
    for chapter_index in (0, 1, 2):
        provider.fetch_sync(
            filename=f"local-cache/{source.name}",
            chapter_index=chapter_index,
            expected_artifact_key=artifact.artifact_key,
        )

    assert calls == 1


def test_native_access_failure_keeps_canonical_artifact_readable(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    source = _write_book(tmp_path / "native-unavailable.epub")
    artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    monkeypatch.setattr(access_module, "_indexed_gzip", None)
    monkeypatch.setattr(
        access_module,
        "_indexed_gzip_import_error",
        ImportError("native extension unavailable"),
    )

    store.save(artifact)

    assert _artifact_path(store, artifact.artifact_key).is_file()
    assert not _access_path(store, artifact.artifact_key).exists()
    assert store.load(artifact.artifact_key, source_path=source) is not None


def test_optional_layout_failure_keeps_canonical_artifact_readable(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    source = _write_book(tmp_path / "layout-failure.epub")
    artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")

    def fail_layout(*_args, **_kwargs):
        raise EpubArtifactCodecError("forced optional layout failure")

    monkeypatch.setattr(
        FilesystemEpubArtifactStore,
        "_completed_layout",
        staticmethod(fail_layout),
    )
    store.save(artifact)

    assert _artifact_path(store, artifact.artifact_key).is_file()
    assert not _access_path(store, artifact.artifact_key).exists()
    assert store.load(artifact.artifact_key, source_path=source) is not None


def test_publish_sample_failure_keeps_canonical_artifact_readable(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    source = _write_book(tmp_path / "sample-failure.epub")
    artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")

    def fail_sample(*_args, **_kwargs):
        raise EpubArtifactAccessCorruptError("forced sample failure")

    monkeypatch.setattr(store.access_store, "_validate_sampled_fragments", fail_sample)
    store.save(artifact)

    assert _artifact_path(store, artifact.artifact_key).is_file()
    assert not _access_path(store, artifact.artifact_key).exists()
    assert store.load(artifact.artifact_key, source_path=source) is not None
    assert not list(store.root.rglob("*.access.tmp"))


def test_access_build_failure_removes_temporary_sidecar(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    source = _write_book(tmp_path / "failed-access.epub")
    artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")

    def fail_build(*_args, **_kwargs):
        raise EpubArtifactAccessCorruptError("forced access failure")

    monkeypatch.setattr(access_module, "_build_seek_index", fail_build)
    store.save(artifact)

    assert store.load(artifact.artifact_key, source_path=source) is not None
    assert not _access_path(store, artifact.artifact_key).exists()
    assert not list(store.root.rglob("*.access.tmp"))


def test_gc_sweeps_stale_access_temporary_files(tmp_path: Path) -> None:
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    shard = store.root / "aa"
    shard.mkdir(parents=True)
    temporary = shard / ".stale.access.tmp"
    temporary.write_bytes(b"partial")
    os.utime(temporary, (1_000.0, 1_000.0))

    store.collect_garbage(
        protected_keys=set(),
        grace_seconds=10,
        now=1_100.0,
    )

    assert not temporary.exists()


def test_gc_removes_expired_orphan_sidecar_below_budget(tmp_path: Path) -> None:
    source = _write_book(tmp_path / "orphan.epub")
    artifact = _build(source)
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(artifact)
    artifact_path = _artifact_path(store, artifact.artifact_key)
    access_path = _access_path(store, artifact.artifact_key)
    artifact_path.unlink()
    os.utime(access_path, (1_000.0, 1_000.0))

    result = store.collect_garbage(
        protected_keys=set(),
        grace_seconds=10,
        max_bytes=10**9,
        now=1_100.0,
    )

    assert result.deleted == 1
    assert result.bytes_after == 0
    assert not access_path.exists()


def test_artifact_delete_removes_orphan_sidecar_and_cached_descriptor(
    tmp_path: Path,
) -> None:
    artifact = _build(_write_book(tmp_path / "delete-orphan.epub"))
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(artifact)
    artifact_path = _artifact_path(store, artifact.artifact_key)
    access_path = _access_path(store, artifact.artifact_key)
    assert store.access_store._cache
    artifact_path.unlink()

    assert not store.delete(artifact.artifact_key)
    assert not access_path.exists()
    assert not store.access_store._cache


def test_artifact_delete_and_gc_remove_access_sidecars(tmp_path: Path) -> None:
    first = _build(_write_book(tmp_path / "delete.epub", prefix="Delete"))
    second = _build(_write_book(tmp_path / "gc.epub", prefix="Garbage"))
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(first)
    store.save(second)

    assert store.delete(first.artifact_key)
    assert not _artifact_path(store, first.artifact_key).exists()
    assert not _access_path(store, first.artifact_key).exists()

    old_time = 1_000.0
    artifact_path = _artifact_path(store, second.artifact_key)
    access_path = _access_path(store, second.artifact_key)
    os.utime(artifact_path, (old_time, old_time))
    os.utime(access_path, (old_time, old_time))
    result = store.collect_garbage(
        protected_keys=set(),
        grace_seconds=10,
        now=old_time + 100,
    )

    assert result.deleted == 1
    assert not artifact_path.exists()
    assert not access_path.exists()
