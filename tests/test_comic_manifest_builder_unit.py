import pytest

from app.models.content.content_schemas import BlockType
from app.services.content_providers.comic.manifest_builder import build_comic_bundle
from app.services.content_providers.comic.provider import ComicProvider
from tests.helpers.comic_fixtures import write_comic_zip_fixture


def test_build_comic_bundle_exposes_image_blocks_and_page_refs(tmp_path):
    archive = write_comic_zip_fixture(
        tmp_path / "sample.cbz",
        {"1.jpg": b"one", "2.png": b"two"},
    )

    bundle = build_comic_bundle(
        source_item_id="comic-id",
        filename="sample.cbz",
        title="Sample",
        archive_path=archive,
    )

    assert bundle.id == "comic:comic-id:0"
    assert bundle.source_type.value == "comic"
    assert bundle.title == "Sample"
    assert bundle.full_text == ""
    assert [block.type for block in bundle.blocks] == [BlockType.IMAGE, BlockType.IMAGE]
    assert [block.page_index for block in bundle.blocks] == [0, 1]
    assert [block.image_path for block in bundle.blocks] == ["pages/0", "pages/1"]
    assert bundle.metadata["content_profile"] == "image_pages"
    assert bundle.metadata["progress_unit"] == "page"
    assert bundle.metadata["page_count"] == 2
    assert bundle.metadata["capabilities"]["has_images"] is True
    assert bundle.metadata["capabilities"]["supports_sentence_study"] is False
    assert bundle.metadata["page_refs"][0]["asset_path"] == "pages/0"


@pytest.mark.asyncio
async def test_build_comic_bundle_uses_manifest_metadata(tmp_path):
    write_comic_zip_fixture(
        tmp_path / "comic.cbz",
        {"cover.jpg": b"cover", "ComicInfo.xml": b"<ComicInfo><Title>Title</Title></ComicInfo>"},
    )
    provider = ComicProvider(main_dir=tmp_path, local_dir=tmp_path / "local")
    item = provider.list_books()[0]

    bundle = await provider.fetch(filename=item["filename"], unit_index=0)

    assert bundle.title == "Title"
    assert bundle.metadata["cover_asset_path"] == "pages/0"
    assert bundle.metadata["comic_metadata"]["title"] == "Title"
