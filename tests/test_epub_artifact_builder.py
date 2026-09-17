from __future__ import annotations

from pathlib import Path
from typing import Any

from app.services.content_providers import epub_provider as provider_module
from app.services.content_providers.epub import artifact as artifact_module
from app.services.content_providers.epub.artifact_builder import (
    PythonEpubArtifactBuilder,
    create_default_epub_artifact_builder,
)
from app.services.content_providers.epub.artifact_store import InMemoryEpubArtifactStore
from app.services.content_providers.epub.package_reader import read_epub_package
from app.services.content_providers.epub.rich_content import ParsedEpubArtifact
from app.services.content_providers.epub_provider import EpubLoadResult, EpubProvider
from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    write_epub_fixture,
)


def _write_book(path: Path) -> Path:
    return write_epub_fixture(
        path,
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="Text/chapter.xhtml",
                    title="Chapter",
                    body=(
                        "<h1>Chapter</h1><p>A stable sentence. "
                        "A second sentence makes this readable. "
                        "A third sentence completes the fixture.</p>"
                    ),
                )
            ],
            spine_ids=["chapter"],
        ),
    )


def _build_python(source: Path) -> ParsedEpubArtifact:
    source_sha256 = artifact_module.compute_source_sha256(source)
    source_item_id = artifact_module.compute_source_item_id(source)
    return artifact_module.build_parsed_epub_artifact(
        read_epub_package(source),
        source_sha256=source_sha256,
        source_item_id=source_item_id,
    )


def _clear_provider_caches() -> None:
    provider_module._epub_cache.clear()
    provider_module._artifact_cache.clear()
    provider_module._source_sha256_cache.clear()
    provider_module._book_id_cache.clear()


def test_default_artifact_builder_keeps_python_authoritative() -> None:
    assert isinstance(create_default_epub_artifact_builder(), PythonEpubArtifactBuilder)


def test_provider_builds_through_injected_artifact_seam(tmp_path: Path) -> None:
    _clear_provider_caches()
    source = _write_book(tmp_path / "book.epub")
    expected = _build_python(source)
    calls: list[dict[str, Any]] = []

    class RecordingBuilder:
        def build(self, source_path: Path, **kwargs: Any) -> ParsedEpubArtifact:
            calls.append({"source_path": source_path, **kwargs})
            return expected

    store = InMemoryEpubArtifactStore()
    provider = EpubProvider(artifact_store=store, artifact_builder=RecordingBuilder())
    provider.EPUB_DIR = tmp_path
    provider.LOCAL_CACHE_EPUB_DIR = tmp_path / "cache"

    result = provider._load_epub("book.epub")

    assert isinstance(result, EpubLoadResult)
    assert result.artifact is expected
    assert len(calls) == 1
    assert calls[0]["source_path"] == source
    assert calls[0]["artifact_store"] is store
    assert calls[0]["source_sha256"] == expected.source_sha256
    assert calls[0]["source_item_id"] == expected.source_item_id
