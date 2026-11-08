from contextlib import nullcontext
from zipfile import ZipFile

import pytest

from app.services.content_providers.epub import asset_service


@pytest.mark.parametrize("abort", [False, True])
def test_scoped_reader_reuses_archive_and_closes_on_every_exit(
    tmp_path, monkeypatch, abort
):
    source = tmp_path / "source.epub"
    other = tmp_path / "other.epub"
    for path, payload in ((source, b"source bytes"), (other, b"other bytes")):
        with ZipFile(path, "w") as archive:
            archive.writestr("Text/chapter.xhtml", payload)

    opened = []

    def open_archive(path):
        archive = ZipFile(path)
        opened.append(archive)
        return archive

    monkeypatch.setattr(asset_service, "ZipFile", open_archive)
    outcome = (
        pytest.raises(RuntimeError, match="abort parse") if abort else nullcontext()
    )
    with outcome:
        with asset_service.scoped_resource_reader(
            source, asset_service.read_resource_bytes
        ) as read:
            assert not opened
            assert read(source, "Text/chapter.xhtml") == b"source bytes"
            assert read(str(source), "Text/chapter.xhtml") == b"source bytes"
            assert len(opened) == 1
            # Another book must not reuse this book's directory or bytes.
            assert read(other, "Text/chapter.xhtml") == b"other bytes"
            assert len(opened) == 2
            assert opened[1].fp is None
            with pytest.raises(FileNotFoundError):
                read(source, "Text/missing.xhtml")
            with pytest.raises(ValueError, match="Unsafe EPUB resource path"):
                read(source, "../chapter.xhtml")
            if abort:
                raise RuntimeError("abort parse")

    assert all(archive.fp is None for archive in opened)
    with pytest.raises(ValueError, match="reader is closed"):
        read(source, "Text/chapter.xhtml")


def test_scoped_reader_preserves_injected_reader_without_opening_archive(tmp_path):
    source = tmp_path / "not-an-archive.epub"

    def injected(path, member):
        assert path == source
        assert member == "chapter"
        return b"injected bytes"

    with asset_service.scoped_resource_reader(source, injected) as read:
        assert read is injected
        assert read(source, "chapter") == b"injected bytes"
