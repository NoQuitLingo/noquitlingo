"""Prepared covers are bounded derivatives, never replacements for originals."""

import hashlib
from io import BytesIO
from pathlib import Path

from PIL import Image
from pydantic import ValidationError
import pytest

from app.models.content.content_publication_schemas import WholeObjectDelivery
from app.models.content.cover_variant_schemas import (
    COVER_SOURCE_MAX_BYTES,
    COVER_SOURCE_NAME,
    COVER_VARIANT_SIZES,
    PreparedCoverSource,
)
from app.services.content.core import cover_preparation as covers


def image_bytes(*, size=(1200, 1800), mode="RGB", orientation=None):
    output = BytesIO()
    with Image.new(mode, size, 128) as image:
        if orientation is not None:
            exif = Image.Exif()
            exif[274] = orientation
            image.save(output, format="JPEG", exif=exif)
        else:
            image.save(output, format="PNG")
    return output.getvalue()


@pytest.mark.parametrize("mode", ["RGB", "RGBA", "P"])
def test_variants_are_small_deterministic_and_bound_to_both_payloads(tmp_path, mode):
    source = image_bytes(mode=mode)
    results = []
    for name in ("first", "second"):
        directory = tmp_path / name
        directory.mkdir()
        variants = covers.build_cover_variants(BytesIO(source), directory)
        assert variants is not None
        assert {p.name for p in directory.iterdir()} == {
            "cover-thumb.webp",
            "cover-large.webp",
        }
        for key, metadata in variants.images():
            payload = (directory / f"{key}.webp").read_bytes()
            assert metadata.sha256 == hashlib.sha256(payload).hexdigest()
            assert metadata.size_bytes == len(payload) < len(source)
            with Image.open(BytesIO(payload)) as image:
                assert image.format == "WEBP"
                assert image.size == (metadata.width, metadata.height)
                assert image.width <= COVER_VARIANT_SIZES[key][0]
                assert image.height <= COVER_VARIANT_SIZES[key][1]
        assert str(tmp_path) not in variants.model_dump_json()
        results.append(variants)
    assert results[0] == results[1]
    metadata = results[0].shelf_metadata()
    assert metadata["thumbnail_asset_key"] == "cover-thumb"
    assert metadata["large_asset_key"] == "cover-large"
    assert len(metadata["version"]) == 64
    changed = results[0].model_copy(
        update={"large": results[0].large.model_copy(update={"sha256": "f" * 64})}
    )
    assert changed.shelf_metadata()["version"] != metadata["version"]


def test_orientation_is_normalized_before_projecting_dimensions(tmp_path):
    source = image_bytes(size=(100, 200), orientation=6)
    variants = covers.build_cover_variants(BytesIO(source), tmp_path)
    assert (variants.thumb.width, variants.thumb.height) == (200, 100)


@pytest.mark.parametrize("source", [b"<svg/>", b"not an image"])
def test_unsupported_cover_does_not_create_a_fake_derivative(tmp_path, source):
    assert covers.build_cover_variants(BytesIO(source), tmp_path) is None
    assert not list(tmp_path.iterdir())


@pytest.mark.parametrize("format", ["JPEG", "PNG", "WEBP"])
def test_source_is_exact_and_variants_read_only_the_copy(tmp_path, monkeypatch, format):
    source = tmp_path / "original.wrong-extension"
    with Image.new("RGB", (24, 32), "red") as image:
        image.save(source, format=format)
    payload = source.read_bytes()
    before = source.stat()
    output = tmp_path / "output"
    output.mkdir()
    build = covers.build_cover_variants

    def from_copy(path, directory):
        assert path == output / COVER_SOURCE_NAME
        assert path.read_bytes() == payload
        return build(path, directory)

    monkeypatch.setattr(covers, "build_cover_variants", from_copy)
    metadata, variants = covers.prepare_cover_source(source, output)
    assert variants is not None
    assert metadata.model_dump() == {
        "sha256": hashlib.sha256(payload).hexdigest(),
        "size_bytes": len(payload),
        "media_type": f"image/{format.lower()}",
    }
    assert (output / COVER_SOURCE_NAME).read_bytes() == payload
    assert source.read_bytes() == payload
    assert source.stat().st_mtime_ns == before.st_mtime_ns
    assert source.stat().st_ino == before.st_ino
    assert str(tmp_path) not in metadata.model_dump_json()


@pytest.mark.parametrize(
    "kind", ["unsupported", "corrupt", "truncated", "oversize", "directory"]
)
def test_invalid_source_refuses_without_output(tmp_path, kind):
    source = tmp_path / "original"
    if kind == "directory":
        source.mkdir()
    elif kind == "oversize":
        with source.open("wb") as stream:
            stream.truncate(COVER_SOURCE_MAX_BYTES + 1)
    elif kind == "unsupported":
        with Image.new("RGB", (8, 8)) as image:
            image.save(source, format="GIF")
    elif kind == "truncated":
        source.write_bytes(image_bytes(size=(32, 32), orientation=1)[:-20])
    else:
        source.write_bytes(b"not an image")
    output = tmp_path / "output"
    output.mkdir()
    with pytest.raises(covers.CoverSourceError) as error:
        covers.prepare_cover_source(source, output)
    assert error.value.code == "content.invalid_cover"
    assert str(error.value) == "content.invalid_cover"
    assert source.exists()
    assert not list(output.iterdir())


def test_source_symlink_is_refused(tmp_path):
    original = tmp_path / "original"
    original.write_bytes(image_bytes(size=(24, 32)))
    link = tmp_path / "link"
    try:
        link.symlink_to(original)
    except OSError:
        pytest.skip("Host does not permit creating symlinks")
    output = tmp_path / "output"
    output.mkdir()
    with pytest.raises(covers.CoverSourceError):
        covers.prepare_cover_source(link, output)
    assert link.is_symlink()
    assert original.exists()
    assert not list(output.iterdir())


@pytest.mark.parametrize(
    "name", [COVER_SOURCE_NAME, "cover-thumb.webp", "cover-large.webp"]
)
def test_source_never_overwrites_existing_outputs(tmp_path, name):
    source = tmp_path / "original"
    payload = image_bytes(size=(24, 32))
    source.write_bytes(payload)
    output = tmp_path / "output"
    output.mkdir()
    existing = output / name
    existing.write_bytes(b"retained")
    with pytest.raises(covers.CoverSourceError):
        covers.prepare_cover_source(source, output)
    assert existing.read_bytes() == b"retained"
    assert list(output.iterdir()) == [existing]
    assert source.read_bytes() == payload


def test_source_survives_optional_variant_refusal(tmp_path, monkeypatch):
    source = tmp_path / "original"
    payload = image_bytes(size=(24, 32))
    source.write_bytes(payload)
    output = tmp_path / "output"
    output.mkdir()
    monkeypatch.setattr(covers, "_MAX_DECODED_PIXELS", 1)
    metadata, variants = covers.prepare_cover_source(source, output)
    assert variants is None
    assert metadata.size_bytes == len(payload)
    assert (output / COVER_SOURCE_NAME).read_bytes() == payload
    assert list(output.iterdir()) == [output / COVER_SOURCE_NAME]


def test_source_cleanup_on_derivative_disk_failure(tmp_path, monkeypatch):
    source = tmp_path / "original"
    payload = image_bytes(size=(24, 32))
    source.write_bytes(payload)
    output = tmp_path / "output"
    output.mkdir()
    retained = output / "unrelated"
    retained.write_bytes(b"retained")
    original_open = Path.open

    def fail(path, *args, **kwargs):
        if path.name == "cover-thumb.webp" and args == ("xb",):
            raise OSError("private disk path")
        return original_open(path, *args, **kwargs)

    monkeypatch.setattr(Path, "open", fail)
    with pytest.raises(covers.CoverSourceError, match="^content.invalid_cover$"):
        covers.prepare_cover_source(source, output)
    assert list(output.iterdir()) == [retained]
    assert source.read_bytes() == payload


def test_source_mutation_refuses_and_cleans_all_owned_outputs(tmp_path, monkeypatch):
    source = tmp_path / "original"
    source.write_bytes(image_bytes(size=(24, 32)))
    output = tmp_path / "output"
    output.mkdir()
    build = covers.build_cover_variants

    def mutate(path, directory):
        result = build(path, directory)
        source.write_bytes(b"changed input")
        return result

    monkeypatch.setattr(covers, "build_cover_variants", mutate)
    with pytest.raises(covers.CoverSourceError):
        covers.prepare_cover_source(source, output)
    assert source.read_bytes() == b"changed input"
    assert not list(output.iterdir())


@pytest.mark.parametrize(
    "update",
    [
        {"size_bytes": 0},
        {"size_bytes": COVER_SOURCE_MAX_BYTES + 1},
        {"size_bytes": "1"},
        {"sha256": "bad"},
        {"media_type": "image/gif"},
        {"path": "private"},
    ],
)
def test_source_metadata_is_strict_and_path_free(update):
    values = {"sha256": "a" * 64, "size_bytes": 1, "media_type": "image/jpeg"}
    with pytest.raises(ValidationError):
        PreparedCoverSource(**(values | update))
    source = PreparedCoverSource(**values)
    with pytest.raises(ValidationError):
        source.size_bytes = 2


@pytest.mark.asyncio
async def test_source_publishes_one_object_with_two_aliases(tmp_path):
    source = PreparedCoverSource(
        sha256="a" * 64, size_bytes=123, media_type="image/jpeg"
    )
    calls = []

    async def publish(*args):
        calls.append(args)
        return "b" * 32

    resources = await covers.publish_cover_source(publish, tmp_path, source)
    assert calls == [
        ("cover-source", tmp_path / COVER_SOURCE_NAME, "image/jpeg", "a" * 64, 123)
    ]
    assert tuple(resource.key for resource in resources) == ("cover-source", "cover")
    for resource in resources:
        assert resource.object_id == "b" * 32
        assert resource.role == "cover"
        assert resource.media_type == source.media_type
        assert resource.delivery == WholeObjectDelivery()


def test_pixel_budget_is_checked_before_native_load(tmp_path, monkeypatch):
    source = image_bytes(size=(20, 30))
    monkeypatch.setattr(covers, "_MAX_DECODED_PIXELS", 599)

    def forbidden(*args, **kwargs):
        pytest.fail("over-budget cover pixels were decoded")

    monkeypatch.setattr("PIL.ImageOps.exif_transpose", forbidden)
    assert covers.build_cover_variants(BytesIO(source), tmp_path) is None
    assert not list(tmp_path.iterdir())


def test_existing_destination_is_preserved_and_only_owned_partial_is_removed(tmp_path):
    destination = tmp_path / "cover-thumb.webp"
    destination.write_bytes(b"existing")
    with pytest.raises(FileExistsError):
        covers.build_cover_variants(BytesIO(image_bytes()), tmp_path)
    assert destination.read_bytes() == b"existing"
    assert list(tmp_path.iterdir()) == [destination]


def test_disk_failure_is_not_silently_treated_as_an_unsupported_cover(
    tmp_path, monkeypatch
):
    original = Path.open

    def fail(path, *args, **kwargs):
        if path.name == "cover-thumb.webp" and args == ("xb",):
            raise OSError("disk full")
        return original(path, *args, **kwargs)

    monkeypatch.setattr(Path, "open", fail)
    with pytest.raises(OSError, match="disk full"):
        covers.build_cover_variants(BytesIO(image_bytes()), tmp_path)
    assert not list(tmp_path.iterdir())
