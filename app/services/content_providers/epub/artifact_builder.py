from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Protocol

from app.services.content_providers.epub import artifact as artifact_module
from app.services.content_providers.epub.artifact_store import EpubArtifactStore
from app.services.content_providers.epub.asset_service import read_resource_bytes
from app.services.content_providers.epub.package_reader import read_epub_package
from app.services.content_providers.epub.rich_content import ParsedEpubArtifact
from app.services.content_providers.epub.types import EpubPackage


class EpubArtifactBuilder(Protocol):
    """Build the canonical artifact model for one EPUB source path."""

    def build(
        self,
        source_path: Path,
        *,
        source_sha256: str,
        source_item_id: str,
        artifact_store: EpubArtifactStore,
        spill_documents: bool = False,
    ) -> ParsedEpubArtifact:
        """Build one artifact; the caller remains the publication authority."""


class PythonEpubArtifactBuilder:
    """Current authoritative in-process artifact builder."""

    def __init__(
        self,
        *,
        read_package: Callable[[str | Path], EpubPackage] = read_epub_package,
        build_artifact: Callable[..., ParsedEpubArtifact] = (
            artifact_module.build_parsed_epub_artifact
        ),
        read_resource: Callable[[str | Path, str], bytes] = read_resource_bytes,
    ) -> None:
        self._read_package = read_package
        self._build_artifact = build_artifact
        self._read_resource = read_resource

    def build(
        self,
        source_path: Path,
        *,
        source_sha256: str,
        source_item_id: str,
        artifact_store: EpubArtifactStore,
        spill_documents: bool = False,
    ) -> ParsedEpubArtifact:
        del artifact_store
        package = self._read_package(source_path)
        return self._build_artifact(
            package,
            source_sha256=source_sha256,
            source_item_id=source_item_id,
            read_resource=self._read_resource,
            spill_documents=spill_documents,
        )


def create_default_epub_artifact_builder(
    *,
    read_package: Callable[[str | Path], EpubPackage] = read_epub_package,
    build_artifact: Callable[..., ParsedEpubArtifact] = (
        artifact_module.build_parsed_epub_artifact
    ),
    read_resource: Callable[[str | Path, str], bytes] = read_resource_bytes,
) -> EpubArtifactBuilder:
    """Return the authoritative runtime implementation."""

    return PythonEpubArtifactBuilder(
        read_package=read_package,
        build_artifact=build_artifact,
        read_resource=read_resource,
    )
