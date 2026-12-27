"""Offline coverage for the billable Assistant adapter diagnostic."""

import asyncio
import json
import wave
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.services.assistant import configured
from app.services.assistant.provider import Requested
from app.services.voice.realtime_conversation.models import (
    ConversationAudioChunk,
    ConversationTranscriptDelta,
)
from scripts import diagnose_live_assistant as probe

DUPLEX = "gemini-live-duplex-1"
COMMAND = ["--model", DUPLEX, "--send-synthetic"]


@pytest.fixture
def opening(monkeypatch):
    models = configured.AssistantModels(DUPLEX)
    monkeypatch.setattr(configured, "available_models", lambda _: {DUPLEX: models})
    opener = AsyncMock()
    monkeypatch.setattr(configured, "open_live_session", opener)
    return opener


def write_wav(path, pcm, rate=16_000):
    with wave.open(str(path), "wb") as output:
        output.setparams((1, 2, rate, 0, "NONE", ""))
        output.writeframes(pcm)


@pytest.mark.parametrize(
    "args, required",
    [
        (["--model", DUPLEX], "--send-synthetic"),
        (COMMAND, "--synthetic-speech-wav"),
        ([*COMMAND, "--resume"], "gemini-4-live"),
        (
            [
                "--model",
                "gemini-4-live",
                "--send-synthetic",
                "--synthetic-speech-wav",
                "x",
            ],
            "--synthetic-speech-wav requires",
        ),
    ],
)
def test_duplex_cli_rejects_unsupported_or_incomplete_requests(
    opening, capsys, args, required
):
    with pytest.raises(SystemExit) as exc:
        probe.main(args)
    assert exc.value.code == 2
    assert required in capsys.readouterr().err.split("error:")[-1]
    opening.assert_not_awaited()


@pytest.mark.parametrize(
    "rate, sample, count",
    [(24_000, b"\x01\0", 640), (16_000, b"\x01\0", 240_001), (16_000, b"\0\0", 640)],
)
def test_invalid_speech_never_opens_a_session(
    opening, tmp_path, capsys, rate, sample, count
):
    path = tmp_path / "private.wav"
    write_wav(path, sample * count, rate)
    with pytest.raises(SystemExit) as exc:
        probe.main([*COMMAND, "--synthetic-speech-wav", str(path)])
    assert exc.value.code == 2
    error = capsys.readouterr().err
    assert "16 kHz mono PCM16" in error and path.name not in error
    opening.assert_not_awaited()


@pytest.mark.parametrize(
    "role, duration, exit_code",
    [("assistant", 1234, 0), ("user", 1234, 1), ("assistant", None, 1)],
)
def test_duplex_requires_spoken_tool_result_and_close_usage(
    opening, tmp_path, capsys, role, duration, exit_code
):
    path = tmp_path / "private.wav"
    pcm = b"\x01\0" * 641
    write_wav(path, pcm)
    sent = []
    streamed = asyncio.Event()

    async def send_audio(packet):
        sent.append(packet)
        if len(sent) == 3:
            streamed.set()

    async def events():
        await asyncio.wait_for(streamed.wait(), 1)
        yield ConversationAudioChunk(b"\x01\0")  # preamble
        yield Requested("private-id", "read_context", {})
        yield ConversationAudioChunk(bytes(32))  # silence
        phrase = session.submit.await_args.args[1].data.snapshot.sentence
        yield ConversationTranscriptDelta(role, phrase)
        yield ConversationAudioChunk(b"\x02\0")

    # No text, context-turn, input-commit, checkpoint or GPT-Live APIs.
    session = SimpleNamespace(
        send_audio=send_audio,
        events=events,
        submit=AsyncMock(),
        close=AsyncMock(return_value={"duration_ms": duration} if duration else {}),
    )
    opening.return_value = session
    assert probe.main([*COMMAND, "--synthetic-speech-wav", str(path)]) == exit_code
    assert sent == [pcm[:1280], b"\x01\0" + bytes(1278), bytes(1280)]
    assert opening.await_args.args[:2] == ("gemini", "synthetic")
    assert set(opening.await_args.args[2]) == {"read_context"}
    assert opening.await_args.kwargs["models"].voice == DUPLEX
    output = capsys.readouterr().out
    phrase = session.submit.await_args.args[1].data.snapshot.sentence
    assert "private" not in output and phrase not in output
    receipt = json.loads(output)
    assert receipt["api"] == "v1beta/interactions/live" and "sdk" not in receipt
    assert receipt["calls"] == 1 and receipt["audio_bytes"] == 2
    assert receipt["echo"] is (role == "assistant")
    assert receipt["closed"] and receipt["duration_ms"] == duration
