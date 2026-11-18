"""Explicit upload destinations, without inferring a domain from an archive name."""

import pytest
from pydantic import TypeAdapter, ValidationError

from app.models.content.content_upload_schemas import (
    ContentUploadFormat,
    ContentUploadKind,
    ContentUploadSessionCreate,
)


@pytest.mark.parametrize("extension", ["cbz", "cbr", "zip", "rar", "epub"])
def test_comic_session_declares_one_archive_as_a_file(extension):
    name = f"private-book.{extension}"
    request = ContentUploadSessionCreate(
        content_kind="comic",
        input_kind="file",
        name=name,
        files=[{"relative_path": name, "size_bytes": 120}],
    )
    assert request.content_kind == "comic"
    assert request.input_kind == "file"
    assert request.files[0].relative_path == name
    assert TypeAdapter(ContentUploadFormat).validate_python(extension) == extension
    assert TypeAdapter(ContentUploadKind).validate_python("comic") == "comic"


@pytest.mark.parametrize(
    ("input_kind", "paths"),
    [
        ("file", ["book.mp3"]),
        ("zip", ["book.zip"]),
        ("folder", ["Disc 1/01.mp3", "Disc 2/02.mp3"]),
    ],
)
def test_audiobook_session_declarations_are_unchanged(input_kind, paths):
    request = ContentUploadSessionCreate(
        content_kind="audiobook",
        input_kind=input_kind,
        name="Private audiobook",
        files=[{"relative_path": path, "size_bytes": 120} for path in paths],
    )
    assert request.content_kind == "audiobook"
    assert request.input_kind == input_kind
    assert [file.relative_path for file in request.files] == paths


@pytest.mark.parametrize(
    ("input_kind", "paths"),
    [
        ("file", ["one.cbz", "two.cbz"]),
        ("folder", ["page.jpg"]),
        ("zip", ["book.zip"]),
    ],
)
def test_comic_session_rejects_audio_package_or_multiple_file_declarations(
    input_kind, paths
):
    with pytest.raises(ValidationError, match="one archive file"):
        ContentUploadSessionCreate(
            content_kind="comic",
            input_kind=input_kind,
            name="Private comic",
            files=[{"relative_path": path, "size_bytes": 120} for path in paths],
        )


@pytest.mark.parametrize("kind", ["reading", "unknown", "Comic", ""])
def test_session_create_does_not_admit_reading_or_unknown_domains(kind):
    with pytest.raises(ValidationError):
        ContentUploadSessionCreate(
            content_kind=kind,
            input_kind="file",
            name="book.epub",
            files=[{"relative_path": "book.epub", "size_bytes": 120}],
        )


def test_archive_extension_does_not_choose_a_destination():
    with pytest.raises(ValidationError, match="content_kind"):
        ContentUploadSessionCreate(
            input_kind="file",
            name="book.zip",
            files=[{"relative_path": "book.zip", "size_bytes": 120}],
        )


@pytest.mark.parametrize("kind", ["reading", "audiobook"])
def test_existing_upload_kinds_remain_valid(kind):
    assert TypeAdapter(ContentUploadKind).validate_python(kind) == kind


@pytest.mark.parametrize("format", ["azw", "azw3", "epub", "mobi", "pdf", "audiobook"])
def test_existing_upload_formats_remain_valid(format):
    assert TypeAdapter(ContentUploadFormat).validate_python(format) == format


def test_unknown_upload_kind_and_format_remain_invalid():
    for alias in (ContentUploadKind, ContentUploadFormat):
        with pytest.raises(ValidationError):
            TypeAdapter(alias).validate_python("unknown")


def test_session_openapi_declares_explicit_comic_and_audiobook_destinations():
    field = ContentUploadSessionCreate.model_json_schema()["properties"]["content_kind"]
    assert field["enum"] == ["audiobook", "comic"]
    assert "default" not in field
