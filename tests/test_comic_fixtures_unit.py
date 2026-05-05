from zipfile import ZipFile

from tests.helpers.comic_fixtures import write_comic_zip_fixture


def test_write_comic_zip_fixture_creates_archive_entries(tmp_path):
    archive_path = tmp_path / "sample.cbz"
    write_comic_zip_fixture(
        archive_path,
        {
            "1.jpg": b"one",
            "2.jpg": b"two",
            "ComicInfo.xml": b"<ComicInfo><Title>Sample</Title></ComicInfo>",
        },
    )

    with ZipFile(archive_path) as zf:
        assert zf.read("1.jpg") == b"one"
        assert zf.read("2.jpg") == b"two"
        assert "ComicInfo.xml" in zf.namelist()
