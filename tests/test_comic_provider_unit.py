import pytest

from app.models.content.content_schemas import SourceType
from app.services.content.content_service import ContentService
from app.services.content_providers.comic.provider import ComicProvider
from tests.helpers.comic_fixtures import write_comic_zip_fixture


@pytest.mark.asyncio
async def test_comic_provider_fetches_single_archive_bundle(tmp_path):
    write_comic_zip_fixture(tmp_path / "comic.cbz", {"1.jpg": b"one"})
    provider = ComicProvider(main_dir=tmp_path, local_dir=tmp_path / "local")
    item = provider.list_books()[0]

    bundle = await provider.fetch(filename=item["filename"], unit_index=0)

    assert bundle.source_type == SourceType.COMIC
    assert bundle.metadata["page_count"] == 1


def test_comic_provider_serves_page_asset(tmp_path):
    write_comic_zip_fixture(tmp_path / "comic.cbz", {"1.jpg": b"one"})
    provider = ComicProvider(main_dir=tmp_path, local_dir=tmp_path / "local")
    item = provider.list_books()[0]

    data, media_type = provider.get_image(item["filename"], "pages/0")

    assert data == b"one"
    assert media_type == "image/jpeg"


def test_content_service_registers_comic_provider():
    service = ContentService()

    assert service.get_provider(SourceType.COMIC).source_type == SourceType.COMIC
