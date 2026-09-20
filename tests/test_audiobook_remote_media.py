import asyncio

from fastapi import FastAPI, HTTPException
import httpx
import pytest
from starlette.middleware.gzip import GZipMiddleware

from app.services.content.audiobook import remote_media


class FakeClient:
    def __init__(self):
        self.closed = False

    async def aclose(self):
        self.closed = True


class FakeResponse:
    def __init__(self, chunks, *, headers, status_code=200):
        self.status_code = status_code
        self.headers = headers
        self._chunks = chunks
        self.closed = False
        self.reads = 0

    async def aiter_raw(self, chunk_size=None):
        assert chunk_size is None or chunk_size > 0
        for chunk in self._chunks:
            self.reads += 1
            yield chunk

    async def aclose(self):
        self.closed = True


@pytest.mark.asyncio
@pytest.mark.parametrize("declared_length", [None, "29"])
async def test_completed_temporary_download_replaces_interrupted_file(
    tmp_path, monkeypatch, declared_length
):
    payload = b"complete audiobook file bytes"
    assert len(payload) == 29
    client = FakeClient()
    headers = {"Content-Type": "audio/mpeg"}
    if declared_length:
        headers["Content-Length"] = declared_length
    upstream = FakeResponse([payload[:8], payload[8:]], headers=headers)

    async def send(**kwargs):
        assert "Range" not in kwargs["headers"]
        assert "Authorization" not in kwargs["headers"]
        return client, upstream

    monkeypatch.setattr(remote_media, "send_upstream_request_with_retry", send)
    destination = tmp_path / "chapter.mp3"
    destination.write_bytes(b"stale partial bytes")
    result = await remote_media.download_remote_audio(
        upstream_url="https://media.example.test/chapter.mp3",
        resource_id="track",
        destination=destination,
        max_bytes=1024,
    )
    assert destination.read_bytes() == payload
    assert result.byte_size == len(payload)
    assert client.closed and upstream.closed
    assert not list(tmp_path.glob("*.tmp"))


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "chunks,headers,status,max_bytes,error",
    [
        ([b"short"], {"Content-Length": "100"}, 200, 1024, RuntimeError),
        ([], {}, 200, 1024, RuntimeError),
        ([b"too big"], {}, 200, 2, remote_media.RemoteMediaTooLargeError),
        ([b"partial"], {"Content-Range": "bytes 0-6/10"}, 206, 1024, HTTPException),
        ([b"compressed"], {"Content-Encoding": "gzip"}, 200, 1024, HTTPException),
        ([b"file"], {"Content-Length": "bad"}, 200, 1024, ValueError),
    ],
)
async def test_incomplete_invalid_or_oversized_download_never_publishes(
    tmp_path, monkeypatch, chunks, headers, status, max_bytes, error
):
    client = FakeClient()
    upstream = FakeResponse(chunks, headers=headers, status_code=status)

    async def send(**_kwargs):
        return client, upstream

    monkeypatch.setattr(remote_media, "send_upstream_request_with_retry", send)
    destination = tmp_path / "chapter.mp3"
    with pytest.raises(error):
        await remote_media.download_remote_audio(
            upstream_url="https://media.example.test/chapter.mp3",
            resource_id="track",
            destination=destination,
            max_bytes=max_bytes,
        )
    assert not destination.exists()
    assert not list(tmp_path.glob("*.tmp"))
    assert client.closed and upstream.closed


async def relay(**kwargs):
    return await remote_media.remote_audio_passthrough_response(
        upstream_url="https://media.example.test/chapter.mp3",
        resource_id="track",
        filename="chapter.mp3",
        media_revision="a" * 64,
        **kwargs,
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "status,range_header,headers",
    [
        (206, "bytes=2-5", {"Content-Length": "4", "Content-Range": "bytes 2-5/10"}),
        (200, None, {"Content-Length": "4"}),
    ],
)
async def test_relay_streams_without_preparing_and_preserves_ranges(
    monkeypatch, status, range_header, headers
):
    client = FakeClient()
    upstream = FakeResponse([b"23", b"45"], status_code=status, headers=headers)
    observed = {}

    async def send(**kwargs):
        observed.update(kwargs)
        return client, upstream

    monkeypatch.setattr(remote_media, "send_upstream_request_with_retry", send)
    response = await relay(client_range_header=range_header)
    assert upstream.reads == 0
    assert observed["headers"].get("Range") == range_header
    assert response.status_code == status
    assert response.headers["content-length"] == "4"
    assert response.headers["x-source-revision"] == "a" * 64
    assert b"".join([chunk async for chunk in response.body_iterator]) == b"2345"
    assert client.closed and upstream.closed


@pytest.mark.asyncio
async def test_relay_preserves_unsatisfied_range_without_publisher_error_body(
    monkeypatch,
):
    client = FakeClient()
    upstream = FakeResponse(
        [b"private provider error"],
        status_code=416,
        headers={"Content-Range": "bytes */10", "Content-Length": "22"},
    )

    async def send(**_kwargs):
        return client, upstream

    monkeypatch.setattr(remote_media, "send_upstream_request_with_retry", send)
    response = await relay(client_range_header="bytes=20-30")
    assert response.status_code == 416
    assert response.headers["content-range"] == "bytes */10"
    assert response.body == b""
    assert client.closed and upstream.closed


@pytest.mark.asyncio
@pytest.mark.parametrize("fallback", [False, True])
async def test_relay_head_uses_actual_headers_and_closes_without_reading(
    monkeypatch, fallback
):
    clients = [FakeClient(), FakeClient()]
    responses = [
        FakeResponse(
            [],
            status_code=405 if fallback else 200,
            headers={} if fallback else {"Content-Length": "100"},
        ),
        FakeResponse(
            [b"x"],
            status_code=206,
            headers={"Content-Range": "bytes 0-0/100", "Content-Length": "1"},
        ),
    ]
    requests = []

    async def send(**kwargs):
        index = len(requests)
        requests.append(kwargs)
        return clients[index], responses[index]

    monkeypatch.setattr(remote_media, "send_upstream_request_with_retry", send)
    response = await relay(client_range_header=None, method="HEAD")
    assert response.status_code == 200
    assert response.body == b""
    assert response.headers["content-length"] == "100"
    assert "content-range" not in response.headers
    assert requests[0]["method"] == "HEAD"
    if fallback:
        assert requests[1]["headers"]["Range"] == "bytes=0-0"
    assert all(client.closed for client in clients[: len(requests)])
    assert all(response.reads == 0 for response in responses)


@pytest.mark.asyncio
async def test_relay_preserves_identity_bytes_through_application_compression(
    monkeypatch,
):
    payload = b"compressible audio" * 100
    upstream = FakeResponse([payload], headers={"Content-Length": str(len(payload))})
    client = FakeClient()

    async def send(**_kwargs):
        return client, upstream

    monkeypatch.setattr(remote_media, "send_upstream_request_with_retry", send)
    app = FastAPI()
    app.add_middleware(GZipMiddleware, minimum_size=1)

    @app.get("/audio")
    async def audio():
        return await relay(client_range_header=None)

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as browser:
        response = await browser.get("/audio", headers={"Accept-Encoding": "gzip"})
    assert response.content == payload
    assert response.headers["Content-Encoding"] == "identity"
    assert response.headers["Content-Length"] == str(len(payload))
    assert client.closed and upstream.closed


@pytest.mark.asyncio
async def test_relay_does_not_coalesce_small_upstream_chunks(monkeypatch):
    release = asyncio.Event()

    class DelayedStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b"first"
            await release.wait()
            yield b"last"

    upstream = httpx.Response(200, stream=DelayedStream())
    client = FakeClient()

    async def send(**_kwargs):
        return client, upstream

    monkeypatch.setattr(remote_media, "send_upstream_request_with_retry", send)
    response = await relay(client_range_header=None)
    try:
        assert await asyncio.wait_for(anext(response.body_iterator), 1) == b"first"
        assert not release.is_set()
    finally:
        release.set()
    assert b"".join([chunk async for chunk in response.body_iterator]) == b"last"
    assert client.closed and upstream.is_closed


@pytest.mark.asyncio
async def test_relay_cancellation_closes_active_upstream(monkeypatch):
    entered = asyncio.Event()
    client = FakeClient()

    class BlockingResponse(FakeResponse):
        async def aiter_raw(self, chunk_size=None):
            yield b"first"
            entered.set()
            await asyncio.Event().wait()

    upstream = BlockingResponse([], headers={})

    async def send(**_kwargs):
        return client, upstream

    monkeypatch.setattr(remote_media, "send_upstream_request_with_retry", send)
    response = await relay(client_range_header=None)

    async def consume():
        async for _chunk in response.body_iterator:
            pass

    task = asyncio.create_task(consume())
    await asyncio.wait_for(entered.wait(), 2)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert client.closed and upstream.closed
