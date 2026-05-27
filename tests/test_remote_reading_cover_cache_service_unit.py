import base64
from io import BytesIO
from types import SimpleNamespace

from PIL import Image

from app.services.content.reading import remote_reading_cover_cache_service as service


def _data_uri(color: str = "blue") -> str:
    output = BytesIO()
    Image.new("RGB", (800, 1200), color).save(output, format="JPEG")
    encoded = base64.b64encode(output.getvalue()).decode("ascii")
    return f"data:image/jpeg;base64,{encoded}"


def test_remote_reading_data_uri_generates_cached_thumbnail(monkeypatch, tmp_path):
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(cover_cache=tmp_path / "cache" / "covers"),
    )

    metadata = service.generate_remote_reading_cover_metadata(
        item_db_id=42,
        cover_url=_data_uri(),
        existing_metadata=None,
    )

    assert metadata is not None
    assert metadata["cache_scope"] == "remote-reading-item"
    assert metadata["access_policy"] == "subscription_required"
    assert metadata["thumbnail_mime"] == "image/webp"
    assert metadata["image_mime"] == "image/jpeg"
    assert metadata["cover_id"].startswith("remote-reading-item:")
    assert metadata["thumbnail_asset_key"].startswith("remote-reading/items/42/")
    assert metadata["width"] <= 320
    assert metadata["height"] <= 480

    cached_path = service.content_paths.cover_cache / metadata["thumbnail_asset_key"]
    assert cached_path.is_file()
    assert service.get_remote_reading_cover_asset(metadata) == (
        cached_path.read_bytes(),
        "image/webp",
    )


def test_remote_reading_cover_rejects_invalid_data_uri(monkeypatch, tmp_path):
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(cover_cache=tmp_path / "cache" / "covers"),
    )

    assert (
        service.generate_remote_reading_cover_metadata(
            item_db_id=42,
            cover_url="data:text/plain;base64,bm90LWltYWdl",
            existing_metadata=None,
        )
        is None
    )


def test_remote_reading_cover_reuses_existing_metadata_when_cache_is_valid(
    monkeypatch,
    tmp_path,
):
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(cover_cache=tmp_path / "cache" / "covers"),
    )
    first = service.generate_remote_reading_cover_metadata(
        item_db_id=42,
        cover_url=_data_uri("red"),
        existing_metadata=None,
    )
    assert first is not None

    second = service.generate_remote_reading_cover_metadata(
        item_db_id=42,
        cover_url=_data_uri("red"),
        existing_metadata=first,
    )

    assert second == first


def test_remote_reading_cover_asset_rejects_unsafe_cache_key(monkeypatch, tmp_path):
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(cover_cache=tmp_path / "cache" / "covers"),
    )

    assert (
        service.get_remote_reading_cover_asset(
            {"thumbnail_asset_key": "../secret.webp", "thumbnail_mime": "image/webp"}
        )
        is None
    )
