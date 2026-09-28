from zipfile import ZIP_DEFLATED, ZipFile

import pytest

from app.services.content.upload.audiobook_preparation import (
    AUDIOBOOK_PREPARATION_OVERHEAD,
    audiobook_preparation_size,
)
from app.services.content.upload.audiobook_validation import AudiobookPackageFile
from tests.test_audiobook_import import audiobook_input


@pytest.mark.parametrize("kind", ["file", "folder", "zip"])
def test_preflight_reserves_expanded_and_copied_bytes_without_extracting(
    tmp_path, monkeypatch, kind
):
    files, payloads = audiobook_input(tmp_path, kind)

    def no_extraction(*args, **kwargs):
        raise AssertionError("size preflight opened ZIP member bytes")

    monkeypatch.setattr(ZipFile, "open", no_extraction)
    size = audiobook_preparation_size(files, kind, 32 * 1024**2)
    assert size.error_code is None
    assert (
        size.max_bytes
        == 2 * sum(map(len, payloads.values())) + AUDIOBOOK_PREPARATION_OVERHEAD
    )
    assert not (tmp_path / ".source").exists()


@pytest.mark.parametrize(
    "failure", ["expansion", "ratio", "count", "size_changed", "corrupt"]
)
def test_preflight_preserves_validator_limits(tmp_path, failure):
    path = tmp_path / "input.zip"
    with ZipFile(path, "w", compression=ZIP_DEFLATED) as archive:
        if failure == "count":
            for index in range(4097):
                archive.writestr(str(index), b"")
        else:
            archive.writestr(
                "1.wav", b"x" * (2 * 1024**2 if failure == "ratio" else 1000)
            )
    if failure == "corrupt":
        path.write_bytes(b"not a zip")
    files = [
        AudiobookPackageFile(
            path.name, str(path), path.stat().st_size + (failure == "size_changed")
        )
    ]
    result = audiobook_preparation_size(
        files, "zip", 500 if failure == "expansion" else 32 * 1024**2
    )
    assert result.max_bytes == 0
    assert (
        result.error_code
        == {
            "expansion": "content_upload.too_large",
            "ratio": "content_upload.unsafe_archive",
            "count": "content_upload.too_many_files",
            "size_changed": "content_upload.invalid_audiobook_package",
            "corrupt": "content_upload.invalid_audiobook_package",
        }[failure]
    )
