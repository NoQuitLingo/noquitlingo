"""Retain historical missing-image 404s without changing canonical content."""

import copy
from dataclasses import replace
import gzip
import posixpath

import pytest

from app.models.content.content_schemas import ContentBlock
from app.services.content.core.zip_members import ZipMemberError, ZipMemberMissingError
from app.services.content.reading import epub_import_builder as builder
from app.services.content.reading.epub_import_publication import (
    load_epub_import_candidate,
)
from app.services.content.reading.epub_relocation import build_epub_relocation_candidate
from app.services.content_providers.epub.artifact_codec import (
    iter_artifact_envelope_bytes,
)
from app.services.content_providers.epub.artifact_store import (
    FilesystemEpubArtifactStore,
)
from app.services.content_providers.epub.delivery_manifest import image_aliases
from app.services.content_providers.epub.types import EpubManifestResource
from app.services.content_providers.epub_provider import EpubLoadResult, EpubProvider
from tests.test_epub_artifact_access import _artifact_path
from tests.test_epub_relocation import _fence, _retained, _seal, _wire_core


MISSING_PATH = "OEBPS/Images/absent.png"


def with_missing_image(artifact, *, path=MISSING_PATH, referenced=False, cover=False):
    resource = EpubManifestResource(
        item_id="absent-image",
        href=posixpath.relpath(path, artifact.package.opf_dir),
        normalized_path=path,
        media_type="image/png",
    )
    package = replace(
        artifact.package,
        manifest={**artifact.package.manifest, resource.item_id: resource},
        resources_by_path={**artifact.package.resources_by_path, path: resource},
        cover_resource_id=resource.item_id
        if cover
        else artifact.package.cover_resource_id,
    )
    articles = [dict(article) for article in artifact.articles]
    if referenced:
        articles[0]["blocks"] = [
            *articles[0]["blocks"],
            ContentBlock(
                type="image",
                image_path=path,
                alt="Retained unavailable illustration",
            ),
        ]
    return _seal(replace(artifact, package=package, articles=tuple(articles)))


def _inputs(tmp_path, *, path=MISSING_PATH, referenced=False, cover=False):
    book = _retained(tmp_path)
    artifact = with_missing_image(
        book.artifact, path=path, referenced=referenced, cover=cover
    )
    store = FilesystemEpubArtifactStore(tmp_path / "dangling-store")
    store.save(artifact, publish_access=False)
    canonical = _artifact_path(store, artifact.artifact_key)
    entries = copy.deepcopy(book.entries)
    for entry in entries:
        entry["detail_json"]["artifact_key"] = artifact.artifact_key
    arguments = {
        **book.arguments(),
        "artifact_key": artifact.artifact_key,
        "entries": entries,
        "parse_report": dict(artifact.parse_report),
    }
    return book, artifact, canonical, arguments


@pytest.mark.parametrize("referenced", [False, True])
def test_absent_noncover_retains_original_content_and_unavailable_aliases(
    tmp_path, monkeypatch, referenced
):
    book, artifact, canonical, arguments = _inputs(tmp_path, referenced=referenced)
    encoded = b"".join(iter_artifact_envelope_bytes(artifact))
    original = canonical.read_bytes()
    provider = EpubProvider()
    load = EpubLoadResult(
        book.filename,
        artifact.package,
        artifact.articles,
        artifact.parse_report,
        artifact,
    )
    monkeypatch.setattr(provider, "_load_epub", lambda *_args, **_kwargs: load)
    aliases = (MISSING_PATH, "Images/absent.png", "absent.png")
    assert all(provider.get_image(book.filename, path) is None for path in aliases)
    before = _wire_core(provider.project_admitted_article(load, chapter_index=0), True)
    output = tmp_path / "candidate"
    with monkeypatch.context() as fence:
        _fence(fence)
        build_epub_relocation_candidate(canonical, book.render, output, **arguments)
    candidate = load_epub_import_candidate(output)
    assert candidate.index.entries == arguments["entries"]
    assert gzip.decompress((output / builder.PACK_NAME).read_bytes()) == encoded
    assert (
        canonical.read_bytes() == original
        and book.render.read_bytes() == book.render_bytes
    )
    assert [image.path for image in candidate.resources.images] == [
        "OEBPS/Images/封面.png"
    ]
    actual_aliases = image_aliases(
        candidate.resources.images, candidate.resources.opf_dir
    )
    assert all(path not in actual_aliases for path in aliases)
    assert candidate.resources.cover_key == candidate.resources.images[0].key
    assert candidate.resources.cover_variants is not None
    assert (
        _wire_core(provider.project_admitted_article(load, chapter_index=0), True)
        == before
    )
    if referenced:
        assert any(
            block["image_path"] == MISSING_PATH
            for block in before["blocks"]
            if block["type"] == "image"
        )


@pytest.mark.parametrize("collision", ["Other/封面.png", "Images/封面.png", "封面.png"])
def test_missing_declaration_cannot_unshadow_any_surviving_alias(tmp_path, collision):
    book, _, canonical, arguments = _inputs(tmp_path, path=collision)
    output = tmp_path / "candidate"
    with pytest.raises(builder.EpubImportError, match="content.image_alias_changed"):
        build_epub_relocation_candidate(canonical, book.render, output, **arguments)
    assert not output.exists()
    assert book.render.read_bytes() == book.render_bytes


def test_missing_selected_cover_still_refuses_without_substitution(tmp_path):
    book, _, canonical, arguments = _inputs(tmp_path, cover=True)
    output = tmp_path / "candidate"
    with pytest.raises(ZipMemberMissingError):
        build_epub_relocation_candidate(canonical, book.render, output, **arguments)
    assert not output.exists()
    assert book.render.read_bytes() == book.render_bytes


def test_fresh_image_preparation_does_not_opt_into_retained_unavailability(tmp_path):
    book, artifact, _, _ = _inputs(tmp_path)
    output = tmp_path / "fresh"
    output.mkdir()
    with pytest.raises(ZipMemberMissingError):
        builder.prepare_epub_images(artifact.package, book.render, output)
    assert list(output.iterdir()) == []


def test_retained_mode_does_not_treat_corrupt_present_bytes_as_missing(tmp_path):
    book, artifact, _, _ = _inputs(tmp_path)
    from zipfile import ZipFile

    with ZipFile(book.render) as archive:
        info = archive.getinfo("OEBPS/Images/封面.png")
    data = bytearray(book.render_bytes)
    data[info.header_offset + 14] ^= 1  # Local/central CRC disagreement, not absence.
    book.render.write_bytes(data)
    output = tmp_path / "corrupt"
    output.mkdir()
    with pytest.raises(ZipMemberError) as failure:
        builder.prepare_epub_images(
            artifact.package, book.render, output, retain_missing_images=True
        )
    assert not isinstance(failure.value, ZipMemberMissingError)
    assert list(output.iterdir()) == []
