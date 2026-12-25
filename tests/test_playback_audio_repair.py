import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.services.transcription.base import TranscriptionError
from app.services.transcription import playback_audio_repair
from app.services.transcription.playback_audio_repair import (
    AudioTimelineProbe,
    prepare_persistent_playback_audio,
)


def _probe(
    *,
    declared: float,
    decoded: float,
    decode_errors: bool = False,
) -> AudioTimelineProbe:
    return AudioTimelineProbe(
        declared_duration_seconds=declared,
        decoded_duration_seconds=decoded,
        decode_errors=decode_errors,
    )


def test_pyav_probe_compares_declared_duration_with_fully_decoded_samples(
    monkeypatch,
    tmp_path,
):
    class FakeFFmpegError(Exception):
        pass

    class FakeContainer:
        duration = 60_800_000

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def decode(self, *, audio):
            assert audio == 0
            for _ in range(60):
                yield SimpleNamespace(samples=16_000, sample_rate=16_000)

    fake_av = SimpleNamespace(
        time_base=1_000_000,
        error=SimpleNamespace(FFmpegError=FakeFFmpegError),
        open=lambda *_args, **_kwargs: FakeContainer(),
    )
    monkeypatch.setitem(sys.modules, "av", fake_av)

    probe = playback_audio_repair.probe_audio_timeline_with_pyav(
        tmp_path / "episode.mp3"
    )

    assert probe.declared_duration_seconds == pytest.approx(60.8)
    assert probe.decoded_duration_seconds == pytest.approx(60.0)
    assert probe.duration_mismatch is True
    assert probe.reason == "duration_mismatch"


def test_pyav_probe_reports_decoder_errors_without_buffering(monkeypatch, tmp_path):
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

    probe = playback_audio_repair.probe_audio_timeline_with_pyav(
        tmp_path / "episode.mp3"
    )

    assert probe.declared_duration_seconds == pytest.approx(120.0)
    assert probe.decoded_duration_seconds == pytest.approx(1.0)
    assert probe.decode_errors is True
    assert probe.reason == "decode_error_and_duration_mismatch"


def test_no_ffmpeg_allows_healthy_compressed_audio(monkeypatch, tmp_path):
    source_path = tmp_path / "healthy.mp3"
    source_path.write_bytes(b"healthy")
    monkeypatch.setattr(
        playback_audio_repair,
        "_resolve_ffmpeg_executable",
        lambda: None,
    )

    def fake_probe(path: Path) -> AudioTimelineProbe:
        assert path == source_path
        return _probe(declared=60.0, decoded=60.1)

    monkeypatch.setattr(
        playback_audio_repair,
        "probe_audio_timeline_with_pyav",
        fake_probe,
    )

    with prepare_persistent_playback_audio(source_path) as prepared:
        assert prepared.audio_path == source_path
        assert prepared.commit() is None

    assert list(tmp_path.iterdir()) == [source_path]


@pytest.mark.parametrize(
    ("probe", "reason"),
    [
        (_probe(declared=7007.5, decoded=6997.3), "duration_mismatch"),
        (
            _probe(declared=120.0, decoded=120.0, decode_errors=True),
            "decode_error",
        ),
    ],
)
def test_no_ffmpeg_fails_when_playback_repair_is_required(
    monkeypatch,
    tmp_path,
    probe,
    reason,
):
    source_path = tmp_path / "damaged.mp3"
    source_path.write_bytes(b"damaged")
    monkeypatch.setattr(
        playback_audio_repair,
        "_resolve_ffmpeg_executable",
        lambda: None,
    )
    monkeypatch.setattr(
        playback_audio_repair,
        "probe_audio_timeline_with_pyav",
        lambda _path: probe,
    )

    with pytest.raises(TranscriptionError) as exc_info:
        with prepare_persistent_playback_audio(source_path):
            pass

    assert exc_info.value.code == "ffmpeg_required_for_playback_repair"
    assert "owns this local audio" in exc_info.value.message
    assert probe.reason == reason
    assert list(tmp_path.iterdir()) == [source_path]


def test_duration_mismatch_tolerance_allows_exactly_half_a_second():
    assert _probe(declared=60.5, decoded=60.0).duration_mismatch is False
    assert _probe(declared=60.5001, decoded=60.0).duration_mismatch is True


def test_persistent_playback_repair_skips_healthy_audio(monkeypatch, tmp_path):
    source_path = tmp_path / "healthy.mp3"
    source_path.write_bytes(b"healthy")
    monkeypatch.setattr(
        playback_audio_repair,
        "probe_audio_timeline",
        lambda _path, _ffmpeg: _probe(declared=60.0, decoded=60.1),
    )

    with prepare_persistent_playback_audio(
        source_path,
        ffmpeg="ffmpeg",
    ) as prepared:
        assert prepared.audio_path == source_path
        assert prepared.commit() is None

    assert list(tmp_path.iterdir()) == [source_path]


def test_persistent_playback_repair_commits_validated_sibling_for_duration_mismatch(
    monkeypatch,
    tmp_path,
):
    source_path = tmp_path / "42_episode.mp3"
    source_path.write_bytes(b"damaged")
    probes = iter(
        [
            _probe(declared=7007.503673, decoded=6997.315938),
            _probe(declared=6997.315938, decoded=6997.315938),
        ]
    )
    monkeypatch.setattr(
        playback_audio_repair,
        "probe_audio_timeline",
        lambda _path, _ffmpeg: next(probes),
    )

    commands: list[list[str]] = []

    def fake_run(command: list[str], **_kwargs):
        commands.append(command)
        Path(command[-1]).write_bytes(b"repaired mp3")
        return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

    monkeypatch.setattr(playback_audio_repair.subprocess, "run", fake_run)

    with prepare_persistent_playback_audio(
        source_path,
        ffmpeg="ffmpeg",
    ) as prepared:
        assert prepared.audio_path != source_path
        assert prepared.audio_path.name.endswith(".tmp.mp3")
        metadata = prepared.commit()

    assert metadata is not None
    assert metadata.source_path == str(source_path)
    assert metadata.repaired_path == str(
        tmp_path / "42_episode.noquitlingo-repaired.mp3"
    )
    assert metadata.reason == "duration_mismatch"
    assert metadata.source_duration_seconds == pytest.approx(7007.503673)
    assert metadata.repaired_duration_seconds == pytest.approx(6997.315938)
    assert Path(metadata.repaired_path).read_bytes() == b"repaired mp3"
    assert source_path.read_bytes() == b"damaged"
    assert "libmp3lame" in commands[0]
    assert "-write_xing" in commands[0]


def test_persistent_playback_repair_cleans_staged_file_without_commit(
    monkeypatch,
    tmp_path,
):
    source_path = tmp_path / "42_episode.mp3"
    source_path.write_bytes(b"damaged")
    probes = iter(
        [
            _probe(declared=120.0, decoded=119.0, decode_errors=True),
            _probe(declared=119.0, decoded=119.0),
        ]
    )
    monkeypatch.setattr(
        playback_audio_repair,
        "probe_audio_timeline",
        lambda _path, _ffmpeg: next(probes),
    )

    def fake_run(command: list[str], **_kwargs):
        Path(command[-1]).write_bytes(b"repaired mp3")
        return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

    monkeypatch.setattr(playback_audio_repair.subprocess, "run", fake_run)

    staged_path: Path | None = None
    with prepare_persistent_playback_audio(
        source_path,
        ffmpeg="ffmpeg",
    ) as prepared:
        staged_path = prepared.audio_path
        assert staged_path.exists()

    assert staged_path is not None
    assert not staged_path.exists()
    assert not (tmp_path / "42_episode.noquitlingo-repaired.mp3").exists()
    assert source_path.exists()


def test_persistent_playback_repair_rejects_invalid_output(monkeypatch, tmp_path):
    source_path = tmp_path / "42_episode.mp3"
    source_path.write_bytes(b"damaged")
    probes = iter(
        [
            _probe(declared=120.0, decoded=100.0, decode_errors=True),
            _probe(declared=120.0, decoded=100.0, decode_errors=True),
        ]
    )
    monkeypatch.setattr(
        playback_audio_repair,
        "probe_audio_timeline",
        lambda _path, _ffmpeg: next(probes),
    )

    def fake_run(command: list[str], **_kwargs):
        Path(command[-1]).write_bytes(b"still damaged")
        return subprocess.CompletedProcess(command, 0, stdout="", stderr="")

    monkeypatch.setattr(playback_audio_repair.subprocess, "run", fake_run)

    with pytest.raises(TranscriptionError) as exc_info:
        with prepare_persistent_playback_audio(source_path, ffmpeg="ffmpeg"):
            pass

    assert exc_info.value.code == "audio_recovery_failed"
    assert source_path.exists()
    assert not (tmp_path / "42_episode.noquitlingo-repaired.mp3").exists()
    assert not list(tmp_path.glob("*.tmp.mp3"))
