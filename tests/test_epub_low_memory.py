from __future__ import annotations

import gzip

import pytest

from app.services.content_providers.epub.access_scan import scan_access_metadata
from app.services.content_providers.epub.artifact import build_parsed_epub_artifact
from app.services.content_providers.epub.artifact_codec import (
    EpubArtifactCodecError,
    iter_artifact_envelope_bytes,
)
from app.services.content_providers.epub.artifact_store import (
    FilesystemEpubArtifactStore,
)
from app.services.content_providers.epub.document_spool import EpubDocumentSpool
from app.services.content_providers.epub.package_reader import read_epub_package
from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    write_epub_fixture,
)


@pytest.fixture
def artifacts(tmp_path):
    source = write_epub_fixture(
        tmp_path / "book.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id=f"chapter{i}",
                    href=f"Text/{i}.xhtml",
                    title=f"Chapter {i}",
                    body=f"<h1>Chapter {i}</h1><p>First sentence. Second sentence. 第三句。</p>",
                )
                for i in range(3)
            ],
            spine_ids=[f"chapter{i}" for i in range(3)],
        ),
    )
    package = read_epub_package(source)
    return (
        build_parsed_epub_artifact(package),
        build_parsed_epub_artifact(package, spill_documents=True),
    )


def test_spilling_documents_preserves_exact_artifact_identity(artifacts):
    normal, spilled = artifacts
    assert isinstance(spilled.documents, EpubDocumentSpool)
    assert normal.artifact_key == spilled.artifact_key
    assert b"".join(iter_artifact_envelope_bytes(normal)) == b"".join(
        iter_artifact_envelope_bytes(spilled)
    )
    # Repeated passes must not consume the spool or retain decoded documents.
    assert list(normal.documents) == list(spilled.documents)
    assert list(normal.documents) == list(spilled.documents)


def test_access_scan_matches_codec_layout_without_whole_artifact_load(
    tmp_path, monkeypatch, artifacts
):
    artifact, _ = artifacts
    store = FilesystemEpubArtifactStore(tmp_path / "artifacts")
    store.save(artifact, publish_access=False)
    path = store.root / artifact.artifact_key[:2] / f"{artifact.artifact_key}.json.gz"
    layouts = []
    list(iter_artifact_envelope_bytes(artifact, layout_callback=layouts.append))
    metadata, layout, _ = scan_access_metadata(path, artifact.artifact_key)
    assert layout == layouts[0]
    assert metadata.source_item_id == artifact.source_item_id
    assert len(metadata.articles) == len(artifact.articles)
    assert all("blocks" not in article for article in metadata.articles)

    def no_load(*args, **kwargs):
        pytest.fail("backfill must not decode the complete rich artifact")

    monkeypatch.setattr(store, "load", no_load)
    if store.can_publish_access_sidecars():
        assert store.backfill_access_sidecar(artifact.artifact_key).status == "created"


@pytest.mark.parametrize("damage", ["payload", "header", "trailing", "truncated"])
def test_access_scan_rejects_corruption(tmp_path, artifacts, damage):
    artifact, _ = artifacts
    encoded = b"".join(iter_artifact_envelope_bytes(artifact))
    if damage == "payload":
        encoded = encoded.replace(b"First sentence", b"Wrong sentence")
    elif damage == "header":
        encoded = encoded.replace(artifact.artifact_key.encode(), b"f" * 64, 1)
    elif damage == "trailing":
        encoded += b"{}"
    else:
        encoded = encoded[:-8]
    path = tmp_path / "broken.gz"
    path.write_bytes(gzip.compress(encoded))
    with pytest.raises(EpubArtifactCodecError):
        scan_access_metadata(path, artifact.artifact_key)
