import hashlib

import pytest

from app.services.content.audiobook import remote_media


class FakeClient:
    def __init__(self) -> None:
        self.closed = False

    async def aclose(self) -> None:
        self.closed = True


class FakeResponse:
    def __init__(
        self,
        chunks: list[bytes],
        *,
        headers: dict[str, str],
        status_code: int = 200,
    ) -> None:
        self.status_code = status_code
        self.headers = headers
        self._chunks = chunks
        self.closed = False

    def raise_for_status(self) -> None:
        return None

    async def aiter_raw(self, chunk_size: int):
        assert chunk_size > 0
        for chunk in self._chunks:
            yield chunk

    async def aclose(self) -> None:
        self.closed = True


def expected_revision(url: str, *, length: int) -> str:
    return remote_media._media_revision(
        normalized_url=url,
        etag='"fixture"',
        last_modified="Wed, 16 Sep 2026 12:00:00 GMT",
        length=length,
    )


@pytest.mark.asyncio
async def test_exact_download_replaces_untrusted_interrupted_staging_file(
    tmp_path, monkeypatch
):
    url = "https://media.example.test/chapter.mp3"
    payload = b"complete exact audiobook bytes"
    client = FakeClient()
    response = FakeResponse(
        [payload[:8], payload[8:]],
        headers={
            "Content-Length": str(len(payload)),
            "Content-Type": "audio/mpeg",
            "ETag": '"fixture"',
            "Last-Modified": "Wed, 16 Sep 2026 12:00:00 GMT",
        },
    )

    async def send(**_kwargs):
        return client, response

    monkeypatch.setattr(remote_media, "send_upstream_request_with_retry", send)
    destination = tmp_path / "chapter.partial"
    destination.write_bytes(b"stale partial bytes")

    downloaded = await remote_media.download_remote_audio(
        upstream_url=url,
        resource_id="track",
        expected_revision=expected_revision(url, length=len(payload)),
        destination=destination,
        max_bytes=1024,
    )

    assert destination.read_bytes() == payload
    assert downloaded.sha256 == hashlib.sha256(payload).hexdigest()
    assert downloaded.byte_size == len(payload)
    assert client.closed is True
    assert response.closed is True


@pytest.mark.asyncio
async def test_truncated_download_never_publishes_destination(tmp_path, monkeypatch):
    url = "https://media.example.test/chapter.mp3"
    client = FakeClient()
    response = FakeResponse(
        [b"short"],
        headers={
            "Content-Length": "100",
            "Content-Type": "audio/mpeg",
            "ETag": '"fixture"',
            "Last-Modified": "Wed, 16 Sep 2026 12:00:00 GMT",
        },
    )

    async def send(**_kwargs):
        return client, response

    monkeypatch.setattr(remote_media, "send_upstream_request_with_retry", send)
    destination = tmp_path / "chapter.partial"

    with pytest.raises(RuntimeError, match="incomplete"):
        await remote_media.download_remote_audio(
            upstream_url=url,
            resource_id="track",
            expected_revision=expected_revision(url, length=100),
            destination=destination,
            max_bytes=1024,
        )

    assert not destination.exists()
    assert not list(tmp_path.glob("*.tmp"))
    assert client.closed is True
    assert response.closed is True


@pytest.mark.asyncio
async def test_validator_change_fails_before_writing_audio(tmp_path, monkeypatch):
    url = "https://media.example.test/chapter.mp3"
    client = FakeClient()
    response = FakeResponse(
        [b"new bytes"],
        headers={
            "Content-Length": "9",
            "Content-Type": "audio/mpeg",
            "ETag": '"new"',
        },
    )

    async def send(**_kwargs):
        return client, response

    monkeypatch.setattr(remote_media, "send_upstream_request_with_retry", send)
    destination = tmp_path / "chapter.partial"

    with pytest.raises(remote_media.RemoteMediaChangedError):
        await remote_media.download_remote_audio(
            upstream_url=url,
            resource_id="track",
            expected_revision="0" * 64,
            destination=destination,
            max_bytes=1024,
        )

    assert not destination.exists()
    assert client.closed is True
    assert response.closed is True


@pytest.mark.asyncio
async def test_range_passthrough_preserves_partial_response_and_closes_upstream(
    monkeypatch,
):
    client = FakeClient()
    upstream = FakeResponse(
        [b"2345"],
        status_code=206,
        headers={
            "Content-Length": "4",
            "Content-Range": "bytes 2-5/10",
            "Content-Type": "audio/mpeg",
        },
    )
    observed_headers = {}

    async def send(**kwargs):
        observed_headers.update(kwargs["headers"])
        return client, upstream

    monkeypatch.setattr(remote_media, "send_upstream_request_with_retry", send)
    response = await remote_media.remote_audio_passthrough_response(
        upstream_url="https://media.example.test/chapter.mp3",
        resource_id="track",
        client_range_header="bytes=2-5",
        filename="chapter.mp3",
        media_revision="a" * 64,
    )
    body = b"".join([chunk async for chunk in response.body_iterator])

    assert observed_headers["Range"] == "bytes=2-5"
    assert response.status_code == 206
    assert response.headers["content-range"] == "bytes 2-5/10"
    assert response.headers["content-length"] == "4"
    assert body == b"2345"
    assert client.closed is True
    assert upstream.closed is True


@pytest.mark.asyncio
async def test_range_passthrough_preserves_unsatisfied_range(monkeypatch):
    client = FakeClient()
    upstream = FakeResponse(
        [],
        status_code=416,
        headers={"Content-Range": "bytes */10"},
    )

    async def send(**_kwargs):
        return client, upstream

    monkeypatch.setattr(remote_media, "send_upstream_request_with_retry", send)
    response = await remote_media.remote_audio_passthrough_response(
        upstream_url="https://media.example.test/chapter.mp3",
        resource_id="track",
        client_range_header="bytes=20-30",
        filename="chapter.mp3",
        media_revision="a" * 64,
    )

    assert response.status_code == 416
    assert response.headers["content-range"] == "bytes */10"
    assert client.closed is True
    assert upstream.closed is True
