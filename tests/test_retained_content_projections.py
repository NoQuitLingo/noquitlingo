import hashlib
from types import SimpleNamespace

import pytest

from app.services.content.core.local_retention import (
    page_image_content_key,
    retained_image_response,
)
from app.services.content.core.retained_json import audio_core, visual_manifest
from app.services.dictionary.local_retention import (
    lookup_content_revision,
    may_retain_lookup,
)


@pytest.mark.asyncio
async def test_exact_page_bytes_support_conditional_retention():
    payload = b"immutable-image-bytes"
    key = page_image_content_key("comic:book:0", "pages/1", "sha256:" + "a" * 64)
    response = await retained_image_response(payload, "image/png", key=key)
    assert response.headers["x-noquitlingo-content-key"] == key
    assert (
        response.headers["x-noquitlingo-content-revision"]
        == hashlib.sha256(payload).hexdigest()
    )
    assert response.body == payload
    unchanged = await retained_image_response(
        payload, "image/png", key=key, if_none_match=response.headers["etag"]
    )
    assert unchanged.status_code == 304
    assert (
        unchanged.headers["x-noquitlingo-content-revision"]
        == response.headers["x-noquitlingo-content-revision"]
    )
    assert "no-store" not in unchanged.headers["cache-control"]


def test_audio_core_drops_credentials_and_personal_state_but_preserves_cue_range():
    result = audio_core(
        {
            "id": "audiobook:book:2",
            "source_type": "audiobook",
            "title": "Book",
            "blocks": [],
            "audio_url": "https://private.test/audio?token=secret#t=120,240",
            "metadata": {
                "book_id": "book",
                "track_index": 2,
                "position_seconds": 99,
                "job": {"provider": "private"},
                "tracks": [{"index": 2, "title": "Two", "audio_url": "private"}],
            },
        }
    )
    assert result["audio_url"] == "/api/content/audiobook/book/audio?track=2#t=120,240"
    assert result["metadata"]["tracks"] == [{"index": 2, "title": "Two"}]
    assert "position_seconds" not in result["metadata"]
    assert "job" not in result["metadata"]
    assert len(result["metadata"]["local_content_revision"]) == 64


def test_visual_manifest_has_no_progress_or_provider_state():
    projected = visual_manifest(
        {
            "id": "pdf:one:0",
            "source_type": "pdf",
            "title": "One",
            "metadata": {
                "document_revision": "sha256:" + "a" * 64,
                "language_revision": "sha256:" + "a" * 64,
                "content_language": "es",
                "page_count": 1,
                "progress": {"index": 12},
                "job": "private",
                "page_refs": [
                    {"index": 0, "asset_path": "pages/0", "provider_path": "private"}
                ],
            },
        }
    )
    assert projected["metadata"]["content_language"] == "es"
    assert projected["metadata"]["language_revision"] == "sha256:" + "a" * 64
    assert "progress" not in projected["metadata"]
    assert projected["metadata"]["page_refs"] == [{"index": 0, "asset_path": "pages/0"}]


def test_dictionary_copy_permission_and_content_identity():
    result = SimpleNamespace(
        source_id="test_source", found=True, source_record_hash="a" * 64
    )
    source = SimpleNamespace(
        source_id="test_source",
        headword_language="en",
        status="ready",
        kind="free",
        license=SimpleNamespace(redistributable=False),
    )
    assert not may_retain_lookup([result], [source])
    source.license.redistributable = True
    assert may_retain_lookup([result], [source])
    assert not may_retain_lookup([result], [source], learning_language="es")
    revision = lookup_content_revision([result])
    result.source_record_hash = "b" * 64
    assert lookup_content_revision([result]) != revision
    result.source_record_hash = None
    assert not may_retain_lookup([result], [source])
