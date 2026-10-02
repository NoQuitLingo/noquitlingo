"""Directory and selected-receipt checks, without media probing or providers."""

from dataclasses import replace
import hashlib
import json

import pytest

from app.models.content.content_publication_schemas import (
    ContentResourceSpec,
    WholeObjectDelivery,
)
from app.services.content.audiobook import managed_audiobook_read as reader
from app.services.content.core.content_publications import ContentResourceRead
from app.services.core.observability import ApplicationError


def resource(key, role, payload, media_type):
    return ContentResourceRead(
        publication_id="a" * 32,
        item_id=1,
        kind="audiobook",
        revision="b" * 64,
        resource=ContentResourceSpec(
            key=key,
            role=role,
            object_id="c" * 32,
            media_type=media_type,
            delivery=WholeObjectDelivery(),
        ),
        object_size=len(payload),
        object_sha256=hashlib.sha256(payload).hexdigest(),
    )


def package():
    audio = resource("media/000001.wav", "audio", b"exact-audio", "audio/wav")
    cover = resource("cover/cover.png", "cover", b"exact-cover", "image/png")
    raw = {
        "format_version": 1,
        "book_id": "book",
        "fingerprint": "b" * 64,
        "build_fingerprint": "d" * 64,
        "title": "Book",
        "accepted_size_bytes": audio.object_size + cover.object_size,
        "physical_audio_count": 1,
        "cover_path": cover.resource.key,
        "components": [
            {
                "key": item.resource.key,
                "kind": item.resource.role,
                "sha256": item.object_sha256,
                "size_bytes": item.object_size,
                "media_type": item.resource.media_type,
                **({"duration": 10.0, "codec": "pcm_s16le"} if item is audio else {}),
            }
            for item in (audio, cover)
        ],
        "tracks": [
            {
                "index": 0,
                "title": "Track",
                "media_path": audio.resource.key,
                "subtitle_path": None,
                "start_time": 0.0,
            }
        ],
    }
    encoded = json.dumps(raw).encode()
    directory = resource("resources", "resource_manifest", encoded, "application/json")
    return encoded, reader.AudiobookMediaRead("book", 0, directory, audio, cover)


def test_bounded_directory_matches_exact_selected_audio_and_original_cover():
    encoded, read = package()
    reader.decode_audiobook_directory(encoded, read)
    for item, role in (
        (read.directory, "resource_manifest"),
        (read.media, "audio"),
        (read.cover, "cover"),
    ):
        reader._validate_resource(item, read.directory, role)


@pytest.mark.parametrize(
    "mutation",
    [
        "hash",
        "book",
        "revision",
        "track",
        "cover",
        "component_hash",
        "component_size",
        "component_type",
        "extra_field",
    ],
)
def test_capability_manifest_fails_closed_on_mismatched_package(mutation):
    encoded, read = package()
    if mutation == "hash":
        encoded += b" "
    elif mutation == "book":
        read = replace(read, book_id="another")
    elif mutation == "revision":
        read = replace(read, directory=replace(read.directory, revision="f" * 64))
    elif mutation == "track":
        read = replace(read, track_index=1)
    elif mutation == "cover":
        read = replace(read, cover=None)
    elif mutation == "component_hash":
        read = replace(read, media=replace(read.media, object_sha256="f" * 64))
    elif mutation == "component_size":
        read = replace(read, media=replace(read.media, object_size=123))
    elif mutation == "component_type":
        read = replace(
            read,
            media=replace(
                read.media,
                resource=read.media.resource.model_copy(
                    update={"media_type": "audio/mpeg"}
                ),
            ),
        )
    else:
        raw = json.loads(encoded)
        raw["private_provider_reference"] = "https://private.invalid/secret"
        encoded = json.dumps(raw).encode()
        read = replace(
            read,
            directory=replace(
                read.directory,
                object_size=len(encoded),
                object_sha256=hashlib.sha256(encoded).hexdigest(),
            ),
        )
    with pytest.raises(ApplicationError) as failure:
        reader.decode_audiobook_directory(encoded, read)
    assert failure.value.status_code == 502
    assert failure.value.headers["Cache-Control"] == "private, no-store"
    assert "private.invalid" not in str(failure.value)


@pytest.mark.parametrize(
    "mutation", ["publication", "kind", "key", "role", "size", "type"]
)
def test_typed_media_receipt_must_be_exact_whole_audiobook_resource(mutation):
    _, read = package()
    media = read.media
    if mutation == "publication":
        media = replace(media, publication_id="f" * 32)
    elif mutation == "kind":
        media = replace(media, kind="pdf")
    elif mutation == "size":
        media = replace(media, object_size=2 * 1024**3 + 1)
    else:
        field, value = {
            "key": ("key", "source/media/000001.wav"),
            "role": ("role", "source"),
            "type": ("media_type", "text/html"),
        }[mutation]
        media = replace(
            media, resource=media.resource.model_copy(update={field: value})
        )
    with pytest.raises(ApplicationError) as failure:
        reader._validate_resource(media, read.directory, "audio")
    assert failure.value.status_code == 502
