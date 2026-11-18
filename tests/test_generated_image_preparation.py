from hashlib import sha256
import pickle
from types import SimpleNamespace

import httpx
import pytest

from app.services.ai_tools import generated_image_preparation as preparation
from app.services.ai_tools import image_generation as generation
from app.services.core.storage_work import StorageWork
from tests.helpers.generated_images import raster


@pytest.mark.parametrize(
    "format,mime",
    [("PNG", "image/png"), ("JPEG", "image/jpeg"), ("WEBP", "image/webp")],
)
def test_raster_validation_preserves_exact_original(format, mime, tmp_path):
    path = tmp_path / "image"
    original = raster(format)
    path.write_bytes(original)
    before = path.stat()
    result = preparation.validate_generated_image(path)
    assert result.mime_type == mime
    assert result.identity.sha256 == sha256(original).hexdigest()
    assert result.identity.size_bytes == len(original)
    assert (
        path.read_bytes() == original and path.stat().st_mtime_ns == before.st_mtime_ns
    )
    assert pickle.loads(pickle.dumps(result)) == result


@pytest.mark.parametrize(
    "payload",
    [b"", b"not-raster /private/secret", b"<svg></svg>", raster()[:40], raster("GIF")],
)
def test_invalid_or_non_raster_bytes_are_rejected_without_exposing_text(
    payload, tmp_path
):
    path = tmp_path / "private-image"
    path.write_bytes(payload)
    with pytest.raises(preparation.GeneratedImagePreparationError) as raised:
        preparation.validate_generated_image(path)
    assert str(raised.value) == "image.invalid_bytes"
    assert str(pickle.loads(pickle.dumps(raised.value))) == "image.invalid_bytes"
    assert path.read_bytes() == payload


def test_encoded_and_pixel_limits_precede_decode(tmp_path, monkeypatch):
    path = tmp_path / "large"
    with path.open("wb") as output:
        output.truncate(preparation.MAX_IMAGE_BYTES + 1)
    with pytest.raises(preparation.GeneratedImagePreparationError):
        preparation.validate_generated_image(path)
    path.write_bytes(b"header")

    class Header:
        format, width, height = "PNG", preparation.MAX_IMAGE_PIXELS + 1, 1

        def __enter__(self):
            return self

        def __exit__(self, *_):
            pass

        def load(self):
            pytest.fail("Oversized raster must not decode")

        def verify(self):
            pytest.fail("Oversized raster must not decode")

    monkeypatch.setattr(preparation.Image, "open", lambda _: Header())
    with pytest.raises(preparation.GeneratedImagePreparationError):
        preparation.validate_generated_image(path)


class Body(httpx.AsyncByteStream):
    def __init__(self, payload):
        self.payload, self.closed = payload, False

    async def __aiter__(self):
        for start in range(0, len(self.payload), 8192):
            yield self.payload[start : start + 8192]

    async def aclose(self):
        self.closed = True


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "case",
    [
        "valid",
        "metadata_limit",
        "image_limit",
        "short",
        "encoded",
        "redirect",
        "unsafe_url",
        "invalid_json",
        "exists",
    ],
)
async def test_provider_transport_is_bounded_exclusive_and_never_forwards_bearer(
    case, tmp_path, monkeypatch
):
    import json

    image = raster()
    requests, bodies = [], []

    async def handler(request):
        requests.append(request)
        if request.method == "POST":
            assert request.url.host == "open.bigmodel.cn"
            assert request.headers["authorization"] == "Bearer synthetic-secret"
            url = (
                "http://images.example.invalid/image"
                if case == "unsafe_url"
                else "https://images.example.invalid/image"
            )
            payload = json.dumps({"data": [{"url": url}]}).encode()
            if case == "metadata_limit":
                payload = b" " * (64 * 1024 + 1)
            if case == "invalid_json":
                payload = b"private broken result"
            body = Body(payload)
            bodies.append(body)
            return httpx.Response(200, stream=body)
        assert "authorization" not in request.headers
        assert request.headers["accept-encoding"] == "identity"
        payload = image
        headers = {}
        if case == "image_limit":
            payload = b"x" * (preparation.MAX_IMAGE_BYTES + 1)
        if case == "short":
            headers["content-length"] = str(len(image) + 1)
        if case == "encoded":
            headers["content-encoding"] = "gzip"
        if case == "redirect":
            headers["location"] = "https://private.invalid/redirect"
        body = Body(payload)
        bodies.append(body)
        return httpx.Response(
            302 if case == "redirect" else 200, headers=headers, stream=body
        )

    client = httpx.AsyncClient

    def isolated(**kwargs):
        assert kwargs["follow_redirects"] is False
        return client(transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr(generation.httpx, "AsyncClient", isolated)
    work = StorageWork()
    files = SimpleNamespace(work=work)
    owner = generation.ImageGenerationService(
        files, None, SimpleNamespace(ZHIPU_API_KEY="synthetic-secret")
    )
    destination = tmp_path / "image"
    if case == "exists":
        destination.write_bytes(b"owned by another request")
    try:
        if case == "valid":
            await owner._call_zhipu_api("prompt", destination)
            assert destination.read_bytes() == image
        else:
            with pytest.raises(Exception):
                await owner._call_zhipu_api("prompt", destination)
        assert all(body.closed for body in bodies)
        if case in {"metadata_limit", "unsafe_url", "invalid_json"}:
            assert len(requests) == 1 and not destination.exists()
        if case == "exists":
            assert destination.read_bytes() == b"owned by another request"
        if case == "image_limit":
            assert destination.stat().st_size <= preparation.MAX_IMAGE_BYTES
        assert len(requests) <= 2
    finally:
        await work.aclose()
