import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.services.transcription import faster_whisper_engine
from app.services.transcription.base import TranscriptionError
from app.services.transcription.faster_whisper_engine import FasterWhisperEngine


def _word(start: float, end: float, text: str):
    return SimpleNamespace(start=start, end=end, word=text, probability=0.99)


def _segment(start: float, end: float, text: str, words: list[object]):
    return SimpleNamespace(
        start=start,
        end=end,
        text=text,
        avg_logprob=-0.1,
        words=words,
    )


def test_faster_whisper_allows_healthy_compressed_audio_without_system_ffmpeg(
    monkeypatch, tmp_path
):
    source_path = tmp_path / "healthy.mp3"
    source_path.write_bytes(b"healthy mp3")
    probed_paths: list[Path] = []
    monkeypatch.setattr(
        faster_whisper_engine,
        "_pyav_reports_decode_errors",
        lambda path: probed_paths.append(path) or False,
    )
    monkeypatch.setattr(faster_whisper_engine.shutil, "which", lambda _name: None)
    monkeypatch.setattr(faster_whisper_engine.settings, "TRANSCRIPTION_FFMPEG_PATH", "")

    with faster_whisper_engine._prepare_faster_whisper_input(source_path) as prepared:
        assert prepared == source_path

    assert probed_paths == [source_path]


def test_faster_whisper_requires_ffmpeg_for_unrecoverable_pyav_audio(
    monkeypatch, tmp_path
):
    source_path = tmp_path / "damaged.mp3"
    source_path.write_bytes(b"damaged mp3")
    monkeypatch.setattr(faster_whisper_engine.shutil, "which", lambda _name: None)
    monkeypatch.setattr(faster_whisper_engine.settings, "TRANSCRIPTION_FFMPEG_PATH", "")
    monkeypatch.setattr(
        faster_whisper_engine,
        "_pyav_reports_decode_errors",
        lambda path: path == source_path,
    )

    with pytest.raises(TranscriptionError) as exc_info:
        with faster_whisper_engine._prepare_faster_whisper_input(source_path):
            pass

    assert exc_info.value.code == "ffmpeg_required_for_audio_recovery"
    assert "winget install --id Gyan.FFmpeg -e" in exc_info.value.message
    assert "restart LumoraLingo" in exc_info.value.message


def test_pyav_preflight_detects_decoder_errors_without_buffering(monkeypatch, tmp_path):
    class FakeFFmpegError(Exception):
        pass

    class FakeContainer:
        duration = 120_000_000

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def decode(self, *, audio):
            assert audio == 0
            yield SimpleNamespace(samples=16_000, sample_rate=16_000)
            raise FakeFFmpegError("invalid packet")

    fake_av = SimpleNamespace(
        time_base=1_000_000,
        error=SimpleNamespace(FFmpegError=FakeFFmpegError),
        open=lambda *_args, **_kwargs: FakeContainer(),
    )
    monkeypatch.setitem(sys.modules, "av", fake_av)
    source_path = tmp_path / "damaged.mp3"

    assert faster_whisper_engine._pyav_reports_decode_errors(source_path) is True


def test_pyav_preflight_detects_large_early_eof(monkeypatch, tmp_path):
    class FakeFFmpegError(Exception):
        pass

    class FakeContainer:
        duration = 120_000_000

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def decode(self, *, audio):
            assert audio == 0
            for _ in range(10):
                yield SimpleNamespace(samples=16_000, sample_rate=16_000)

    fake_av = SimpleNamespace(
        time_base=1_000_000,
        error=SimpleNamespace(FFmpegError=FakeFFmpegError),
        open=lambda *_args, **_kwargs: FakeContainer(),
    )
    monkeypatch.setitem(sys.modules, "av", fake_av)
    source_path = tmp_path / "truncated.mp3"

    assert faster_whisper_engine._pyav_reports_decode_errors(source_path) is True


def test_faster_whisper_uses_configured_ffmpeg_path(monkeypatch, tmp_path):
    configured_path = tmp_path / "custom-ffmpeg.exe"
    configured_path.write_bytes(b"executable")
    monkeypatch.setattr(
        faster_whisper_engine.settings,
        "TRANSCRIPTION_FFMPEG_PATH",
        str(configured_path),
    )
    monkeypatch.setattr(faster_whisper_engine.shutil, "which", lambda _name: None)

    assert faster_whisper_engine._resolve_ffmpeg_executable() == str(configured_path)


def test_faster_whisper_normalizes_compressed_audio_after_decode_errors(
    monkeypatch, tmp_path
):
    source_path = tmp_path / "recoverable.mp3"
    source_path.write_bytes(b"damaged mp3")
    commands: list[list[str]] = []

    def fake_run(command: list[str], **_kwargs):
        commands.append(command)
        if "-xerror" in command:
            return subprocess.CompletedProcess(command, 1, stderr="invalid packet")

        normalized_path = Path(command[-1])
        normalized_path.write_bytes(b"RIFF" + bytes(64))
        return subprocess.CompletedProcess(command, 0, stderr="")

    monkeypatch.setattr(faster_whisper_engine.shutil, "which", lambda _name: "ffmpeg")
    monkeypatch.setattr(faster_whisper_engine.subprocess, "run", fake_run)

    normalized_path: Path | None = None
    with faster_whisper_engine._prepare_faster_whisper_input(source_path) as prepared:
        normalized_path = prepared
        assert prepared != source_path
        assert prepared.suffix == ".wav"
        assert prepared.is_file()

    assert normalized_path is not None
    assert not normalized_path.exists()
    assert len(commands) == 2
    assert "-xerror" in commands[0]
    assert "ignore_err" in commands[1]


def test_faster_whisper_regroups_word_timestamps_into_sentence_segments():
    raw_segments = [
        _segment(
            25.46,
            29.98,
            "First up, I started thinking about obsession and why no one",
            [
                _word(25.46, 25.70, " First"),
                _word(25.70, 25.88, " up,"),
                _word(26.88, 26.96, " I"),
                _word(26.96, 27.22, " started"),
                _word(27.22, 27.50, " thinking"),
                _word(27.50, 27.84, " about"),
                _word(27.84, 28.38, " obsession"),
                _word(28.38, 28.84, " and"),
                _word(28.84, 29.26, " why"),
                _word(29.26, 29.76, " no"),
                _word(29.76, 29.98, " one"),
            ],
        ),
        _segment(
            29.98,
            35.04,
            "understands obsession. I think literally no one understands why obsession is the way it is.",
            [
                _word(29.98, 30.50, " understands"),
                _word(30.50, 30.94, " obsession."),
                _word(31.60, 31.60, " I"),
                _word(31.60, 31.92, " think"),
                _word(31.92, 32.70, " literally"),
                _word(32.70, 33.06, " no"),
                _word(33.06, 33.20, " one"),
                _word(33.20, 33.68, " understands"),
                _word(33.68, 33.96, " why"),
                _word(33.96, 34.30, " obsession"),
                _word(34.30, 34.50, " is"),
                _word(34.50, 34.62, " the"),
                _word(34.62, 34.72, " way"),
                _word(34.72, 34.84, " it"),
                _word(34.84, 35.04, " is."),
            ],
        ),
    ]

    segments = FasterWhisperEngine._parse_raw_segments(raw_segments, language="en")

    assert [segment.text for segment in segments] == [
        "First up, I started thinking about obsession and why no one understands obsession.",
        "I think literally no one understands why obsession is the way it is.",
    ]
    assert segments[0].start_time == 25.46
    assert segments[0].end_time == 30.94


def test_faster_whisper_preserves_tokenizer_spacing_for_hyphenated_words():
    raw_segments = [
        _segment(
            0.0,
            2.0,
            "Self-centered co-workers agree.",
            [
                _word(0.0, 0.3, " Self"),
                _word(0.3, 0.6, "-centered"),
                _word(0.6, 0.9, " co"),
                _word(0.9, 1.2, "-workers"),
                _word(1.2, 1.7, " agree"),
                _word(1.7, 2.0, "."),
            ],
        )
    ]

    segments = FasterWhisperEngine._parse_raw_segments(raw_segments, language="en")

    assert [segment.text for segment in segments] == ["Self-centered co-workers agree."]


@pytest.mark.parametrize(
    ("words", "expected"),
    [
        ([" Wait", " -", " no", "."], "Wait - no."),
        ([" Mm", "-hmm", "."], "Mm-hmm."),
        (
            [" Spell", " F", " -", " L", " -", " O", " -", " W", "."],
            "Spell F - L - O - W.",
        ),
    ],
)
def test_faster_whisper_keeps_tokenizer_distinction_between_dashes_and_compounds(
    words: list[str], expected: str
):
    timestamped_words = [
        _word(float(index), float(index + 1), word) for index, word in enumerate(words)
    ]
    raw_segments = [_segment(0.0, float(len(words)), expected, timestamped_words)]

    segments = FasterWhisperEngine._parse_raw_segments(raw_segments, language="en")

    assert [segment.text for segment in segments] == [expected]
