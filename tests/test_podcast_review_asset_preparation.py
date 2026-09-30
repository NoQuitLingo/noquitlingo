from dataclasses import FrozenInstanceError
import hashlib
from io import BytesIO
import json
from pathlib import Path
import pickle
import subprocess

import pytest

from app.services.core.managed_storage import FileIdentity
from app.services.learning import podcast_review_asset_preparation as preparation

_CANONICAL_BYTES = b"\x00\x00\x00\x18ftypM4A " + b"synthetic-owned-audio"
_NATIVE_ERROR = "native failure at /private/provider/secret-input.audio"


def _assert_safe_error(error: preparation.ClipPreparationError, code: str) -> None:
    assert error.code == code
    assert str(error) == code
    assert error.args == (code,)
    assert error.__cause__ is None
    serialized = pickle.dumps(error)
    assert _NATIVE_ERROR.encode() not in serialized
    assert len(serialized) < 512
    assert pickle.loads(serialized).code == code


class _ChunkedSource(BytesIO):
    def __init__(self, data: bytes):
        super().__init__(data)
        self.read_sizes: list[int] = []

    def read(self, size: int = -1) -> bytes:
        assert 0 < size <= 64 * 1024
        self.read_sizes.append(size)
        # Exercise short reads as well as the upper bound requested by staging.
        return super().read(min(size, 10_007))


def test_staging_rewinds_hashes_exact_bytes_and_uses_bounded_chunks(tmp_path: Path):
    data = bytes(range(256)) * 700
    source = _ChunkedSource(data)
    source.seek(17)
    destination = tmp_path / "upload.audio"

    identity = preparation.stage_clip(source, destination)

    assert identity == FileIdentity(len(data), hashlib.sha256(data).hexdigest())
    assert destination.read_bytes() == data
    assert len(source.read_sizes) > 1
    assert max(source.read_sizes) == 64 * 1024
    assert not source.closed


@pytest.mark.parametrize("size", [0, 16 * 1024 * 1024, 16 * 1024 * 1024 + 1])
def test_staging_size_boundaries(tmp_path: Path, size: int):
    source = _ChunkedSource(b"x" * size)
    destination = tmp_path / "upload.audio"
    if size == preparation.MAX_UPLOADED_CLIP_BYTES:
        identity = preparation.stage_clip(source, destination)
        assert identity == FileIdentity(size, hashlib.sha256(b"x" * size).hexdigest())
    else:
        with pytest.raises(preparation.ClipPreparationError) as raised:
            preparation.stage_clip(source, destination)
        _assert_safe_error(raised.value, "upload_size_invalid")
    assert source.tell() <= preparation.MAX_UPLOADED_CLIP_BYTES + 1
    assert destination.stat().st_size <= preparation.MAX_UPLOADED_CLIP_BYTES


@pytest.mark.parametrize("directory", [False, True])
def test_staging_never_overwrites_existing_destinations(
    tmp_path: Path, directory: bool
):
    destination = tmp_path / "existing"
    if directory:
        destination.mkdir()
    else:
        destination.write_bytes(b"retained")
    with pytest.raises(preparation.ClipPreparationError) as raised:
        preparation.stage_clip(BytesIO(b"replacement"), destination)
    _assert_safe_error(raised.value, "destination_exists")
    if directory:
        assert destination.is_dir()
    else:
        assert destination.read_bytes() == b"retained"


@pytest.mark.parametrize("operation", ["seek", "read"])
def test_staging_io_errors_only_carry_finite_codes(tmp_path: Path, operation: str):
    class BrokenSource(BytesIO):
        def seek(self, *args):
            if operation == "seek":
                raise OSError(_NATIVE_ERROR)
            return super().seek(*args)

        def read(self, size=-1):
            raise OSError(_NATIVE_ERROR)

    with pytest.raises(preparation.ClipPreparationError) as raised:
        preparation.stage_clip(BrokenSource(b"audio"), tmp_path / "upload.audio")
    _assert_safe_error(raised.value, "clip_io_failed")


def test_preparation_has_no_episode_download_or_server_cut_entrypoint():
    assert not hasattr(preparation, "_download_source_audio")
    assert not hasattr(preparation, "prepare_clip_assets")
    assert not hasattr(preparation, "_extract_wav")


def test_error_constructor_rejects_arbitrary_native_messages():
    with pytest.raises(ValueError) as raised:
        preparation.ClipPreparationError(_NATIVE_ERROR)
    assert _NATIVE_ERROR not in str(raised.value)


def _probe_payload(duration: object = "2.0") -> dict:
    return {
        "format": {"format_name": "mov,mp4,m4a,3gp,3g2,mj2", "duration": duration},
        "streams": [
            {
                "codec_type": "audio",
                "codec_name": "aac",
                "profile": "LC",
                "sample_rate": "32000",
                "channels": 1,
                "bit_rate": "64000",
                "duration": "2.0",
            }
        ],
    }


class _FakeMedia:
    """Only the native tool boundary is controlled; file work stays real."""

    def __init__(self, root: Path):
        self.source = root / "source.audio"
        self.destination = root / "canonical.m4a"
        self.source.write_bytes(_CANONICAL_BYTES)
        self.source_payload = _probe_payload()
        self.output_payload = _probe_payload()
        self.probe_stdout: str | None = None
        self.failed_phase: str | None = None
        self.exception: Exception | None = None
        self.output_size: int | None = len(_CANONICAL_BYTES)
        self.race_destination = False
        self.calls: list[list[str]] = []

    def run(self, command: list[str], **kwargs):
        self.calls.append(command)
        assert kwargs["check"] is False
        assert kwargs["capture_output"] is True
        assert command[command.index("-protocol_whitelist") + 1] == "file,pipe"
        assert (
            command[command.index("-format_whitelist") + 1]
            == preparation._INPUT_FORMATS
        )
        assert not {"hls", "dash", "concat"}.intersection(
            preparation._INPUT_FORMATS.split(",")
        )
        assert not {"-ss", "-sseof", "-t", "-to", "-y"}.intersection(command)
        phase = (
            "probe"
            if command[0] == "ffprobe"
            else "decode"
            if "-xerror" in command
            else "normalize"
        )
        assert kwargs["timeout"] == (30 if phase == "probe" else 60)
        if phase == self.failed_phase:
            if self.exception is not None:
                raise self.exception
            return subprocess.CompletedProcess(
                command, 1, stdout="", stderr=_NATIVE_ERROR
            )
        if phase == "probe":
            payload = (
                self.source_payload
                if Path(command[-1]) == self.source
                else self.output_payload
            )
            stdout = (
                self.probe_stdout
                if self.probe_stdout is not None
                else json.dumps(payload)
            )
            return subprocess.CompletedProcess(command, 0, stdout=stdout)
        assert "-nostdin" in command
        if phase == "normalize":
            assert "-n" in command
            output = Path(command[-1])
            assert output != self.destination
            if self.output_size is not None:
                with output.open("xb") as target:
                    target.write(_CANONICAL_BYTES)
                    target.truncate(self.output_size)
            if self.race_destination:
                self.destination.write_bytes(b"concurrent-owner")
        else:
            assert command[-3:] == ["-f", "null", "-"]
        return subprocess.CompletedProcess(command, 0, stdout=b"")

    def prepare(self, *, expected_duration: float = 2.0):
        return preparation.prepare_clip(
            self.source, self.destination, expected_duration=expected_duration
        )

    def require_normalization(self):
        self.source_payload["streams"][0]["sample_rate"] = "44100"


@pytest.fixture
def media(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    native = _FakeMedia(tmp_path)
    monkeypatch.setattr(
        preparation, "_resolve_media_tools", lambda: ("ffmpeg", "ffprobe")
    )
    monkeypatch.setattr(preparation.subprocess, "run", native.run)
    return native


def test_direct_result_is_small_frozen_and_preserves_exact_source(media: _FakeMedia):
    prepared = media.prepare()
    assert prepared == preparation.PreparedClipAudio(
        media.source,
        FileIdentity(
            len(_CANONICAL_BYTES), hashlib.sha256(_CANONICAL_BYTES).hexdigest()
        ),
        2.0,
        True,
    )
    assert media.source.read_bytes() == _CANONICAL_BYTES
    assert not media.destination.exists()
    assert len(media.calls) == 2
    assert "-xerror" in media.calls[-1]
    assert pickle.loads(pickle.dumps(prepared)) == prepared
    assert len(pickle.dumps(prepared)) < 1024
    with pytest.raises(FrozenInstanceError):
        prepared.canonical_direct = False


@pytest.mark.parametrize("bit_rate", ["12000", "64000", None])
def test_retained_validation_preserves_bytes_without_bitrate_reclassification(
    media: _FakeMedia, bit_rate: str | None
):
    media.source_payload["streams"][0]["bit_rate"] = bit_rate
    identity = preparation.validate_retained_clip(media.source, expected_duration=2.0)
    assert identity == FileIdentity(
        len(_CANONICAL_BYTES), hashlib.sha256(_CANONICAL_BYTES).hexdigest()
    )
    assert media.source.read_bytes() == _CANONICAL_BYTES
    assert not media.destination.exists()
    assert len(media.calls) == 2
    assert "-xerror" in media.calls[-1]


@pytest.mark.parametrize(
    ("case", "code"),
    [
        ("empty", "upload_size_invalid"),
        ("shape", "upload_decode_unsupported"),
        ("header", "upload_decode_unsupported"),
        ("probe", "upload_decode_unsupported"),
        ("decode", "upload_decode_unsupported"),
        ("duration", "upload_duration_mismatch"),
        ("missing", "clip_io_failed"),
    ],
)
def test_retained_validation_rejects_invalid_audio_without_normalizing(
    media: _FakeMedia, case: str, code: str
):
    if case == "empty":
        media.source.write_bytes(b"")
    elif case == "shape":
        media.require_normalization()
    elif case == "header":
        media.source.write_bytes(b"not-m4a")
    elif case in {"probe", "decode"}:
        media.failed_phase = case
    elif case == "duration":
        media.source_payload["format"]["duration"] = "7.0"
    else:
        media.source.unlink()
    original = media.source.read_bytes() if media.source.exists() else None
    with pytest.raises(preparation.ClipPreparationError) as raised:
        preparation.validate_retained_clip(media.source, expected_duration=2.0)
    _assert_safe_error(raised.value, code)
    assert not media.destination.exists()
    assert all("-n" not in call for call in media.calls)
    if original is not None:
        assert media.source.read_bytes() == original


@pytest.mark.parametrize("duration", [float("nan"), 0, True, 30.501])
def test_retained_validation_rejects_invalid_recorded_duration_before_native_work(
    media: _FakeMedia, duration: float
):
    with pytest.raises(preparation.ClipPreparationError) as raised:
        preparation.validate_retained_clip(media.source, expected_duration=duration)
    _assert_safe_error(raised.value, "upload_duration_invalid")
    assert media.calls == []


@pytest.mark.parametrize("duration", [float("nan"), float("inf"), -float("inf"), 0, -1])
def test_expected_duration_must_be_positive_and_finite(
    media: _FakeMedia, duration: float
):
    with pytest.raises(preparation.ClipPreparationError) as raised:
        media.prepare(expected_duration=duration)
    _assert_safe_error(raised.value, "upload_duration_invalid")
    assert media.calls == []
    assert not media.destination.exists()


@pytest.mark.parametrize("location", ["format", "audio-fallback"])
@pytest.mark.parametrize(
    "duration",
    ["NaN", "inf", "-inf", float("nan"), float("inf"), "0", 0, -1, None, True, "N/A"],
)
def test_probe_duration_must_be_positive_and_finite(
    media: _FakeMedia, duration: object, location: str
):
    if location == "format":
        media.source_payload["format"]["duration"] = duration
        # Missing metadata must not have a valid fallback in this rejection test.
        media.source_payload["streams"][0]["duration"] = duration
    else:
        del media.source_payload["format"]["duration"]
        media.source_payload["streams"][0]["duration"] = duration
    with pytest.raises(preparation.ClipPreparationError) as raised:
        media.prepare()
    _assert_safe_error(raised.value, "upload_decode_unsupported")
    assert len(media.calls) == 1


@pytest.mark.parametrize("duration", [0, "0", "NaN", "inf", -1])
def test_invalid_format_duration_cannot_fall_back_to_valid_audio(
    media: _FakeMedia, duration: object
):
    media.source_payload["format"]["duration"] = duration
    with pytest.raises(preparation.ClipPreparationError) as raised:
        media.prepare()
    _assert_safe_error(raised.value, "upload_decode_unsupported")


def test_missing_format_duration_uses_valid_audio_duration(media: _FakeMedia):
    del media.source_payload["format"]["duration"]
    assert media.prepare().duration_seconds == 2.0


@pytest.mark.parametrize(
    "payload",
    [
        None,
        [],
        "unexpected",
        {},
        {"streams": [], "format": {}},
        {"streams": [None], "format": {}},
    ],
)
def test_malformed_probe_payloads_are_finite_errors(media: _FakeMedia, payload: object):
    media.source_payload = payload
    with pytest.raises(preparation.ClipPreparationError) as raised:
        media.prepare()
    _assert_safe_error(raised.value, "upload_decode_unsupported")


@pytest.mark.parametrize("stdout", ["", "not json", '{"streams":'])
def test_invalid_probe_json_is_a_finite_error(media: _FakeMedia, stdout: str):
    media.probe_stdout = stdout
    with pytest.raises(preparation.ClipPreparationError) as raised:
        media.prepare()
    _assert_safe_error(raised.value, "upload_decode_unsupported")


@pytest.mark.parametrize("invalid_part", ["no-audio", "format-type", "empty-format"])
def test_invalid_probe_format_or_streams_are_rejected(
    media: _FakeMedia, invalid_part: str
):
    if invalid_part == "no-audio":
        media.source_payload["streams"][0]["codec_type"] = "video"
    elif invalid_part == "format-type":
        media.source_payload["format"] = []
    else:
        media.source_payload["format"]["format_name"] = " , "
    with pytest.raises(preparation.ClipPreparationError) as raised:
        media.prepare()
    _assert_safe_error(raised.value, "upload_decode_unsupported")


@pytest.mark.parametrize(
    ("actual", "expected", "code"),
    [
        (30.5, 30.0, None),
        (30.501, 30.0, "upload_duration_invalid"),
        (3.25, 2.0, None),
        (3.251, 2.0, "upload_duration_mismatch"),
        (22.0, 20.0, None),
        (22.001, 20.0, "upload_duration_mismatch"),
        (18.0, 20.0, None),
        (17.999, 20.0, "upload_duration_mismatch"),
    ],
)
def test_existing_duration_limit_and_mismatch_tolerances(
    media: _FakeMedia, actual: float, expected: float, code: str | None
):
    media.source_payload["format"]["duration"] = str(actual)
    if code is None:
        assert media.prepare(expected_duration=expected).duration_seconds == actual
    else:
        with pytest.raises(preparation.ClipPreparationError) as raised:
            media.prepare(expected_duration=expected)
        _assert_safe_error(raised.value, code)
        assert len(media.calls) == 1


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("codec_name", "mp3"),
        ("profile", "HE-AAC"),
        ("sample_rate", "44100"),
        ("channels", 2),
        ("bit_rate", "39999"),
        ("bit_rate", "96001"),
        ("bit_rate", None),
        ("bit_rate", float("inf")),
        ("sample_rate", float("inf")),
    ],
)
def test_noncanonical_uploads_use_normalization(
    media: _FakeMedia, field: str, value: object
):
    media.source_payload["streams"][0][field] = value
    prepared = media.prepare()
    assert prepared.canonical_direct is False
    assert prepared.path == media.destination
    assert prepared.identity == FileIdentity(
        len(_CANONICAL_BYTES),
        hashlib.sha256(media.destination.read_bytes()).hexdigest(),
    )
    assert media.source.read_bytes() == _CANONICAL_BYTES
    assert len(media.calls) == 3


@pytest.mark.parametrize("bit_rate", ["40000", "96000"])
def test_direct_bitrate_range_is_inclusive(media: _FakeMedia, bit_rate: str):
    media.source_payload["streams"][0]["bit_rate"] = bit_rate
    assert media.prepare().canonical_direct is True


def test_format_bitrate_is_the_existing_fallback(media: _FakeMedia):
    del media.source_payload["streams"][0]["bit_rate"]
    media.source_payload["format"]["bit_rate"] = "64000"
    assert media.prepare().canonical_direct is True


@pytest.mark.parametrize("extra_stream", ["audio", "video", "data"])
def test_extra_streams_force_normalization(media: _FakeMedia, extra_stream: str):
    media.source_payload["streams"].append({"codec_type": extra_stream})
    assert media.prepare().canonical_direct is False


@pytest.mark.parametrize("part", ["brand", "header", "container"])
def test_direct_reuse_requires_real_m4a_header_and_format(media: _FakeMedia, part: str):
    if part == "brand":
        media.source.write_bytes(b"\x00\x00\x00\x18ftypqt  " + b"audio")
    elif part == "header":
        media.source.write_bytes(b"not-m4a")
    else:
        media.source_payload["format"]["format_name"] = "matroska,webm"
    assert media.prepare().canonical_direct is False


@pytest.mark.parametrize("phase", ["probe", "decode", "normalize"])
@pytest.mark.parametrize("failure", ["returncode", "oserror", "timeout"])
def test_native_failures_never_expose_paths(
    media: _FakeMedia, phase: str, failure: str
):
    if phase == "normalize":
        media.require_normalization()
    media.failed_phase = phase
    if failure == "oserror":
        media.exception = OSError(_NATIVE_ERROR)
    elif failure == "timeout":
        media.exception = subprocess.TimeoutExpired(
            [_NATIVE_ERROR], 60, stderr=_NATIVE_ERROR
        )
    with pytest.raises(preparation.ClipPreparationError) as raised:
        media.prepare()
    expected_code = (
        "normalize_failed"
        if phase == "normalize" and failure != "returncode"
        else "upload_decode_unsupported"
    )
    _assert_safe_error(raised.value, expected_code)
    assert not media.destination.exists()


@pytest.mark.parametrize("size", [0, 16 * 1024 * 1024 + 1])
def test_source_size_is_checked_before_native_tools(media: _FakeMedia, size: int):
    with media.source.open("wb") as source:
        source.truncate(size)
    with pytest.raises(preparation.ClipPreparationError) as raised:
        media.prepare()
    _assert_safe_error(raised.value, "upload_size_invalid")
    assert media.calls == []


@pytest.mark.parametrize("directory", [False, True])
def test_prepare_never_overwrites_existing_destination(
    media: _FakeMedia, directory: bool
):
    if directory:
        media.destination.mkdir()
    else:
        media.destination.write_bytes(b"retained")
    with pytest.raises(preparation.ClipPreparationError) as raised:
        media.prepare()
    _assert_safe_error(raised.value, "destination_exists")
    assert media.calls == []
    if not directory:
        assert media.destination.read_bytes() == b"retained"


def test_prepare_never_overwrites_its_source(media: _FakeMedia):
    media.destination = media.source
    with pytest.raises(preparation.ClipPreparationError) as raised:
        media.prepare()
    _assert_safe_error(raised.value, "destination_exists")
    assert media.source.read_bytes() == _CANONICAL_BYTES


def test_normalization_install_is_exclusive_even_after_native_work(media: _FakeMedia):
    media.require_normalization()
    media.race_destination = True
    with pytest.raises(preparation.ClipPreparationError) as raised:
        media.prepare()
    _assert_safe_error(raised.value, "destination_exists")
    assert media.destination.read_bytes() == b"concurrent-owner"
    assert media.source.read_bytes() == _CANONICAL_BYTES


@pytest.mark.parametrize(
    ("size", "code"),
    [
        (None, "upload_decode_unsupported"),
        (0, "upload_size_invalid"),
        (16 * 1024 * 1024 + 1, "upload_size_invalid"),
    ],
)
def test_normalized_output_must_exist_and_be_bounded(
    media: _FakeMedia, size: int | None, code: str
):
    media.require_normalization()
    media.output_size = size
    with pytest.raises(preparation.ClipPreparationError) as raised:
        media.prepare()
    _assert_safe_error(raised.value, code)
    assert not media.destination.exists()


@pytest.mark.parametrize(
    ("duration", "code"),
    [
        ("NaN", "upload_decode_unsupported"),
        ("inf", "upload_decode_unsupported"),
        (0, "upload_decode_unsupported"),
        (31, "upload_duration_invalid"),
        (4, "upload_duration_mismatch"),
    ],
)
def test_normalized_output_duration_is_revalidated(
    media: _FakeMedia, duration: object, code: str
):
    media.require_normalization()
    media.output_payload["format"]["duration"] = duration
    with pytest.raises(preparation.ClipPreparationError) as raised:
        media.prepare()
    _assert_safe_error(raised.value, code)
    assert not media.destination.exists()


def test_normalized_output_shape_is_revalidated(media: _FakeMedia):
    media.require_normalization()
    media.output_payload["streams"][0]["codec_name"] = "mp3"
    with pytest.raises(preparation.ClipPreparationError) as raised:
        media.prepare()
    _assert_safe_error(raised.value, "normalize_failed")
    assert not media.destination.exists()


def test_normalized_quiet_audio_can_undershoot_the_encoder_target(media: _FakeMedia):
    media.require_normalization()
    media.output_payload["streams"][0]["bit_rate"] = "12000"
    assert media.prepare().canonical_direct is False


def test_file_io_failure_is_sanitized(media: _FakeMedia):
    media.source.unlink()
    with pytest.raises(preparation.ClipPreparationError) as raised:
        media.prepare()
    _assert_safe_error(raised.value, "clip_io_failed")
    assert media.calls == []


@pytest.mark.parametrize("missing", ["ffmpeg", "ffprobe"])
def test_missing_media_tools_have_finite_codes(
    monkeypatch: pytest.MonkeyPatch, missing: str
):
    monkeypatch.setattr(
        preparation,
        "_resolve_ffmpeg_executable",
        lambda: None if missing == "ffmpeg" else "ffmpeg",
    )
    monkeypatch.setattr(
        preparation, "_resolve_ffprobe_executable", lambda _ffmpeg: None
    )
    with pytest.raises(preparation.ClipPreparationError) as raised:
        preparation._resolve_media_tools()
    _assert_safe_error(raised.value, f"{missing}_unavailable")


def test_configured_tools_and_sibling_probe_take_precedence(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    from app.config import settings

    ffmpeg = tmp_path / "ffmpeg.exe"
    ffprobe = tmp_path / "ffprobe.exe"
    ffmpeg.touch()
    ffprobe.touch()
    monkeypatch.setattr(settings, "TRANSCRIPTION_FFMPEG_PATH", f' "{ffmpeg}" ')
    monkeypatch.setattr(preparation.shutil, "which", lambda tool: f"fallback-{tool}")
    assert preparation._resolve_media_tools() == (str(ffmpeg), str(ffprobe))
    ffprobe.unlink()
    assert preparation._resolve_media_tools() == (str(ffmpeg), "fallback-ffprobe")
    ffmpeg.unlink()
    assert preparation._resolve_ffmpeg_executable() == "fallback-ffmpeg"


@pytest.fixture
def real_media_tools():
    try:
        return preparation._resolve_media_tools()
    except preparation.ClipPreparationError as exc:
        pytest.skip(
            f"Synthetic audio verification requires FFmpeg/FFprobe ({exc.code})"
        )


def _generate_tone(ffmpeg: str, path: Path, *, canonical: bool):
    subprocess.run(
        [
            ffmpeg,
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            f"sine=frequency=440:duration=2:sample_rate={32000 if canonical else 44100}",
            "-ac",
            "1" if canonical else "2",
            *(
                [
                    "-c:a",
                    "aac",
                    "-profile:a",
                    "aac_low",
                    "-b:a",
                    "64k",
                    "-movflags",
                    "+faststart",
                ]
                if canonical
                else ["-c:a", "libopus" if path.suffix == ".webm" else "pcm_s16le"]
            ),
            "-n",
            str(path),
        ],
        check=True,
        capture_output=True,
        timeout=30,
    )


def test_real_canonical_m4a_is_fully_decoded_and_byte_identical(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, real_media_tools: tuple[str, str]
):
    ffmpeg, _ffprobe = real_media_tools
    source = tmp_path / "client-cut.m4a"
    destination = tmp_path / "unused.m4a"
    _generate_tone(ffmpeg, source, canonical=True)
    original = source.read_bytes()
    calls: list[list[str]] = []
    real_run = subprocess.run

    def record_run(command, **kwargs):
        calls.append(command)
        return real_run(command, **kwargs)

    monkeypatch.setattr(preparation.subprocess, "run", record_run)
    prepared = preparation.prepare_clip(source, destination, expected_duration=2.0)

    assert prepared.path == source
    assert prepared.canonical_direct is True
    assert prepared.identity == FileIdentity(
        len(original), hashlib.sha256(original).hexdigest()
    )
    assert prepared.duration_seconds == pytest.approx(2.0, abs=0.08)
    assert source.read_bytes() == original
    assert not destination.exists()
    assert len(calls) == 2
    assert "-xerror" in calls[-1]
    assert calls[-1][-3:] == ["-f", "null", "-"]
    assert not {"-ss", "-sseof", "-t", "-to"}.intersection(calls[-1])


@pytest.mark.parametrize("quiet", [False, True])
def test_real_retained_m4a_is_fully_validated_without_reencoding(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    real_media_tools: tuple[str, str],
    quiet: bool,
):
    ffmpeg, _ = real_media_tools
    source = tmp_path / "retained.m4a"
    if quiet:
        subprocess.run(
            [
                ffmpeg,
                "-nostdin",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "anullsrc=r=32000:cl=mono",
                "-t",
                "2",
                "-c:a",
                "aac",
                "-profile:a",
                "aac_low",
                "-b:a",
                "64k",
                "-movflags",
                "+faststart",
                "-n",
                str(source),
            ],
            check=True,
            capture_output=True,
            timeout=30,
        )
    else:
        _generate_tone(ffmpeg, source, canonical=True)
    original = source.read_bytes()
    before = source.stat()
    calls = []
    native_run = subprocess.run

    def record_run(command, **kwargs):
        calls.append(command)
        return native_run(command, **kwargs)

    monkeypatch.setattr(preparation.subprocess, "run", record_run)
    identity = preparation.validate_retained_clip(source, expected_duration=2.0)
    assert identity == FileIdentity(len(original), hashlib.sha256(original).hexdigest())
    assert source.read_bytes() == original
    assert source.stat().st_mtime_ns == before.st_mtime_ns
    assert list(tmp_path.iterdir()) == [source]
    assert len(calls) == 2 and "-xerror" in calls[-1]
    assert all("-n" not in call for call in calls)


@pytest.mark.parametrize("extension", [".wav", ".webm"])
def test_real_stereo_upload_normalizes_to_expected_shape_and_timing(
    tmp_path: Path, real_media_tools: tuple[str, str], extension: str
):
    ffmpeg, ffprobe = real_media_tools
    source = tmp_path / f"client-cut{extension}"
    destination = tmp_path / "canonical.m4a"
    _generate_tone(ffmpeg, source, canonical=False)
    original = source.read_bytes()

    prepared = preparation.prepare_clip(source, destination, expected_duration=2.0)

    assert prepared.path == destination
    assert prepared.canonical_direct is False
    assert source.read_bytes() == original
    result = destination.read_bytes()
    assert result != original
    assert 0 < len(result) <= preparation.MAX_UPLOADED_CLIP_BYTES
    assert prepared.identity == FileIdentity(
        len(result), hashlib.sha256(result).hexdigest()
    )
    probe = preparation._probe_audio(destination, ffprobe)
    assert probe.codec_name == "aac"
    assert probe.profile == "LC"
    assert probe.sample_rate == 32_000
    assert probe.channels == 1
    assert probe.stream_count == probe.audio_stream_count == 1
    assert probe.video_stream_count == 0
    assert (
        preparation.CANONICAL_MIN_BIT_RATE
        <= probe.bit_rate
        <= preparation.CANONICAL_MAX_BIT_RATE
    )
    assert result[4:8] == b"ftyp"
    assert (
        probe.duration_seconds
        == prepared.duration_seconds
        == pytest.approx(2.0, abs=0.08)
    )
    preparation._decode_canonical_upload(destination, ffmpeg)


@pytest.mark.parametrize("container", ["hls", "concat"])
def test_indirect_media_documents_cannot_open_other_inputs(
    tmp_path: Path, real_media_tools: tuple[str, str], container: str
):
    ffmpeg, ffprobe = real_media_tools
    outside = tmp_path / "outside"
    outside.mkdir()
    referenced = outside / "retained.m4a"
    _generate_tone(ffmpeg, referenced, canonical=True)
    original = referenced.read_bytes()
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    source = workspace / ("upload.m3u8" if container == "hls" else "upload.ffconcat")
    source.write_text(
        "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\n"
        "../outside/retained.m4a\n#EXT-X-ENDLIST\n"
        if container == "hls"
        else "ffconcat version 1.0\nfile '../outside/retained.m4a'\n",
        encoding="utf-8",
    )
    # Even recognizable extensions cannot bypass the pre-open demuxer gate.
    with pytest.raises(preparation.ClipPreparationError) as raised:
        preparation._probe_audio(source, ffprobe)
    _assert_safe_error(raised.value, "upload_decode_unsupported")
    with pytest.raises(preparation.ClipPreparationError) as raised:
        preparation.prepare_clip(
            source, workspace / "canonical.m4a", expected_duration=2.0
        )
    _assert_safe_error(raised.value, "upload_decode_unsupported")
    assert not (workspace / "canonical.m4a").exists()
    assert referenced.read_bytes() == original
