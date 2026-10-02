import copy
from dataclasses import dataclass, replace
from functools import partial
import gzip
import hashlib
import json
import pickle
from pathlib import Path
import tracemalloc

import pytest

from app.services.content.core.bundle_projection import build_core_bundle_payload
from app.services.content.core.reading_cache_projection import project_reading_core
from app.services.content.core.zip_members import iter_zip_member_bytes
from app.services.content.reading import book_conversion_service, epub_index_builder
from app.services.content.reading import epub_import_builder as builder
from app.services.content.reading import epub_relocation as relocation
from app.services.content.reading.epub_import_publication import (
    load_epub_import_candidate,
)
from app.services.content_providers.epub import artifact as artifact_module
from app.services.content_providers.epub import artifact_codec as codec
from app.services.content_providers.epub import package_reader
from app.services.content_providers.epub.artifact_store import (
    FilesystemEpubArtifactStore,
)
from app.services.content_providers.epub.core_projection import project_epub_bundle
from app.services.content_providers.epub.delivery_manifest import (
    article_descriptor,
    image_aliases,
    prepared_image_name,
)
from app.services.content_providers.epub.scratch import DiskText, EpubScratch
from app.services.content_providers.epub.toc_metadata import project_epub_toc
from app.services.content_providers.epub.types import EpubTocItem
from app.services.content_providers.epub_provider import EpubLoadResult, EpubProvider
from app.services.core.managed_storage import StorageError
from app.services.core.process_isolation import run_in_fresh_process
from app.services.core.source_id import build_epub_source_id
from tests.test_epub_artifact_access import _artifact_path, _build
from tests.test_epub_import_builder import image_book


@dataclass
class RetainedBook:
    canonical: Path
    render: Path
    artifact: object
    encoded: bytes
    compressed: bytes
    render_bytes: bytes
    image: bytes
    entries: tuple[dict, ...]
    report: dict
    cores: dict
    filename: str = "local-cache/retained-conversion.epub"

    def arguments(self):
        return {
            "artifact_key": self.artifact.artifact_key,
            "filename": self.filename,
            "entries": self.entries,
            "parse_quality_status": "warning",
            "parse_report": self.report,
        }


def _seal(artifact):
    key = codec.compute_artifact_key(artifact)
    report = {**artifact.parse_report, "artifact_key": key}
    return replace(
        artifact,
        artifact_key=key,
        parse_report=report,
        articles=tuple(
            {**article, "artifact_key": key, "parse_report": report}
            for article in artifact.articles
        ),
    )


def _wire_core(bundle, include_sentences):
    return project_reading_core(
        build_core_bundle_payload(bundle, include_sentences)
    ).model_dump(mode="json", exclude_none=True)


def _retained(tmp_path, *, alternate_codec=False, unit_version=3):
    render, image = image_book(
        tmp_path / "retained.epub", alternate_codec=alternate_codec
    )
    original = _build(render)
    # Retained canonical metadata deliberately differs from today's source parser.
    package = replace(
        original.package,
        title="Retained title, not the render OPF title",
        toc=[EpubTocItem("old-toc", "Retained navigation", "Text/chapter-1.xhtml")],
    )
    artifact = _seal(
        replace(
            original,
            package=package,
            source_item_id="retained-stable-book",
            unit_model_version=unit_version,
            parser_schema_version=1,
            index_schema_version=1,
            build_fingerprint=hashlib.sha256(
                b"old parser and build recipe"
            ).hexdigest(),
            articles=tuple(
                {
                    **article,
                    "source_item_id": "retained-stable-book",
                    "unit_model_version": unit_version,
                    "parser_schema_version": 1,
                    "index_schema_version": 1,
                }
                for article in original.articles
            ),
            parse_report={"quality_status": "warning", "retained_diagnostic": [3, 1]},
        )
    )
    store = FilesystemEpubArtifactStore(tmp_path / "legacy-store")
    store.save(artifact, publish_access=False)
    canonical = _artifact_path(store, artifact.artifact_key)
    encoded = b"".join(codec.iter_artifact_envelope_bytes(artifact))
    assert gzip.decompress(canonical.read_bytes()) == encoded
    filename = RetainedBook.filename
    # Freeze detached SQL values BEFORE relocation. They intentionally are not
    # today's projection order/presentation and include retained opaque metadata.
    projected = epub_index_builder.build_epub_artifact_index_candidate(
        artifact, filename=filename
    )
    entries = tuple(copy.deepcopy(projected.entries[index]) for index in (2, 0, 1))
    for entry in entries:
        entry["title"] = f"Historical SQL title {entry['unit_index']}"
        entry["detail_json"]["legacy_extra"] = {"exact": [None, False, "旧", 1.25]}
    provider = EpubProvider(artifact_store=store, indexed_gzip_reads_enabled=False)
    load = EpubLoadResult(
        filename, package, artifact.articles, artifact.parse_report, artifact
    )
    cores = {
        (index, sentences): _wire_core(
            provider.project_admitted_article(load, chapter_index=index), sentences
        )
        for index in range(3)
        for sentences in (False, True)
    }
    return RetainedBook(
        canonical,
        render,
        artifact,
        encoded,
        canonical.read_bytes(),
        render.read_bytes(),
        image,
        entries,
        copy.deepcopy(dict(artifact.parse_report)),
        cores,
    )


def _forbidden(*args, **kwargs):
    raise AssertionError(
        "relocation attempted parsing, discovery, projection or whole hydration"
    )


def _fence(monkeypatch):
    for module, names in (
        (
            artifact_module,
            (
                "build_parsed_epub_artifact",
                "parse_epub_document",
                "project_artifact_articles",
            ),
        ),
        (
            codec,
            (
                "artifact_from_envelope",
                "artifact_article_from_payload",
                "iter_artifact_envelope_bytes",
            ),
        ),
        (
            builder,
            (
                "build_epub_import_candidate",
                "build_parsed_epub_artifact",
                "build_epub_artifact_index_candidate",
                "read_epub_package",
            ),
        ),
        (
            epub_index_builder,
            ("build_epub_index_candidate", "build_epub_artifact_index_candidate"),
        ),
        (package_reader, ("read_epub_package",)),
        (book_conversion_service, ("ensure_local_book_epub",)),
        (
            EpubProvider,
            (
                "__init__",
                "_load_epub",
                "resolve_filename",
                "list_books",
                "get_articles",
            ),
        ),
        (FilesystemEpubArtifactStore, ("load", "save")),
        (gzip, ("decompress",)),
    ):
        for name in names:
            monkeypatch.setattr(module, name, _forbidden)


@pytest.mark.parametrize("alternate_codec", [False, True])
@pytest.mark.parametrize("unit_version", [1, 3])
def test_retained_envelope_entries_members_and_ordinary_cores_are_exact(
    tmp_path, monkeypatch, alternate_codec, unit_version
):
    book = _retained(
        tmp_path, alternate_codec=alternate_codec, unit_version=unit_version
    )
    expected_entries = copy.deepcopy(book.entries)
    expected_descriptors = tuple(
        article_descriptor(a, unit_model_version=unit_version)
        for a in book.artifact.articles
    )
    output = tmp_path / "candidate"
    with monkeypatch.context() as fence:
        _fence(fence)
        summary = relocation.build_epub_relocation_candidate(
            book.canonical, book.render, output, **book.arguments()
        )
    assert isinstance(summary, builder.EpubImportSummary)
    assert len(pickle.dumps(summary)) < 1024
    assert summary.unit_count == 3
    assert summary.source_item_id == "retained-stable-book"
    assert book.entries == expected_entries
    candidate = load_epub_import_candidate(output)
    assert candidate.index.entries == expected_entries
    assert candidate.index.parse_report == book.report
    assert candidate.index.parse_quality_status == "warning"
    assert candidate.index.title == book.artifact.package.title
    assert candidate.index.article_count == 3
    assert candidate.resources.articles == expected_descriptors
    assert candidate.index.render_size == len(book.render_bytes)
    assert (
        candidate.index.render_sha256 == hashlib.sha256(book.render_bytes).hexdigest()
    )
    packed = (output / builder.PACK_NAME).read_bytes()
    assert gzip.decompress(packed) == book.encoded
    assert candidate.packed.gzip_sha256 == hashlib.sha256(packed).hexdigest()
    assert candidate.packed.envelope_sha256 == hashlib.sha256(book.encoded).hexdigest()
    for field in (
        "artifact_key",
        "artifact_format_version",
        "build_fingerprint",
        "source_sha256",
        "source_item_id",
        "parser_schema_version",
        "unit_model_version",
        "index_schema_version",
    ):
        assert getattr(candidate.packed, field) == getattr(book.artifact, field)
    fragments = {}
    for member in candidate.packed.members:
        decoded = gzip.decompress(packed[member.offset : member.offset + member.length])
        assert (
            decoded
            == book.encoded[
                member.decoded_offset : member.decoded_offset + member.decoded_length
            ]
        )
        assert hashlib.sha256(decoded).hexdigest() == member.sha256
        if member.kind != "envelope":
            fragments[member.kind, member.ordinal] = json.loads(decoded)
    # Rich documents also survived: compare the full original envelope, not a
    # re-projected article-only representation, then use selected members alone.
    assert json.loads(gzip.decompress(packed))["payload"]["documents"]
    package = codec.epub_package_from_payload(fragments["package", None])
    toc = project_epub_toc(
        package, candidate.resources.articles, source_item_id=summary.source_item_id
    )
    for entry in candidate.index.entries:
        ordinal = entry["unit_index"]
        assert entry["source_id"] == build_epub_source_id(
            summary.source_item_id, ordinal, unit_model_version=unit_version
        )
        article = codec.artifact_article_from_payload(
            fragments["article", ordinal], artifact_key=summary.artifact_key
        )
        bundle = project_epub_bundle(
            article,
            filename=book.filename,
            source_item_id=summary.source_item_id,
            chapter_index=ordinal,
            total_chapters=3,
            toc=toc,
        )
        for sentences in (False, True):
            assert _wire_core(bundle, sentences) == book.cores[ordinal, sentences]
    [image] = candidate.resources.images
    assert image.path == "OEBPS/Images/封面.png"
    assert candidate.resources.cover_key == image.key
    assert image_aliases(candidate.resources.images, candidate.resources.opf_dir) == {
        alias: image.key
        for alias in ("OEBPS/Images/封面.png", "Images/封面.png", "封面.png")
    }
    expected_files = {
        builder.PACK_NAME,
        builder.MAP_NAME,
        builder.INDEX_NAME,
        builder.RESOURCE_NAME,
        "cover-thumb.webp",
        "cover-large.webp",
    }
    if alternate_codec:
        assert image.member is None
        assert (output / prepared_image_name(image.key)).read_bytes() == book.image
        assert image.prepared.sha256 == hashlib.sha256(book.image).hexdigest()
        expected_files.add(prepared_image_name(image.key))
    else:
        assert image.prepared is None
        member = image.member
        assert (
            b"".join(
                iter_zip_member_bytes(
                    [book.render_bytes[member.offset : member.offset + member.length]],
                    member,
                )
            )
            == book.image
        )
    assert candidate.resources.cover_variants is not None
    for name, variant in candidate.resources.cover_variants.images():
        data = (output / f"{name}.webp").read_bytes()
        assert (len(data), hashlib.sha256(data).hexdigest()) == (
            variant.size_bytes,
            variant.sha256,
        )
        assert (variant.width, variant.height) == (3, 5)
    assert {path.name for path in output.iterdir()} == expected_files
    assert book.canonical.read_bytes() == book.compressed
    assert book.render.read_bytes() == book.render_bytes


def test_approved_subset_keeps_order_and_full_descriptor_count(tmp_path):
    book = _retained(tmp_path)
    entries = book.entries[:2]  # Retained ordinals 2, 0; no current eligibility pass.
    output = tmp_path / "candidate"
    summary = relocation.build_epub_relocation_candidate(
        book.canonical,
        book.render,
        output,
        **{**book.arguments(), "entries": entries},
    )
    candidate = load_epub_import_candidate(output)
    assert summary.unit_count == 2
    assert candidate.index.entries == entries
    assert candidate.index.article_count == len(candidate.resources.articles) == 3
    assert gzip.decompress((output / builder.PACK_NAME).read_bytes()) == book.encoded


def test_retained_resource_manifest_is_not_replaced_by_current_opf(
    tmp_path, monkeypatch
):
    book = _retained(tmp_path)
    # Legacy metadata omitted an image that the current render OPF advertises.
    # Relocation must preserve that omission instead of repairing/re-parsing it.
    package = book.artifact.package
    manifest = {
        key: value
        for key, value in package.manifest.items()
        if not (value.media_type or "").startswith("image/")
    }
    artifact = _seal(
        replace(
            book.artifact,
            package=replace(
                package,
                manifest=manifest,
                resources_by_path={
                    value.normalized_path: value for value in manifest.values()
                },
                cover_resource_id=None,
            ),
        )
    )
    store = FilesystemEpubArtifactStore(tmp_path / "omitted-image-store")
    store.save(artifact, publish_access=False)
    expected = b"".join(codec.iter_artifact_envelope_bytes(artifact))
    entries = copy.deepcopy(book.entries)
    for entry in entries:
        entry["detail_json"]["artifact_key"] = artifact.artifact_key
    args = {
        **book.arguments(),
        "entries": entries,
        "artifact_key": artifact.artifact_key,
        "parse_report": dict(artifact.parse_report),
    }
    output = tmp_path / "candidate"
    with monkeypatch.context() as fence:
        _fence(fence)
        relocation.build_epub_relocation_candidate(
            _artifact_path(store, artifact.artifact_key), book.render, output, **args
        )
    candidate = load_epub_import_candidate(output)
    assert candidate.resources.images == ()
    assert candidate.resources.cover_key is None
    assert candidate.resources.cover_variants is None
    assert {path.name for path in output.iterdir()} == {
        builder.PACK_NAME,
        builder.MAP_NAME,
        builder.RESOURCE_NAME,
        builder.INDEX_NAME,
    }
    assert gzip.decompress((output / builder.PACK_NAME).read_bytes()) == expected
    assert book.render.read_bytes() == book.render_bytes


@pytest.mark.asyncio
async def test_fresh_worker_returns_summary_only(tmp_path):
    book = _retained(tmp_path)
    output = tmp_path / "worker-candidate"
    summary = await run_in_fresh_process(
        partial(relocation.build_epub_relocation_candidate, **book.arguments()),
        book.canonical,
        book.render,
        output,
        timeout_seconds=60,
        max_rss_bytes=768 * 1024 * 1024,
    )
    assert summary == builder.EpubImportSummary(
        book.artifact.artifact_key, "retained-stable-book", 3
    )
    assert len(pickle.dumps(summary)) < 1024
    assert load_epub_import_candidate(output).index.entries == book.entries


@pytest.mark.parametrize("failure", ["crc", "truncated", "key", "render"])
def test_wrong_or_corrupt_retained_inputs_fail_closed(tmp_path, failure):
    book = _retained(tmp_path)
    args = book.arguments()
    if failure == "crc":
        data = bytearray(book.compressed)
        data[-8] ^= 1
        book.canonical.write_bytes(data)
    elif failure == "truncated":
        book.canonical.write_bytes(book.compressed[:-5])
    elif failure == "key":
        args["artifact_key"] = "f" * 64
    else:
        book.render.write_bytes(book.render_bytes + b"not the retained render")
    before = (book.canonical.read_bytes(), book.render.read_bytes())
    output = tmp_path / "candidate"
    with pytest.raises(
        (
            builder.EpubImportError,
            codec.EpubArtifactCodecError,
            gzip.BadGzipFile,
            EOFError,
        )
    ):
        relocation.build_epub_relocation_candidate(
            book.canonical, book.render, output, **args
        )
    assert not output.exists()
    assert (book.canonical.read_bytes(), book.render.read_bytes()) == before


@pytest.mark.parametrize(
    "failure",
    [
        "item",
        "version",
        "ordinal",
        "bool",
        "key",
        "type",
        "duplicate",
        "suffix",
        "leading_zero",
        "explicit_v1_marker",
        "empty",
    ],
)
def test_sql_entry_identity_must_bind_exact_original_members(tmp_path, failure):
    book = _retained(tmp_path, unit_version=1 if failure == "explicit_v1_marker" else 3)
    entries = copy.deepcopy(book.entries)
    entry = entries[0]
    if failure == "item":
        entry["source_id"] = "epub:other@u3:2"
    elif failure == "version":
        entry["source_id"] = "epub:retained-stable-book@u8:2"
    elif failure == "ordinal":
        entry["unit_index"] = 100
        entry["source_id"] = "epub:retained-stable-book@u3:100"
    elif failure == "bool":
        entry["unit_index"] = True
    elif failure == "key":
        entry["detail_json"]["artifact_key"] = "f" * 64
    elif failure == "type":
        entry["source_type"] = "pdf"
    elif failure == "duplicate":
        entries = (entry, entry)
    elif failure == "suffix":
        entry["source_id"] += ":ignored-by-permissive-parser"
    elif failure == "leading_zero":
        entry["source_id"] = "epub:retained-stable-book@u3:02"
    elif failure == "explicit_v1_marker":
        entry["source_id"] = "epub:retained-stable-book@u1:2"
    else:
        entries = ()
    output = tmp_path / "candidate"
    with pytest.raises(builder.EpubImportError):
        relocation.build_epub_relocation_candidate(
            book.canonical,
            book.render,
            output,
            **{**book.arguments(), "entries": entries},
        )
    assert not output.exists()
    assert book.canonical.read_bytes() == book.compressed
    assert book.render.read_bytes() == book.render_bytes


@pytest.mark.parametrize(
    "limit", ["MAX_PACKAGE_BYTES", "MAX_INDEX_BYTES", "MAX_RESOURCE_BYTES", "MAX_UNITS"]
)
def test_metadata_capacity_is_finite_and_cleans_owned_outputs(
    tmp_path, monkeypatch, limit
):
    book = _retained(tmp_path)
    monkeypatch.setattr(relocation, limit, 1)
    if limit == "MAX_PACKAGE_BYTES":
        # Capacity must refuse BEFORE hydrating a package model.
        monkeypatch.setattr(relocation, "epub_package_from_payload", _forbidden)
        monkeypatch.setattr(relocation, "_Decoder", _forbidden)
    output = tmp_path / "candidate"
    with pytest.raises(builder.EpubImportError) as caught:
        relocation.build_epub_relocation_candidate(
            book.canonical, book.render, output, **book.arguments()
        )
    assert caught.value.code in {
        "content.candidate_metadata_limit",
        "content.too_many_units",
    }
    assert not output.exists()
    assert book.canonical.read_bytes() == book.compressed
    assert book.render.read_bytes() == book.render_bytes


@pytest.mark.parametrize("target", ["canonical", "render"])
def test_fingerprints_detect_late_same_size_mutation(tmp_path, monkeypatch, target):
    book = _retained(tmp_path)
    prepare = relocation.prepare_epub_images
    changed = getattr(book, target)
    mutated = None

    def mutate(*args, **kwargs):
        nonlocal mutated
        result = prepare(*args, **kwargs)
        mutated = bytearray(changed.read_bytes())
        mutated[4 if target == "canonical" else -1] ^= 1
        changed.write_bytes(mutated)
        return result

    monkeypatch.setattr(relocation, "prepare_epub_images", mutate)
    output = tmp_path / "candidate"
    with pytest.raises(builder.EpubImportError, match="content.source_changed"):
        relocation.build_epub_relocation_candidate(
            book.canonical, book.render, output, **book.arguments()
        )
    assert not output.exists()
    assert changed.read_bytes() == mutated  # Cleanup never restores/deletes an input.
    other = book.render if target == "canonical" else book.canonical
    assert other.read_bytes() == (
        book.render_bytes if target == "canonical" else book.compressed
    )


@pytest.mark.parametrize(
    "kind", ["directory", "file", "canonical", "render", "input_parent"]
)
def test_preexisting_destinations_and_input_roots_are_never_removed(tmp_path, kind):
    book = _retained(tmp_path)
    destination = tmp_path / "existing"
    if kind == "directory":
        destination.mkdir()
        (destination / "keep").write_bytes(b"preexisting")
    elif kind == "file":
        destination.write_bytes(b"preexisting")
    elif kind == "input_parent":
        destination = tmp_path
    else:
        destination = getattr(book, kind)
    with pytest.raises((FileExistsError, builder.EpubImportError)):
        relocation.build_epub_relocation_candidate(
            book.canonical, book.render, destination, **book.arguments()
        )
    assert destination.exists()
    assert book.canonical.read_bytes() == book.compressed
    assert book.render.read_bytes() == book.render_bytes
    if kind == "file":
        assert destination.read_bytes() == b"preexisting"
    elif kind == "directory":
        assert (destination / "keep").read_bytes() == b"preexisting"


def test_image_failure_removes_only_new_partial_candidate(tmp_path, monkeypatch):
    book = _retained(tmp_path, alternate_codec=True)
    prepare = relocation.prepare_epub_images

    def fail_after_files(*args, **kwargs):
        prepare(*args, **kwargs)
        raise OSError("injected owned workspace failure")

    monkeypatch.setattr(relocation, "prepare_epub_images", fail_after_files)
    output = tmp_path / "candidate"
    with pytest.raises(OSError, match="injected"):
        relocation.build_epub_relocation_candidate(
            book.canonical, book.render, output, **book.arguments()
        )
    assert not output.exists()
    assert book.canonical.read_bytes() == book.compressed
    assert book.render.read_bytes() == book.render_bytes


def test_package_member_uses_exact_mapped_gzip_validation(tmp_path, monkeypatch):
    book = _retained(tmp_path)
    repack = relocation.repack_canonical_artifact

    def wrong_fragment_digest(*args, **kwargs):
        packed = repack(*args, **kwargs)
        return packed.model_copy(
            update={
                "members": tuple(
                    member.model_copy(update={"sha256": "f" * 64})
                    if member.kind == "package"
                    else member
                    for member in packed.members
                )
            }
        )

    monkeypatch.setattr(relocation, "repack_canonical_artifact", wrong_fragment_digest)
    output = tmp_path / "candidate"
    with pytest.raises(StorageError):
        relocation.build_epub_relocation_candidate(
            book.canonical, book.render, output, **book.arguments()
        )
    assert not output.exists()


def test_large_retained_text_is_streamed_without_chapter_hydration(
    tmp_path, monkeypatch
):
    book = _retained(tmp_path)
    scratch = EpubScratch()
    text = scratch.joined_text(
        'Text with "quotes" and 中文. ' * 40 for _ in range(6000)
    )
    artifact = _seal(
        replace(
            book.artifact,
            articles=(
                {**book.artifact.articles[0], "full_text": text},
                *book.artifact.articles[1:],
            ),
        )
    )
    store = FilesystemEpubArtifactStore(tmp_path / "large-store")
    store.save(artifact, publish_access=False)
    canonical = _artifact_path(store, artifact.artifact_key)
    args = book.arguments()
    args["artifact_key"] = artifact.artifact_key
    args["parse_report"] = dict(artifact.parse_report)
    args["entries"] = copy.deepcopy(book.entries)
    for entry in args["entries"]:
        entry["detail_json"]["artifact_key"] = artifact.artifact_key
    output = tmp_path / "large-candidate"
    _fence(monkeypatch)
    monkeypatch.setattr(DiskText, "__str__", _forbidden)
    preparation_peaks = []

    def checked_metadata_load(path):
        preparation_peaks.append(tracemalloc.get_traced_memory()[1])
        return load_epub_import_candidate(path)

    monkeypatch.setattr(relocation, "load_epub_import_candidate", checked_metadata_load)
    tracemalloc.start()
    try:
        relocation.build_epub_relocation_candidate(
            canonical, book.render, output, **args
        )
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    candidate = load_epub_import_candidate(output)
    member = next(
        m for m in candidate.packed.members if m.kind == "article" and m.ordinal == 0
    )
    assert member.decoded_length > 6 * 1024 * 1024
    assert len(preparation_peaks) == 1
    assert preparation_peaks[0] < 3 * 1024 * 1024
    # The reused strict loader's read(MAX_INDEX_BYTES + 1) briefly allocates its
    # fixed metadata ceiling even for tiny files. It never reads a chapter.
    assert peak < builder.MAX_INDEX_BYTES + 3 * 1024 * 1024
    assert not list(output.glob("*.access.zip"))
    assert not list(output.glob("*chapter*"))
