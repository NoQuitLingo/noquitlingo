"""Candidate metadata decoding must use measured bytes, not format ceilings."""

from functools import partial
from dataclasses import replace
from types import SimpleNamespace
import tracemalloc

import pytest

from app.models.content.content_publication_schemas import (
    ContentResourceSpec,
    WholeObjectDelivery,
)
from app.services.content.audiobook import audiobook_import as audio
from app.services.content.audiobook.managed_audiobook_read import (
    AudiobookMediaRead,
    load_audiobook_directory,
)
from app.services.content.core.content_publications import ContentResourceRead
from app.services.content.index.managed_rebuild_preparation import _load_audio
from app.services.content.comic.comic_import import (
    build_comic_import_candidate,
    load_comic_import_candidate,
)
from app.services.content.reading.epub_import_builder import build_epub_import_candidate
from app.services.content.reading.epub_import_publication import (
    load_epub_import_candidate,
)
from app.services.content.reading.pdf_import import (
    build_pdf_import_candidate,
    load_pdf_import_candidate,
)
from tests.test_audiobook_import import validate_input
from tests.test_comic_import import comic_input
from tests.test_epub_import_builder import image_book
from tests.test_pdf_import import pdf_input


@pytest.mark.parametrize("kind", ["epub", "pdf", "comic", "audiobook"])
def test_small_candidate_load_does_not_allocate_maximum_envelope(tmp_path, kind):
    output = tmp_path / "candidate"
    if kind == "epub":
        source, _ = image_book(tmp_path / "retained.epub")
        build_epub_import_candidate(source, output, filename="retained.epub")
        load = partial(load_epub_import_candidate, output)
    elif kind == "audiobook":
        work, package, _ = validate_input(tmp_path)
        summary = audio.build_audiobook_import_candidate(
            work, book_id="retained", package=package
        )
        load = partial(audio.load_audiobook_import_candidate, work, summary)
    elif kind == "comic":
        source, _ = comic_input(tmp_path / "retained.cbz")
        summary = build_comic_import_candidate(
            source, output, item_id="retained", filename="retained.cbz"
        )
        load = partial(load_comic_import_candidate, output, summary)
    else:
        source = pdf_input(tmp_path / "retained.pdf")
        summary = build_pdf_import_candidate(
            source,
            output,
            item_id="retained",
            filename="retained.pdf",
            title="Retained",
        )
        load = partial(load_pdf_import_candidate, output, summary)
    tracemalloc.start()
    try:
        candidate = load()
        _, peak = tracemalloc.get_traced_memory()
        assert candidate is not None
        assert peak < 4 * 1024 * 1024
    finally:
        tracemalloc.stop()


@pytest.mark.parametrize("consumer", ["reader", "rebuild"])
def test_small_audiobook_directory_uses_measured_receipt_not_format_ceiling(
    tmp_path, consumer
):
    work, package, _ = validate_input(tmp_path)
    summary = audio.build_audiobook_import_candidate(
        work, book_id="retained", package=package
    )
    manifest = audio.load_audiobook_import_candidate(work, summary)

    def receipt(key, role, digest, size, media_type):
        return ContentResourceRead(
            publication_id="publication",
            item_id=1,
            kind="audiobook",
            revision=manifest.fingerprint,
            resource=ContentResourceSpec(
                key=key,
                role=role,
                object_id=digest[:32],
                media_type=media_type,
                delivery=WholeObjectDelivery(),
            ),
            object_size=size,
            object_sha256=digest,
        )

    resources = {}
    for component in manifest.components:
        role = {
            "audio": "audio",
            "subtitle": "subtitle",
            "cover": "cover",
            "metadata": "source",
        }[component.kind]
        read = receipt(
            component.key,
            role,
            component.sha256,
            component.size_bytes,
            component.media_type,
        )
        resources[component.key] = read
        if component.kind == "audio":
            alias = "source/" + component.key
            resources[alias] = replace(
                read,
                resource=read.resource.model_copy(
                    update={"key": alias, "role": "source"}
                ),
            )
    directory = receipt(
        "resources",
        "resource_manifest",
        summary.manifest_sha256,
        summary.manifest_size,
        "application/json",
    )
    read = AudiobookMediaRead(
        manifest.book_id,
        0,
        directory,
        resources[manifest.tracks[0].media_path],
        resources[manifest.cover_path],
    )
    load = (
        partial(load_audiobook_directory, work / audio.AUDIOBOOK_MANIFEST_NAME, read)
        if consumer == "reader"
        else partial(
            _load_audio,
            work / audio.AUDIOBOOK_MANIFEST_NAME,
            directory,
            SimpleNamespace(item_key=manifest.book_id),
            resources,
        )
    )
    tracemalloc.start()
    try:
        assert load() == manifest
        _, peak = tracemalloc.get_traced_memory()
        assert peak < 4 * 1024**2  # Python allocations, not whole-process RSS.
    finally:
        tracemalloc.stop()
