"""Prepared covers are bounded derivatives, never replacements for originals."""

import hashlib
from io import BytesIO
from pathlib import Path

from PIL import Image
import pytest

from app.models.content.cover_variant_schemas import COVER_VARIANT_SIZES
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
