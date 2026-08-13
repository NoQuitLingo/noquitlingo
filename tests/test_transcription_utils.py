from pathlib import Path

import pytest

from app.services.transcription.schemas import TranscriptionSegment
from app.services.transcription.utils import (
    _is_duplicate_text,
    _load_audio_flexible,
    _normalize_audio,
    adjust_segment_timestamps,
    chunk_audio,
    cleanup_chunks,
    get_audio_duration,
    merge_overlapping_segments,
)


def _install_failing_audio_backends(monkeypatch) -> None:
    import sys
    import types

    class BrokenTorchaudio:
        @staticmethod
        def load(_path):
            raise RuntimeError("torchaudio failed")

    def broken_funasr_loader(_path, fs=16000):
        raise RuntimeError(f"FunASR failed at {fs}Hz")

    fake_load_utils = types.SimpleNamespace(
        load_audio_text_image_video=broken_funasr_loader
    )
    fake_funasr_utils = types.SimpleNamespace(load_utils=fake_load_utils)
    fake_funasr = types.SimpleNamespace(utils=fake_funasr_utils)

    class FakeTorchModule:
        class Tensor:  # pragma: no cover - type check target only
            pass

    monkeypatch.setitem(sys.modules, "torchaudio", BrokenTorchaudio)
    monkeypatch.setitem(sys.modules, "funasr", fake_funasr)
    monkeypatch.setitem(sys.modules, "funasr.utils", fake_funasr_utils)
    monkeypatch.setitem(sys.modules, "funasr.utils.load_utils", fake_load_utils)
    monkeypatch.setitem(sys.modules, "torch", FakeTorchModule)


def test_adjust_segment_timestamps_keeps_metadata_and_adds_offset():
    segments = [
        TranscriptionSegment(
            start_time=1.0,
            end_time=2.5,
            text="hello",
            language="en",
            emotion="neutral",
            events=["[Music]"],
            confidence=0.9,
        )
    ]

    adjusted = adjust_segment_timestamps(segments, time_offset=5.0)

    assert len(adjusted) == 1
    assert adjusted[0].start_time == 6.0
    assert adjusted[0].end_time == 7.5
    assert adjusted[0].text == "hello"
    assert adjusted[0].language == "en"
    assert adjusted[0].emotion == "neutral"
    assert adjusted[0].events == ["[Music]"]
    assert adjusted[0].confidence == 0.9


def test_merge_overlapping_segments_handles_empty_and_single_chunk():
    assert merge_overlapping_segments([]) == []

    single = [
        (
            [TranscriptionSegment(0.0, 1.0, "single chunk")],
            10.0,
            11.0,
        )
    ]

    merged = merge_overlapping_segments(single)
    assert len(merged) == 1
    assert merged[0].text == "single chunk"
    assert merged[0].start_time == 10.0
    assert merged[0].end_time == 11.0


def test_merge_overlapping_segments_deduplicates_boundary_text():
    chunk_1 = [
        TranscriptionSegment(0.0, 2.0, "hello world"),
        TranscriptionSegment(2.0, 4.0, "how are you"),
    ]
    chunk_2 = [
        TranscriptionSegment(0.0, 2.0, "how are you"),
        TranscriptionSegment(2.0, 4.0, "i am fine"),
    ]

    merged = merge_overlapping_segments(
        [
            (chunk_1, 0.0, 4.0),
            (chunk_2, 3.0, 7.0),
        ]
    )

    texts = [seg.text for seg in merged]
    assert texts == ["hello world", "how are you", "i am fine"]

    # The non-duplicate segment from chunk 2 should be shifted by chunk start.
    assert merged[-1].start_time == 5.0
    assert merged[-1].end_time == 7.0


def test_is_duplicate_text_detection_cases():
    assert _is_duplicate_text("hello world and more", "world") is True
    assert _is_duplicate_text("", "world") is False
    assert _is_duplicate_text("one two three", "unrelated text") is False


def test_normalize_audio_converts_stereo_and_resamples():
    import numpy as np

    stereo = np.array([[0.0, 1.0], [1.0, 0.0], [0.0, 1.0]])
    normalized, sr = _normalize_audio(stereo, sr=3, target_sr=6)

    assert sr == 6
    assert normalized.ndim == 1
    assert len(normalized) == 6


def test_cleanup_chunks_removes_files_and_parent_dir(tmp_path):
    chunk_dir = tmp_path / "chunks"
    chunk_dir.mkdir()
    chunk_1 = chunk_dir / "chunk_0001.wav"
    chunk_2 = chunk_dir / "chunk_0002.wav"
    chunk_1.write_bytes(b"a")
    chunk_2.write_bytes(b"b")

    chunks = [(chunk_1, 0.0, 1.0), (chunk_2, 1.0, 2.0)]
    cleanup_chunks(chunks)

    assert not chunk_1.exists()
    assert not chunk_2.exists()
    assert not chunk_dir.exists()


def test_get_audio_duration_fallback_to_file_size(monkeypatch, tmp_path):
    import sys

    class BrokenSoundFile:
        @staticmethod
        def info(_path):
            raise RuntimeError("soundfile unavailable")

    class BrokenTorchaudio:
        @staticmethod
        def info(_path):
            raise RuntimeError("torchaudio unavailable")

    monkeypatch.setitem(sys.modules, "soundfile", BrokenSoundFile)
    monkeypatch.setitem(sys.modules, "torchaudio", BrokenTorchaudio)

    audio_file = tmp_path / "audio.bin"
    audio_file.write_bytes(b"x" * 16384)

    # file_size / (128 * 1024 / 8) => 1.0 second for 16384 bytes
    assert get_audio_duration(audio_file) == 1.0


def test_get_audio_duration_prefers_soundfile(monkeypatch, tmp_path):
    import sys

    class FakeInfo:
        duration = 12.3

    class FakeSoundFile:
        @staticmethod
        def info(_path):
            return FakeInfo()

    monkeypatch.setitem(sys.modules, "soundfile", FakeSoundFile)

    audio_file = tmp_path / "audio.wav"
    audio_file.write_bytes(b"wav")

    assert get_audio_duration(audio_file) == 12.3


def test_get_audio_duration_falls_back_to_torchaudio(monkeypatch, tmp_path):
    import sys

    class BrokenSoundFile:
        @staticmethod
        def info(_path):
            raise RuntimeError("soundfile unavailable")

    class FakeInfo:
        num_frames = 32000
        sample_rate = 16000

    class FakeTorchaudio:
        @staticmethod
        def info(_path):
            return FakeInfo()

    monkeypatch.setitem(sys.modules, "soundfile", BrokenSoundFile)
    monkeypatch.setitem(sys.modules, "torchaudio", FakeTorchaudio)

    audio_file = tmp_path / "audio.wav"
    audio_file.write_bytes(b"wav")

    assert get_audio_duration(audio_file) == 2.0


def test_load_audio_flexible_uses_soundfile_for_native_format(monkeypatch, tmp_path):
    import sys
    import numpy as np

    class FakeSoundFile:
        @staticmethod
        def read(_path):
            # stereo shape, then normalize to mono + target sample rate
            return np.array([[0.0, 1.0], [1.0, 0.0]]), 8000

    monkeypatch.setitem(sys.modules, "soundfile", FakeSoundFile)

    audio_file = tmp_path / "audio.wav"
    audio_file.write_bytes(b"wav")

    y, sr = _load_audio_flexible(audio_file, target_sr=16000)
    assert sr == 16000
    assert y.ndim == 1


def test_load_audio_flexible_falls_back_to_torchaudio(monkeypatch, tmp_path):
    import sys
    import numpy as np

    class BrokenSoundFile:
        @staticmethod
        def read(_path):
            raise RuntimeError("soundfile failed")

    class FakeWaveform:
        def mean(self, dim=0):
            assert dim == 0
            return self

        def numpy(self):
            return np.array([0.1, 0.2, 0.3])

    class FakeTorchaudio:
        @staticmethod
        def load(_path):
            return FakeWaveform(), 16000

    monkeypatch.setitem(sys.modules, "soundfile", BrokenSoundFile)
    monkeypatch.setitem(sys.modules, "torchaudio", FakeTorchaudio)

    audio_file = tmp_path / "audio.wav"
    audio_file.write_bytes(b"wav")

    y, sr = _load_audio_flexible(audio_file)
    assert sr == 16000
    assert len(y) == 3


def test_load_audio_flexible_falls_back_to_funasr_loader(monkeypatch, tmp_path):
    import sys
    import types
    import numpy as np

    class BrokenTorchaudio:
        @staticmethod
        def load(_path):
            raise RuntimeError("torchaudio failed")

    def fake_loader(_path, fs=16000):
        assert fs == 16000
        return [0.1, 0.2]

    fake_load_utils = types.SimpleNamespace(load_audio_text_image_video=fake_loader)
    fake_funasr_utils = types.SimpleNamespace(load_utils=fake_load_utils)
    fake_funasr = types.SimpleNamespace(utils=fake_funasr_utils)

    class FakeTorchModule:
        class Tensor:  # pragma: no cover - type check target only
            pass

    monkeypatch.setitem(sys.modules, "torchaudio", BrokenTorchaudio)
    monkeypatch.setitem(sys.modules, "funasr", fake_funasr)
    monkeypatch.setitem(sys.modules, "funasr.utils", fake_funasr_utils)
    monkeypatch.setitem(sys.modules, "funasr.utils.load_utils", fake_load_utils)
    monkeypatch.setitem(sys.modules, "torch", FakeTorchModule)

    audio_file = tmp_path / "audio.mp3"
    audio_file.write_bytes(b"mp3")

    y, sr = _load_audio_flexible(audio_file, target_sr=16000)
    assert sr == 16000
    assert np.allclose(y, np.array([0.1, 0.2]))


def test_load_audio_flexible_raises_helpful_error_for_ffmpeg_formats(
    monkeypatch, tmp_path
):
    _install_failing_audio_backends(monkeypatch)

    audio_file = tmp_path / "audio.m4a"
    audio_file.write_bytes(b"m4a")

    with pytest.raises(RuntimeError, match="requires ffmpeg"):
        _load_audio_flexible(audio_file)


def test_load_audio_flexible_raises_unsupported_for_unknown_extension(
    monkeypatch, tmp_path
):
    _install_failing_audio_backends(monkeypatch)

    audio_file = tmp_path / "audio.unknown"
    audio_file.write_bytes(b"raw")

    with pytest.raises(RuntimeError, match="Unsupported format"):
        _load_audio_flexible(audio_file)


def test_chunk_audio_splits_with_overlap(monkeypatch, tmp_path):
    import numpy as np
    from app.services.transcription import utils as utils_module

    def fake_load(_path):
        # 12 samples @ 2Hz => 6 seconds total
        return np.arange(12, dtype=float), 2

    writes = []

    class FakeSoundFile:
        @staticmethod
        def write(path, data, sr):
            writes.append((Path(path), len(data), sr))
            Path(path).write_bytes(b"wav")

    monkeypatch.setattr(utils_module, "_load_audio_flexible", fake_load)
    monkeypatch.setitem(__import__("sys").modules, "soundfile", FakeSoundFile)

    audio_file = tmp_path / "source.wav"
    audio_file.write_bytes(b"wav")
    out_dir = tmp_path / "out"
    out_dir.mkdir()

    chunks = chunk_audio(
        audio_file,
        chunk_duration=3.0,
        overlap_duration=1.0,
        output_dir=out_dir,
    )

    assert len(chunks) == 3
    assert chunks[0][1:] == (0.0, 3.0)
    assert chunks[1][1:] == (2.0, 5.0)
    assert chunks[2][1:] == (4.0, 6.0)
    assert [w[1] for w in writes] == [6, 6, 4]


def test_chunk_audio_creates_temp_output_dir_when_not_provided(monkeypatch, tmp_path):
    import numpy as np
    import tempfile
    from app.services.transcription import utils as utils_module

    def fake_load(_path):
        # 4 samples @ 2Hz => 2 seconds total
        return np.arange(4, dtype=float), 2

    temp_out = tmp_path / "temp_chunks"

    def fake_mkdtemp(prefix):
        assert prefix == "transcription_chunks_"
        temp_out.mkdir()
        return str(temp_out)

    class FakeSoundFile:
        @staticmethod
        def write(path, data, sr):
            Path(path).write_bytes(b"wav")

    monkeypatch.setattr(utils_module, "_load_audio_flexible", fake_load)
    monkeypatch.setattr(tempfile, "mkdtemp", fake_mkdtemp)
    monkeypatch.setitem(__import__("sys").modules, "soundfile", FakeSoundFile)

    audio_file = tmp_path / "source.wav"
    audio_file.write_bytes(b"wav")

    chunks = chunk_audio(audio_file, chunk_duration=2.0, overlap_duration=0.5)
    assert len(chunks) == 1
    assert chunks[0][0].parent == temp_out


def test_load_audio_flexible_funasr_tensor_branch(monkeypatch, tmp_path):
    import sys
    import types
    import numpy as np

    class BrokenTorchaudio:
        @staticmethod
        def load(_path):
            raise RuntimeError("torchaudio failed")

    class FakeTensor:
        def numpy(self):
            return np.array([0.2, 0.4])

    class FakeTorchModule:
        Tensor = FakeTensor

    def fake_loader(_path, fs=16000):
        assert fs == 16000
        return FakeTensor()

    fake_load_utils = types.SimpleNamespace(load_audio_text_image_video=fake_loader)
    fake_funasr_utils = types.SimpleNamespace(load_utils=fake_load_utils)
    fake_funasr = types.SimpleNamespace(utils=fake_funasr_utils)

    monkeypatch.setitem(sys.modules, "torchaudio", BrokenTorchaudio)
    monkeypatch.setitem(sys.modules, "funasr", fake_funasr)
    monkeypatch.setitem(sys.modules, "funasr.utils", fake_funasr_utils)
    monkeypatch.setitem(sys.modules, "funasr.utils.load_utils", fake_load_utils)
    monkeypatch.setitem(sys.modules, "torch", FakeTorchModule)

    audio_file = tmp_path / "audio.mp3"
    audio_file.write_bytes(b"mp3")

    y, sr = _load_audio_flexible(audio_file, target_sr=16000)
    assert sr == 16000
    assert np.allclose(y, np.array([0.2, 0.4]))


def test_merge_overlapping_segments_skips_blank_segments():
    chunk_1 = [TranscriptionSegment(0.0, 1.0, "hello")]
    chunk_2 = [
        TranscriptionSegment(0.0, 1.0, "   "),
        TranscriptionSegment(1.0, 2.0, "world"),
    ]

    merged = merge_overlapping_segments([(chunk_1, 0.0, 1.0), (chunk_2, 1.0, 3.0)])
    assert [s.text for s in merged] == ["hello", "world"]


def test_is_duplicate_text_additional_branch_coverage():
    # Empty split words branch
    assert _is_duplicate_text("   ", "hello") is False

    # SequenceMatcher similarity branch (line with similarity threshold)
    assert _is_duplicate_text("cat sat mat", "cat sat hat", threshold=0.5) is True

    # Prefix/suffix branch independent of similarity threshold
    assert _is_duplicate_text("jumping fox", "fox run", threshold=1.1) is True


def test_cleanup_chunks_handles_unlink_and_rmdir_errors(tmp_path):
    chunk_dir = tmp_path / "chunks"
    chunk_dir.mkdir()
    chunk_path = chunk_dir / "chunk_0001.wav"
    chunk_path.write_bytes(b"x")

    # Keep an extra file so parent rmdir raises OSError after cleanup attempt.
    extra_file = chunk_dir / "keep.txt"
    extra_file.write_text("keep")

    # Use a directory path as chunk target; unlink() on directory raises OSError.
    bad_chunk_path = chunk_dir / "subdir"
    bad_chunk_path.mkdir()

    cleanup_chunks([(bad_chunk_path, 0.0, 1.0), (chunk_path, 1.0, 2.0)])
    assert extra_file.exists()
