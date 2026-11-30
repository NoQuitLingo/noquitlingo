import gzip
import hashlib
import io
import json
import pickle
from functools import partial
from zipfile import ZIP_LZMA, ZipFile

from PIL import Image
import pytest

from app.services.content.reading import epub_import_builder as builder
from app.services.content.reading.epub_import_publication import (
    load_epub_import_candidate,
)
from app.services.content.reading.epub_index_builder import build_epub_index_candidate
from app.services.content_providers.epub import artifact as artifact_module
from app.services.content_providers.epub.artifact_codec import (
    iter_artifact_envelope_bytes,
)
from app.services.content_providers.epub.delivery_manifest import prepared_image_name
from app.services.content_providers.epub_provider import EpubProvider
from app.services.core.process_isolation import run_in_fresh_process
from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    EpubResource,
    write_epub_fixture,
)
from tests.test_epub_artifact_access import _build, _provider
from app.services.content_providers.epub.artifact_store import (
    FilesystemEpubArtifactStore,
)


def image_book(path, *, alternate_codec=False, padding_bytes=0, author=None):
    image = io.BytesIO()
    Image.new("RGB", (3, 5), (230, 20, 100)).save(image, format="PNG")
    encoded = image.getvalue()
    docs = [
        EpubDocument(
            item_id=f"chapter-{n}",
            href=f"Text/chapter-{n}.xhtml",
            title=f"Chapter {n}",
            body=(
                f"<h1>Chapter {n}</h1><p>This is the first useful sentence. "
                "This is the second sentence with enough context. "
                "This is the third sentence to complete the reading unit.</p>"
                '<img src="../Images/封面.png" alt="An illustration"/>'
                + "<!--"
                + "p" * padding_bytes
                + "-->"
            ),
        )
        for n in range(3)
    ]
    write_epub_fixture(
        path,
        EpubFixtureSpec(
            author=author,
            documents=docs,
            resources=[
                EpubResource(
                    item_id="cover",
                    href="Images/封面.png",
                    data=encoded,
                    media_type="image/png",
                )
            ],
            cover_id="cover",
        ),
    )
    if alternate_codec:
        with ZipFile(path) as archive:
            entries = [(info, archive.read(info)) for info in archive.infolist()]
        with ZipFile(path, "w") as archive:
            for info, data in entries:
                archive.writestr(
                    info,
                    data,
                    compress_type=ZIP_LZMA
                    if info.filename.endswith(".png")
                    else info.compress_type,
                )
    return path, encoded


@pytest.mark.parametrize(
    ("alternate_codec", "ram"), [(False, False), (True, False), (False, True)]
)
def test_one_targeted_parse_has_full_canonical_index_and_image_parity(
    tmp_path, monkeypatch, alternate_codec, ram
):
    path, image = image_book(
        tmp_path / "source.epub",
        alternate_codec=alternate_codec,
        padding_bytes=10_000 if ram else 0,
    )
    expected_artifact = _build(path)
    expected_bytes = b"".join(iter_artifact_envelope_bytes(expected_artifact))
    provider = _provider(
        path,
        FilesystemEpubArtifactStore(tmp_path / "reference-store"),
        indexed_reads=False,
    )
    filename = "local-cache/source.epub"
    expected_index = build_epub_index_candidate(provider, filename)
    calls = []
    ram_storage = []
    original = artifact_module.parse_epub_document

    def parse(*args, **kwargs):
        calls.append(kwargs["document_path"])
        ram_storage.append(kwargs["scratch"] is None)
        return original(*args, **kwargs)

    def forbidden(*args, **kwargs):
        raise AssertionError("managed candidate consulted a provider/cache/inventory")

    monkeypatch.setattr(artifact_module, "parse_epub_document", parse)
    monkeypatch.setattr(EpubProvider, "__init__", forbidden)
    monkeypatch.setattr(FilesystemEpubArtifactStore, "save", forbidden)
    monkeypatch.setattr(FilesystemEpubArtifactStore, "load", forbidden)
    output = tmp_path / "candidate"
    summary = builder.build_epub_import_candidate(path, output, filename=filename)
    assert len(calls) == len(set(calls)) == 3
    assert ram_storage == [ram] * 3
    assert len(pickle.dumps(summary)) < 1024
    assert gzip.decompress((output / builder.PACK_NAME).read_bytes()) == expected_bytes
    candidate = load_epub_import_candidate(output)
    assert summary.artifact_key == expected_artifact.artifact_key
    assert list(candidate.index.entries) == [
        {k: v for k, v in entry.items() if k != "_migration_sentence_texts"}
        for entry in expected_index.entries
    ]
    assert candidate.index.parse_report == expected_index.parse_report
    assert str(tmp_path) not in (output / builder.INDEX_NAME).read_text(
        encoding="utf-8"
    )
    assert not any(
        "full_text" in article or "blocks" in article
        for article in candidate.resources.articles
    )
    [mapping] = candidate.resources.images
    assert candidate.resources.cover_key == mapping.key
    prepared = output / prepared_image_name(mapping.key)
    if alternate_codec:
        assert mapping.member is None
        assert prepared.read_bytes() == image
        assert mapping.prepared.sha256 == hashlib.sha256(image).hexdigest()
    else:
        assert mapping.member is not None
        assert not prepared.exists()
        assert mapping.prepared is None
    assert len(list(output.glob("*.gz"))) == 1
    assert not list(output.glob("*.access.zip"))


@pytest.mark.asyncio
async def test_real_fresh_worker_returns_only_summary_with_approved_stable_identity(
    tmp_path,
):
    source, _ = image_book(tmp_path / "source.epub")
    output = tmp_path / "candidate"
    summary = await run_in_fresh_process(
        partial(
            builder.build_epub_import_candidate,
            filename="existing-alias.epub",
            source_item_id="old-stable-id",
        ),
        source,
        output,
        timeout_seconds=60,
        max_rss_bytes=768 * 1024 * 1024,
    )
    assert summary.source_item_id == "old-stable-id"
    candidate = load_epub_import_candidate(output)
    assert all(
        ":old-stable-id@" in entry["source_id"] for entry in candidate.index.entries
    )


@pytest.mark.parametrize("failure", ["image", "changed_source", "metadata_bound"])
def test_failed_candidate_cleans_new_outputs_not_source_or_unrelated_directory(
    tmp_path, monkeypatch, failure
):
    source, _ = image_book(tmp_path / "source.epub")
    original = source.read_bytes()
    output = tmp_path / "candidate"
    unrelated = tmp_path / "keep"
    unrelated.mkdir()
    (unrelated / "data").write_bytes(b"preserved")
    if failure == "image":

        def reject(*args, **kwargs):
            raise builder.EpubImportError("image_rejected")

        monkeypatch.setattr(builder.ZipMemberArchive, "prepare", reject)
    elif failure == "changed_source":
        real = builder.fingerprint
        count = 0

        def change(path):
            nonlocal count
            if path == source:
                count += 1
                if count > 1:
                    source.write_bytes(original + b"unexpected source mutation")
            return real(path)

        monkeypatch.setattr(builder, "fingerprint", change)
    else:
        monkeypatch.setattr(builder, "MAX_INDEX_BYTES", 1)
    diagnostic = tmp_path / "parse-report.json"
    with pytest.raises(builder.EpubImportError):
        builder.build_epub_import_candidate(
            source, output, filename="book.epub", report_path=diagnostic
        )
    assert json.loads(diagnostic.read_bytes())["quality_status"] in {
        "ready",
        "degraded",
    }
    assert not output.exists()
    assert source.exists()
    assert (unrelated / "data").read_bytes() == b"preserved"
    with pytest.raises(FileExistsError):
        builder.build_epub_import_candidate(source, unrelated, filename="book.epub")
    assert (unrelated / "data").exists()


@pytest.mark.parametrize("field", ["artifact", "unit", "map", "resources", "image_key"])
def test_candidate_binding_rejects_mixed_metadata_before_publication(tmp_path, field):
    source, _ = image_book(tmp_path / "source.epub")
    output = tmp_path / "candidate"
    builder.build_epub_import_candidate(source, output, filename="book.epub")
    index_path = output / builder.INDEX_NAME
    index = json.loads(index_path.read_bytes())
    if field == "artifact":
        index["artifact_key"] = "f" * 64
    elif field == "unit":
        index["entries"][0]["source_id"] = "epub:other@u2:0"
    elif field == "map":
        index["map_sha256"] = "f" * 64
    elif field == "resources":
        index["resources_sha256"] = "f" * 64
    else:
        path = output / builder.RESOURCE_NAME
        resources = json.loads(path.read_bytes())
        resources["images"][0]["key"] = "../../not-owned"
        data = json.dumps(resources).encode()
        path.write_bytes(data)
        index["resources_sha256"] = hashlib.sha256(data).hexdigest()
    index_path.write_text(json.dumps(index), encoding="utf-8")
    with pytest.raises(builder.EpubImportError):
        load_epub_import_candidate(output)
