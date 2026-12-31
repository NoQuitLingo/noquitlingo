import asyncio
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import threading

import httpx
import pytest
from PIL import Image

from app.services.content.ocr.paddle_vl_official_api import (
    PaddleOcrVlOfficialApiProvider,
)
from app.services.content.ocr.providers import ContentOcrFileInput
from app.services.core.storage_work import StorageWork


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "label,content,expected",
    [
        ("text", "REMOTE", "REMOTE"),
        (
            "table",
            "<table style='margin:auto'><tr><td>A calm garden.</td></tr><tr><td>Read &amp; learn.</td></tr></table>",
            "A calm garden.\nRead & learn.",
        ),
    ],
)
async def test_official_api_provider_submits_polls_downloads_and_normalizes(
    label, content, expected
):
    jsonl = json.dumps(
        {
            "result": {
                "layoutParsingResults": [
                    {
                        "prunedResult": {
                            "parsing_res_list": [
                                {
                                    "block_label": label,
                                    "block_content": content,
                                    "block_bbox": [1, 2, 21, 22],
                                    "block_id": 1,
                                    "block_order": 0,
                                }
                            ]
                        }
                    }
                ]
            }
        }
    )

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            assert request.headers["Authorization"] == "bearer token"
            assert (
                str(request.url) == "https://paddleocr.aistudio-app.com/api/v2/ocr/jobs"
            )
            assert b'name="model"\r\n\r\nPaddleOCR-VL-1.8\r\n' in request.content
            assert b'"useOcrForImageBlock": true' in request.content
            assert b'"useLayoutDeform": false' in request.content
            return httpx.Response(200, json={"code": 0, "data": {"jobId": "job-1"}})
        if request.url.path.endswith("/job-1"):
            return httpx.Response(
                200,
                json={
                    "code": 0,
                    "data": {
                        "state": "done",
                        "resultUrl": {"jsonUrl": "https://example.test/result.jsonl"},
                    },
                },
            )
        if str(request.url) == "https://example.test/result.jsonl":
            return httpx.Response(200, text=jsonl)
        raise AssertionError(str(request.url))

    provider = PaddleOcrVlOfficialApiProvider(
        api_token="token",
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(handler)
        ),
    )

    result = await provider.scan_image(b"fake-image", "image/jpeg")

    assert (
        result.engine_signature == "paddleocr-vl-1.8:official-api:paddle-vl-parser:v2"
    )
    assert result.regions[0].text == expected


@pytest.mark.asyncio
async def test_official_api_failure_is_unavailable():
    from app.services.content.ocr.content_ocr_service import ContentOcrUnavailable

    provider = PaddleOcrVlOfficialApiProvider(
        api_token="token",
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(
                lambda request: httpx.Response(500, text="nope")
            )
        ),
    )

    with pytest.raises(ContentOcrUnavailable, match="Official API"):
        await provider.scan_image(b"fake-image", "image/jpeg")


@pytest.mark.asyncio
async def test_official_api_unexpected_http_error_redacts_token():
    from app.services.content.ocr.content_ocr_service import ContentOcrUnavailable

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("bearer token", request=request)

    provider = PaddleOcrVlOfficialApiProvider(
        api_token="token",
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(handler)
        ),
    )

    with pytest.raises(ContentOcrUnavailable) as exc_info:
        await provider.scan_image(b"fake-image", "image/jpeg")

    assert "token" not in str(exc_info.value)


@pytest.mark.asyncio
async def test_official_api_streams_borrowed_page_as_bounded_multipart(tmp_path):
    png = BytesIO()
    Image.new("RGB", (20, 30), "white").save(png, format="PNG")
    payload = png.getvalue() + b"synthetic tail" * 100000
    path = tmp_path / "page.png"
    path.write_bytes(payload)
    chunk_sizes = []

    class Transport(httpx.AsyncBaseTransport):
        async def handle_async_request(self, request):
            if request.method == "POST":
                chunks = []
                async for chunk in request.stream:
                    chunk_sizes.append(len(chunk))
                    chunks.append(chunk)
                body = b"".join(chunks)
                assert len(body) == int(request.headers["content-length"])
                assert request.headers["Authorization"] == "bearer token"
                assert b'name="model"\r\n\r\nPaddleOCR-VL-1.8\r\n' in body
                start = body.index(b"Content-Type: image/png\r\n\r\n") + len(
                    b"Content-Type: image/png\r\n\r\n"
                )
                assert (
                    sha256(body[start : start + len(payload)]).digest()
                    == sha256(payload).digest()
                )
                assert (
                    b'filename="content-ocr.png"' in body
                    and str(path).encode() not in body
                )
                return httpx.Response(200, json={"data": {"jobId": "job"}})
            if request.url.path.endswith("/job"):
                return httpx.Response(
                    200,
                    json={
                        "data": {
                            "state": "done",
                            "resultUrl": {"jsonUrl": "https://example.test/result"},
                        }
                    },
                )
            return httpx.Response(200, text="{}\n")

    async with StorageWork() as work:
        provider = PaddleOcrVlOfficialApiProvider(
            api_token="token",
            client_factory=lambda: httpx.AsyncClient(transport=Transport()),
        )
        result = await provider.scan_image(ContentOcrFileInput(path, work), "image/png")
        assert work._resources == 0 and work._admitted == 0
    assert (result.image_width, result.image_height) == (20, 30)
    assert len(chunk_sizes) > 20 and max(chunk_sizes) <= 64 * 1024
    assert path.read_bytes() == payload  # Provider borrows; the service owns deletion.


@pytest.mark.asyncio
@pytest.mark.parametrize("cancel_read", [False, True])
async def test_official_api_drains_file_work_and_closes_after_upload_failure(
    tmp_path, monkeypatch, cancel_read
):
    path = tmp_path / "page.png"
    path.write_bytes(b"a" * 150000)
    original_open = Path.open
    event_loop_thread = threading.get_ident()
    entered, release = threading.Event(), threading.Event()
    calls = []
    handles = []

    class File:
        def __init__(self, raw):
            self.raw = raw

        def read(self, size):
            assert threading.get_ident() != event_loop_thread
            assert 0 < size <= 64 * 1024
            calls.append("read")
            if cancel_read:
                entered.set()
                assert release.wait(5)
            return self.raw.read(size)

        def close(self):
            assert threading.get_ident() != event_loop_thread
            calls.append("close")
            self.raw.close()

        def __getattr__(self, name):
            assert threading.get_ident() != event_loop_thread
            return getattr(self.raw, name)

    def opened(selected, *args, **kwargs):
        if selected != path:
            return original_open(selected, *args, **kwargs)
        assert threading.get_ident() != event_loop_thread
        handle = File(original_open(selected, *args, **kwargs))
        handles.append(handle)
        return handle

    class Transport(httpx.AsyncBaseTransport):
        async def handle_async_request(self, request):
            async for chunk in request.stream:
                if not cancel_read:
                    raise httpx.WriteError("synthetic failed write", request=request)
            raise AssertionError("Canceled transfer must not complete")

    monkeypatch.setattr(Path, "open", opened)
    async with (
        StorageWork() as work,
        httpx.AsyncClient(transport=Transport()) as client,
    ):
        provider = PaddleOcrVlOfficialApiProvider(api_token="token")
        task = asyncio.create_task(
            provider._submit_job(
                client,
                {"Authorization": "bearer token"},
                ContentOcrFileInput(path, work),
                "image/png",
            )
        )
        try:
            if cancel_read:
                assert await asyncio.to_thread(entered.wait, 2)
                task.cancel()
                await asyncio.sleep(0)
                task.cancel()
                await asyncio.sleep(0)
                assert not task.done()
                assert len(handles) == 1 and not handles[0].raw.closed
                release.set()
                with pytest.raises(asyncio.CancelledError):
                    await task
            else:
                with pytest.raises(httpx.WriteError):
                    await task
            assert len(handles) == 1 and handles[0].raw.closed
            assert calls[-1] == "close" and calls.count("close") == 1
            assert work._resources == 0 and work._admitted == 0
            assert path.is_file()
        finally:
            release.set()
            await asyncio.gather(task, return_exceptions=True)
