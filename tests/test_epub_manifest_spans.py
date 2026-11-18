"""Delivery context parity without whole-directory or giant-descriptor models."""

from contextlib import ExitStack
from copy import deepcopy
import tracemalloc

from pydantic import ValidationError
import pytest

from app.services.content_providers.epub.artifact_codec import (
    EpubArtifactCodecError,
    canonical_json_bytes,
)
from app.services.content_providers.epub.delivery_manifest import (
    EpubDeliveryManifest,
    image_resource_key,
)
from app.services.content_providers.epub.fragment_index import CanonicalFragmentIndex
from app.services.content_providers.epub.manifest_spans import (
    bind_article_descriptor,
    validate_manifest,
)

REVISION = "a" * 64


def manifest():
    return {
        "artifact_key": REVISION,
        "source_item_id": "book",
        "articles": [{"title": "Chapter", "unit_model_version": 8}],
        "images": [],
    }


def image(path="OEBPS/image.png"):
    return {
        "path": path,
        "key": image_resource_key(path),
        "media_type": "image/png",
        "member": {
            "kind": "zip_member",
            "method": "stored",
            "offset": 123,
            "length": 3,
            "decoded_length": 3,
            "crc32": 123,
        },
    }


def open_index(tmp_path, name, value):
    source = tmp_path / (name + ".json")
    source.write_bytes(canonical_json_bytes(value))
    return CanonicalFragmentIndex(
        source, tmp_path / (name + ".sqlite"), max_index_bytes=8 * 1024**2
    )


@pytest.mark.parametrize(
    "patch",
    [
        {},
        {"format": "epub-resources", "format_version": 1},
        {"opf_dir": "OEBPS", "cover_key": None, "cover_variants": None},
        {"articles": [{}, {"title": "", "unit_model_version": 3}]},
        {"articles": []},
        {"images": [image()]},
        {"images": [image()], "cover_key": image()["key"]},
        {
            "images": [
                {
                    **image(),
                    "member": None,
                    "prepared": {"sha256": "b" * 64, "size_bytes": 200},
                }
            ]
        },
        {"source_item_id": "文" * 512},
        {"opf_dir": "文" * 65535},
        {"images": [image("文" * 65535)]},
        {"articles": [{"unit_model_version": 10**4299}]},
    ],
)
def test_valid_manifest_models_keep_header_and_descriptor_shapes(tmp_path, patch):
    value = {**manifest(), **patch}
    oracle = EpubDeliveryManifest.model_validate_json(canonical_json_bytes(value))
    with open_index(tmp_path, "directory", value) as index:
        result = validate_manifest(index)
        assert result.artifact_key == oracle.artifact_key
        assert result.source_item_id == oracle.source_item_id
        assert result.opf_dir == oracle.opf_dir
        assert result.article_count == len(oracle.articles)
        assert result.articles == index.field(index.root, "articles")
    assert not (tmp_path / "directory.sqlite").exists()


@pytest.mark.parametrize(
    "patch",
    [
        {"format": "future"},
        {"format_version": 2},
        {"artifact_key": "A" * 64},
        {"source_item_id": ""},
        {"source_item_id": "x" * 513},
        {"source_item_id": 1},
        {"opf_dir": "../unsafe"},
        {"opf_dir": None},
        {"opf_dir": "x" * 65536},
        {"unknown": "value"},
        {"cover_key": 1},
        {"cover_key": "missing"},
        {"articles": None},
        {"articles": {}},
        {"articles": [None]},
        {"articles": [{"text": "Not a descriptor."}]},
        {"articles": [{"title": None}]},
        {"articles": [{"title": 1}]},
        {"articles": [{"unit_model_version": True}]},
        {"articles": [{"unit_model_version": 1.0}]},
        {"articles": [{"unit_model_version": "8"}]},
        {"articles": [{"unit_model_version": 0}]},
        {"articles": [{}] * 10001},
        {"images": None},
        {"images": [image(), image()]},
        {"images": [None]},
        {"images": [{**image(), "key": "wrong"}]},
        {"images": [{**image(), "media_type": "text/plain"}]},
        {"images": [{**image(), "unknown": 1}]},
        {"images": [{**image(), "member": None}]},
        {"images": [{**image(), "prepared": {"sha256": "b" * 64, "size_bytes": 1}}]},
        {"cover_variants": {}},
    ],
)
def test_invalid_fields_match_whole_manifest_validation(tmp_path, patch):
    value = {**manifest(), **patch}
    with pytest.raises(ValidationError):
        EpubDeliveryManifest.model_validate_json(canonical_json_bytes(value))
    with open_index(tmp_path, "directory", value) as index:
        with pytest.raises(EpubArtifactCodecError):
            validate_manifest(index)
        assert index.connection.execute("SELECT 1").fetchone()[0] == 1


@pytest.mark.parametrize(
    "name", ["artifact_key", "source_item_id", "articles", "images"]
)
def test_required_manifest_fields_are_not_defaulted(tmp_path, name):
    value = manifest()
    del value[name]
    with pytest.raises(ValidationError):
        EpubDeliveryManifest.model_validate_json(canonical_json_bytes(value))
    with open_index(tmp_path, "directory", value) as index:
        with pytest.raises(EpubArtifactCodecError):
            validate_manifest(index)


@pytest.mark.parametrize(
    "changes,accepted",
    [
        ({}, True),
        ({"unit_model_version": None}, True),
        ({"unit_model_version": 8.0}, True),
        ({"unit_model_version": "8"}, False),
        ({"start_fragment": None}, True),
        ({"document_path": None}, False),
        ({"title": "Another"}, False),
        ({"title": None}, False),
        ({"document_path": "different.xhtml"}, False),
        ({"end_fragment": "new"}, False),
        ({"unknown": {"giant_or_unused": [1, 2, 3]}}, True),
    ],
)
def test_selected_descriptor_binding_preserves_null_defaults_and_numeric_equality(
    tmp_path, changes, accepted
):
    descriptor = {
        "title": "Chapter",
        "unit_model_version": 8,
        "document_path": "OEBPS/chapter.xhtml",
    }
    value = {**manifest(), "articles": [descriptor]}
    chapter = {**deepcopy(descriptor), **changes, "blocks": []}
    with (
        open_index(tmp_path, "directory", value) as directory,
        open_index(tmp_path, "chapter", chapter) as article,
    ):
        spans = validate_manifest(directory)
        if accepted:
            result = bind_article_descriptor(
                directory, spans, article, chapter_index=0, artifact_key=REVISION
            )
            assert result == directory.child_at(spans.articles, 0)
        else:
            with pytest.raises(EpubArtifactCodecError):
                bind_article_descriptor(
                    directory, spans, article, chapter_index=0, artifact_key=REVISION
                )


@pytest.mark.parametrize(
    "chapter_index,revision", [(-1, REVISION), (1, REVISION), (0, "f" * 64)]
)
def test_wrong_revision_and_nonexistent_chapters_fail_closed(
    tmp_path, chapter_index, revision
):
    value = manifest()
    with (
        open_index(tmp_path, "directory", value) as directory,
        open_index(tmp_path, "chapter", value["articles"][0]) as article,
    ):
        spans = validate_manifest(directory)
        with pytest.raises(EpubArtifactCodecError):
            bind_article_descriptor(
                directory,
                spans,
                article,
                chapter_index=chapter_index,
                artifact_key=revision,
            )


def test_binding_requires_version_even_when_manifest_allows_missing_descriptor_fields(
    tmp_path,
):
    value = {**manifest(), "articles": [{"title": "Chapter"}]}
    with (
        open_index(tmp_path, "directory", value) as directory,
        open_index(tmp_path, "chapter", value["articles"][0]) as article,
    ):
        spans = validate_manifest(directory)
        with pytest.raises(EpubArtifactCodecError):
            bind_article_descriptor(
                directory, spans, article, chapter_index=0, artifact_key=REVISION
            )


@pytest.mark.parametrize("short_side", ["chapter", "directory", "both"])
@pytest.mark.parametrize("mismatch", [False, True])
def test_descriptor_binding_compares_streams_independently_of_short_read_boundaries(
    tmp_path, short_side, mismatch
):
    title = "An unchanged canonical title 文" * 3000
    value = {**manifest(), "articles": [{"title": title, "unit_model_version": 8}]}
    chapter = {
        **value["articles"][0],
        "title": title[:-1] + "字" if mismatch else title,
    }

    class ShortReader:
        def __init__(self, file, maximum):
            self.file, self.maximum = file, maximum

        def seek(self, offset):
            return self.file.seek(offset)

        def read(self, maximum):
            return self.file.read(min(maximum, self.maximum))

    with (
        open_index(tmp_path, "directory", value) as directory,
        open_index(tmp_path, "chapter", chapter) as article,
    ):
        spans = validate_manifest(directory)
        if short_side in ("chapter", "both"):
            article._compare = ShortReader(article._compare, 7)
        if short_side in ("directory", "both"):
            directory._compare = ShortReader(directory._compare, 11)
        if mismatch:
            with pytest.raises(EpubArtifactCodecError):
                bind_article_descriptor(
                    directory, spans, article, chapter_index=0, artifact_key=REVISION
                )
        else:
            assert bind_article_descriptor(
                directory, spans, article, chapter_index=0, artifact_key=REVISION
            ) == directory.child_at(spans.articles, 0)


def test_giant_shared_descriptor_title_is_validated_and_bound_without_hydration(
    tmp_path,
):
    part = b"A title " * 4096
    for name in ("directory", "chapter"):
        with (tmp_path / (name + ".json")).open("wb") as output:
            if name == "directory":
                output.write(b'{"articles":[')
            output.write(b'{"title":"')
            for _ in range(256):
                output.write(part)
            output.write(b'","unit_model_version":8}')
            if name == "directory":
                output.write(
                    b'],"artifact_key":"'
                    + REVISION.encode()
                    + b'","images":[],"source_item_id":"book"}'
                )
    tracemalloc.start()
    try:
        with ExitStack() as owners:
            directory, article = [
                owners.enter_context(
                    CanonicalFragmentIndex(
                        tmp_path / (name + ".json"),
                        tmp_path / (name + ".sqlite"),
                        max_index_bytes=128 * 1024,
                    )
                )
                for name in ("directory", "chapter")
            ]
            spans = validate_manifest(directory)
            bind_article_descriptor(
                directory, spans, article, chapter_index=0, artifact_key=REVISION
            )
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert peak < 4 * 1024**2
    assert not list(tmp_path.glob("*.sqlite"))
