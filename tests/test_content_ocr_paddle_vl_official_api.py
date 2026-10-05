import json

import httpx
import pytest

from app.services.content.ocr.paddle_vl_official_api import (
    PaddleOcrVlOfficialApiProvider,
)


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
            assert b'name="model"\r\n\r\nPaddleOCR-VL-1.6\r\n' in request.content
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
        result.engine_signature == "paddleocr-vl-1.6:official-api:paddle-vl-parser:v2"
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
