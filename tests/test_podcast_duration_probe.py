import re

import httpx
import pytest

from app.services.content.podcast import podcast_duration_probe as probe

SOURCE = "https://1.1.1.1/episode.mp3"


class Body(httpx.AsyncByteStream):
    def __init__(self, data):
        self.data = data
        self.read = self.closed = False

    async def __aiter__(self):
        self.read = True
        yield self.data

    async def aclose(self):
        self.closed = True


def serve(monkeypatch, handler):
    monkeypatch.setattr(
        probe,
        "create_podcast_http_client",
        lambda **_: httpx.AsyncClient(transport=httpx.MockTransport(handler)),
    )


def mp3_frame(rate_byte, length):
    # MPEG-1 Layer III, 44.1 kHz, stereo. No text metadata in these frames.
    return bytes((0xFF, 0xFB, rate_byte, 0x00)) + bytes(length - 4)


@pytest.mark.asyncio
async def test_rss_duration_does_not_open_media_stream(monkeypatch):
    def unexpected(*args, **kwargs):
        pytest.fail("publisher duration must not open a media stream")

    monkeypatch.setattr(probe, "create_podcast_http_client", unexpected)
    assert await probe.publisher_audio_milliseconds(SOURCE, 61) == 61000


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["cbr", "xing", "varying"])
async def test_mp3_samples_skip_large_id3_and_require_consistent_evidence(
    monkeypatch, mode
):
    tag_bytes = 160_000
    synchsafe = bytes((tag_bytes >> i) & 127 for i in (21, 14, 7, 0))
    prefix = b"ID3\x04\x00\x00" + synchsafe + bytes(tag_bytes)
    frame = mp3_frame(0x90, 417)  # 128 kb/s
    audio = frame * 1000
    if mode == "xing":
        xing = (
            b"Xing"
            + b"\x00\x00\x00\x03"
            + (999).to_bytes(4, "big")
            + len(audio).to_bytes(4, "big")
        )
        audio = audio[:36] + xing + audio[36 + len(xing) :]
    elif mode == "varying":
        audio = frame * 500 + mp3_frame(0xB0, 626) * 500  # 192 kb/s tail
    data = prefix + audio
    reads = []

    def handler(request):
        assert request.method == "GET"
        start, end = map(
            int, re.fullmatch(r"bytes=(\d+)-(\d+)", request.headers["Range"]).groups()
        )
        end = min(end, len(data) - 1)
        reads.append((start, end))
        assert request.headers["Accept-Encoding"] == "identity"
        # Chunked is OK: Content-Range supplies size without a HEAD request.
        return httpx.Response(
            206,
            headers={"Content-Range": f"bytes {start}-{end}/{len(data)}"},
            stream=Body(data[start : end + 1]),
        )

    serve(monkeypatch, handler)
    if mode == "varying":
        with pytest.raises(probe.PodcastDurationUnavailable, match="variable_bitrate"):
            await probe.publisher_audio_milliseconds(SOURCE, None)
    else:
        expected_ms = 26063 if mode == "cbr" else 26097
        assert await probe.publisher_audio_milliseconds(SOURCE, None) == expected_ms
    assert [start for start, _ in reads[:2]] == [0, len(prefix)]
    assert len(reads) == (2 if mode == "xing" else 4)
    assert sum(end - start + 1 for start, end in reads) <= 128 * 1024


@pytest.mark.asyncio
async def test_ignored_range_is_closed_without_reading_body(monkeypatch):
    body = Body(b"must not be read")
    serve(monkeypatch, lambda _: httpx.Response(200, stream=body))
    with pytest.raises(probe.PodcastDurationUnavailable) as exc:
        await probe.publisher_audio_milliseconds(SOURCE, None)
    assert not exc.value.transient and body.closed and not body.read


@pytest.mark.asyncio
async def test_probe_rejects_nonpublic_redirect_before_following_it(monkeypatch):
    calls = []

    def redirect(request):
        calls.append(request)
        return httpx.Response(302, headers={"Location": "https://127.0.0.1/private"})

    serve(monkeypatch, redirect)
    with pytest.raises(
        probe.PodcastDurationUnavailable, match="source_not_public_https"
    ):
        await probe.publisher_audio_milliseconds(SOURCE, None)
    assert len(calls) == 1
