from io import BytesIO

import pytest
from PIL import Image

from app.services.core import user_avatar


def _image_bytes(format_name: str = "PNG", size: tuple[int, int] = (900, 600)) -> bytes:
    output = BytesIO()
    Image.new("RGB", size, "#336699").save(output, format=format_name)
    return output.getvalue()


def test_save_avatar_normalizes_image_to_square_webp(tmp_path, monkeypatch):
    monkeypatch.setattr(user_avatar.settings, "USER_HOME", tmp_path)

    avatar_key = user_avatar.save_avatar(_image_bytes())
    stored_path = user_avatar.avatar_path(avatar_key)

    assert stored_path.parent == tmp_path / "avatars"
    with Image.open(stored_path) as image:
        assert image.format == "WEBP"
        assert image.size == (512, 512)


@pytest.mark.parametrize("payload", [b"", b"not an image"])
def test_save_avatar_rejects_invalid_images(payload, tmp_path, monkeypatch):
    monkeypatch.setattr(user_avatar.settings, "USER_HOME", tmp_path)

    with pytest.raises(user_avatar.InvalidAvatarError):
        user_avatar.save_avatar(payload)


def test_save_avatar_rejects_files_over_five_mb():
    with pytest.raises(user_avatar.InvalidAvatarError, match="5 MB"):
        user_avatar.save_avatar(b"x" * (user_avatar.MAX_AVATAR_BYTES + 1))
