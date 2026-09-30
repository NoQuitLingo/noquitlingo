from io import BytesIO

from PIL import Image
import pytest

from app.services.core import avatar_preparation as preparation
from app.services.core.managed_storage import fingerprint


def image_bytes(*, format="PNG", mode="RGB", color="red"):
    with Image.new(mode, (900, 600), color) as image:
        output = BytesIO()
        image.save(output, format=format)
        return output.getvalue()


@pytest.mark.parametrize(
    ("format", "mode"),
    [
        ("JPEG", "RGB"),
        ("PNG", "RGB"),
        ("PNG", "RGBA"),
        ("WEBP", "RGB"),
        ("WEBP", "RGBA"),
    ],
)
def test_normalized_avatar_is_bounded_webp_with_no_source_metadata(
    tmp_path, format, mode
):
    source = tmp_path / "input"
    output = tmp_path / "avatar.webp"
    payload = image_bytes(
        format=format, mode=mode, color=(220, 20, 10, 128) if mode == "RGBA" else "red"
    )
    preparation.stage_avatar(BytesIO(payload), source)
    identity = preparation.prepare_avatar(source, output)
    assert identity == fingerprint(output)
    assert identity.size_bytes <= preparation.MAX_NORMALIZED_AVATAR_BYTES
    assert source.read_bytes() == payload
    with Image.open(output) as image:
        assert image.format == "WEBP"
        assert image.size == (512, 512)
        assert not image.getexif()
        assert "icc_profile" not in image.info
        assert ("A" in image.getbands()) == (mode == "RGBA")


@pytest.mark.parametrize(
    "payload",
    [b"", b"x" * (preparation.MAX_AVATAR_BYTES + 1)],
    ids=["empty", "oversize"],
)
def test_input_bound_precedes_raster_work(tmp_path, payload):
    with pytest.raises(preparation.AvatarPreparationError):
        preparation.stage_avatar(BytesIO(payload), tmp_path / "input")


def test_stage_and_encoder_never_replace_existing_files(tmp_path):
    path = tmp_path / "kept"
    path.write_bytes(b"kept")
    with pytest.raises(FileExistsError):
        preparation.stage_avatar(BytesIO(b"new"), path)
    source = tmp_path / "input"
    source.write_bytes(image_bytes())
    with pytest.raises(FileExistsError):
        preparation.prepare_avatar(source, path)
    assert path.read_bytes() == b"kept"


@pytest.mark.parametrize("payload", [b"not an image", image_bytes(format="GIF")])
def test_invalid_or_unaccepted_image_creates_no_normalized_file(tmp_path, payload):
    source = tmp_path / "input"
    output = tmp_path / "avatar.webp"
    source.write_bytes(payload)
    with pytest.raises(
        preparation.AvatarPreparationError, match="avatar.invalid_image"
    ):
        preparation.prepare_avatar(source, output)
    assert not output.exists()


def test_pixel_bound_precedes_decode(tmp_path, monkeypatch):
    source = tmp_path / "input"
    source.write_bytes(image_bytes())
    monkeypatch.setattr(preparation, "MAX_AVATAR_PIXELS", 100)

    def forbidden(*args, **kwargs):
        pytest.fail("over-budget input reached image decode")

    monkeypatch.setattr(preparation.ImageOps, "exif_transpose", forbidden)
    with pytest.raises(
        preparation.AvatarPreparationError, match="avatar.invalid_image"
    ):
        preparation.prepare_avatar(source, tmp_path / "output")


def test_truncated_raster_is_validation_failure(tmp_path):
    source = tmp_path / "input"
    source.write_bytes(image_bytes()[:100])
    with pytest.raises(
        preparation.AvatarPreparationError, match="avatar.invalid_image"
    ):
        preparation.prepare_avatar(source, tmp_path / "output")


def test_output_io_failure_is_not_misreported_as_invalid_image(tmp_path, monkeypatch):
    source = tmp_path / "input"
    source.write_bytes(image_bytes())

    def failed(*args, **kwargs):
        raise OSError("private-volume")

    monkeypatch.setattr(Image.Image, "save", failed)
    with pytest.raises(OSError, match="private-volume"):
        preparation.prepare_avatar(source, tmp_path / "output")
