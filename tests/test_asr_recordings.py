import json

import pytest

from app.config import Settings
from app.services.asr import resolve_asr_route
from app.services.asr.recordings import ClipRecognition, prepare_recording
from app.services.voice.shared.errors import ProviderProtocolError


@pytest.fixture(scope="module")
def recording():
    config = Settings(
        _env_file=None,
        USAGE_ENFORCEMENT="self_hosted",
        ASR_SHORT_PROVIDER="deepgram",
        ASR_SHORT_API_KEY="private-fixture",
        ASR_SHORT_FEATURES="clip,podcast_alignment",
    )
    # Optional timestamps do not qualify this adapter for subtitle alignment.
    assert resolve_asr_route(config, "podcast_alignment") is None
    request = prepare_recording(resolve_asr_route(config, "clip"), bytes(32_000))
    assert "private-fixture" not in repr(request)
    return request


@pytest.mark.parametrize(
    "words",
    [
        None,
        [{"word": "unrelated", "start": 0, "end": 1}],
        [{"word": "hello", "start": 0, "end": 1.01}],
        [{"word": "hello", "start": True, "end": 1}],
        [{"word": "hello", "start": 0.9, "end": 0.2}],
    ],
)
def test_deepgram_keeps_text_without_usable_timing(recording, words):
    alternative = {"transcript": " Hello! "}
    if words is not None:
        alternative["words"] = words
    response = {"results": {"channels": [{"alternatives": [alternative]}]}}
    assert recording.decode(
        bytearray(json.dumps(response), "utf-8")
    ) == ClipRecognition("Hello!")


def test_deepgram_does_not_echo_malformed_provider_output(recording):
    with pytest.raises(ProviderProtocolError) as error:
        recording.decode(bytearray(b'{"error":"private-content"}'))
    assert "private-content" not in str(error.value)
