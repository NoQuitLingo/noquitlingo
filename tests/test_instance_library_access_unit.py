from types import SimpleNamespace

from app.app_factory import create_app
from app.core.db import Base
import app.models.orm  # noqa: F401  # Register all ORM models.
from app.services.content.reading.instance_library_access import (
    is_instance_library_reading_book,
    user_can_access_reading_source_item,
)


def _source(*, source_id: str = "builtin:reading:local", source_type: str = "reading"):
    return SimpleNamespace(source_id=source_id, source_type=source_type)


def _item(
    *,
    source_format: str | None = "epub",
    local_book_id: str | None = "book-1",
    owner_user_id: str | None = None,
    item_type: str = "book",
):
    detail = {}
    if source_format is not None:
        detail["source_format"] = source_format
    if local_book_id is not None:
        detail["local_book_id"] = local_book_id
    if owner_user_id is not None:
        detail["owner_user_id"] = owner_user_id
    return SimpleNamespace(item_type=item_type, detail_json=detail)


def test_instance_file_book_ignores_legacy_owner():
    source = _source()
    item = _item(owner_user_id="user-a")

    assert is_instance_library_reading_book(source, item) is True
    assert user_can_access_reading_source_item(source, item, user_id="user-b") is True


def test_instance_pdf_is_shared():
    assert is_instance_library_reading_book(_source(), _item(source_format="PDF"))


def test_instance_book_identity_fails_closed_when_required_metadata_is_missing():
    assert not is_instance_library_reading_book(_source(), _item(local_book_id=None))
    assert not is_instance_library_reading_book(_source(), _item(source_format=None))
    assert not is_instance_library_reading_book(
        _source(source_id="reading:remote"), _item()
    )
    assert not is_instance_library_reading_book(
        _source(), _item(item_type="podcast_episode")
    )


def test_plain_text_remains_owner_scoped_and_is_not_an_instance_book():
    source = _source()
    item = _item(
        source_format="plain_text",
        local_book_id=None,
        owner_user_id="user-a",
    )

    assert is_instance_library_reading_book(source, item) is False
    assert user_can_access_reading_source_item(source, item, user_id="user-a") is True
    assert user_can_access_reading_source_item(source, item, user_id="user-b") is False


def test_non_instance_non_plain_text_reading_item_is_inaccessible():
    assert not user_can_access_reading_source_item(
        _source(source_id="reading:remote"),
        _item(),
        user_id="user-a",
    )


def test_legacy_download_contract_is_absent_while_podcast_download_remains():
    paths = create_app().openapi()["paths"]
    retired_paths = {
        "/api/content/cover-asset",
        "/api/downloads",
        "/api/downloads/{download_id}",
        "/api/downloads/{download_id}/verify",
        "/api/shelf/items/{item_db_id}/download",
        "/api/shelf/items/{item_db_id}/modes",
        "/api/shelf/items/{item_db_id}/prepare-mode",
    }

    assert retired_paths.isdisjoint(paths)
    assert "download_records" not in Base.metadata.tables
    assert "/api/podcast/episode/{episode_id}/download" in paths
