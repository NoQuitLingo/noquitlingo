from __future__ import annotations

import io
import sys
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.services.transcription import aligned_asr_engine as aligned
from app.services.transcription.base import TranscriptionError
from app.services.transcription.schemas import AudioInput


@pytest.fixture(autouse=True)
def low_memory_mode(monkeypatch):
    monkeypatch.setattr(
        aligned.settings, "TRANSCRIPTION_ALIGNED_KEEP_MODELS_LOADED", False
    )


def _install_fake_torch(monkeypatch, *, cuda: bool = True, bf16: bool = True):
    bf16_checks: list[bool] = []

    def is_bf16_supported(*, including_emulation: bool = True):
        bf16_checks.append(including_emulation)
        return bf16

    fake_torch = SimpleNamespace(
        bfloat16=object(),
        float16=object(),
        cuda=SimpleNamespace(
            is_available=lambda: cuda,
            is_bf16_supported=is_bf16_supported,
            empty_cache=lambda: None,
            synchronize=lambda: None,
        ),
        bf16_checks=bf16_checks,
    )
    monkeypatch.setitem(sys.modules, "torch", fake_torch)
    return fake_torch


def test_precision_is_selected_from_cuda_capability(monkeypatch):
    fake_torch = _install_fake_torch(monkeypatch, bf16=True)

    dtype, name = aligned.AlignedAsrEngine._select_dtype()
    assert dtype is fake_torch.bfloat16
    assert name == "bfloat16"
    assert fake_torch.bf16_checks == [False]

    fake_torch.cuda.is_bf16_supported = lambda *, including_emulation: False
    dtype, name = aligned.AlignedAsrEngine._select_dtype()
    assert dtype is fake_torch.float16
    assert name == "float16"

    fake_torch.cuda.is_available = lambda: False
    with pytest.raises(RuntimeError, match="CUDA"):
        aligned.AlignedAsrEngine._select_dtype()


def test_availability_requires_dependencies_cuda_ffmpeg_and_cohere_token(
    monkeypatch,
):
    _install_fake_torch(monkeypatch)
    monkeypatch.setattr(aligned, "_module_exists", lambda _name: True)
    monkeypatch.setattr(aligned, "_resolve_ffmpeg_executable", lambda: "ffmpeg")
    monkeypatch.setattr(aligned.settings, "HF_TOKEN", "")

    assert aligned.AlignedAsrEngine("qwen3_asr").is_available() is True
    assert aligned.AlignedAsrEngine("cohere_transcribe").is_available() is False
    nano = aligned.AlignedAsrEngine("cohere_transcribe_2_nano")
    assert nano.is_available() is True
    monkeypatch.setattr(
        aligned,
        "_module_exists",
        lambda name: name != "transformers.models.cohere_asr_v2",
    )
    assert nano.is_available() is False

    monkeypatch.setattr(
        aligned.settings,
        "HF_TOKEN",
        "configured-but-never-logged",
    )
    assert aligned.AlignedAsrEngine("cohere_transcribe").is_available() is True

    monkeypatch.setattr(aligned, "_resolve_ffmpeg_executable", lambda: None)
    assert aligned.AlignedAsrEngine("qwen3_asr").is_available() is False


@pytest.mark.parametrize("complete_timing", [True, False])
def test_nano_projects_native_words_without_loading_qwen(
    monkeypatch, tmp_path: Path, complete_timing: bool
):
    class Recognizer:
        def transcribe(self, path: Path):
            if path.name == "first.wav":
                return "“Hello!”", [aligned._AlignedWord("Hello", 0.25, 0.75)]
            return "It’s ready?", (
                [
                    aligned._AlignedWord("Its", 0.5, 0.75),
                    aligned._AlignedWord("ready", 0.75, 1.0),
                ]
                if complete_timing
                else []
            )

        def close(self):
            pass

    _install_fake_torch(monkeypatch, bf16=False)
    monkeypatch.setattr(aligned, "_module_exists", lambda _name: True)
    monkeypatch.setattr(aligned, "_resolve_ffmpeg_executable", lambda: "ffmpeg")
    monkeypatch.setattr(
        aligned,
        "_prepare_audio_chunks",
        lambda _path, directory, _ffmpeg: [
            aligned._PreparedChunk(directory / "first.wav", 0.0, 240.0),
            aligned._PreparedChunk(directory / "tail.wav", 240.0, 2.0),
        ],
    )
    monkeypatch.setattr(
        aligned, "_create_recognizer", lambda _spec, _dtype: Recognizer()
    )
    monkeypatch.setattr(
        aligned,
        "_create_aligner",
        lambda _dtype: pytest.fail("Nano must not load Qwen"),
    )
    source = tmp_path / "episode.wav"
    source.touch()
    engine = aligned.AlignedAsrEngine("cohere_transcribe_2_nano")
    audio = AudioInput.from_file(source)
    if not complete_timing:
        with pytest.raises(TranscriptionError) as error:
            engine.transcribe(audio)
        assert error.value.code == "transcription_failed"
        return

    result = engine.transcribe(audio)
    assert result.full_text == "“Hello!” It’s ready?"
    assert result.duration == 242.0
    assert [(s.text, s.start_time, s.end_time) for s in result.segments] == [
        ("“Hello!”", 0.25, 0.75),
        ("It’s ready?", 240.5, 241.0),
    ]


def test_pcm_stream_is_split_into_exact_non_overlapping_chunks(tmp_path: Path):
    one_second = aligned._SAMPLE_RATE * aligned._SAMPLE_WIDTH_BYTES
    pcm = b"\0" * (aligned._CHUNK_BYTES + one_second)

    chunks = aligned._write_pcm_chunks(io.BytesIO(pcm), tmp_path)

    assert len(chunks) == 2
    assert chunks[0].start_time == 0.0
    assert chunks[0].duration == aligned._CHUNK_SECONDS
    assert chunks[1].start_time == aligned._CHUNK_SECONDS
    assert chunks[1].duration == 1.0
    assert all(chunk.duration <= aligned._CHUNK_SECONDS for chunk in chunks)
    assert all(chunk.path.is_file() for chunk in chunks)


def test_transcribe_unloads_recognizer_before_loading_aligner_and_offsets_chunks(
    monkeypatch,
    tmp_path: Path,
):
    events: list[str] = []
    prepared_paths: list[Path] = []

    def prepare(_audio_path: Path, output_dir: Path, _ffmpeg: str):
        chunks = []
        for index, (start, duration) in enumerate(((0.0, 10.0), (10.0, 5.0))):
            path = output_dir / f"chunk-{index}.wav"
            path.write_bytes(b"audio")
            prepared_paths.append(path)
            chunks.append(aligned._PreparedChunk(path, start, duration))
        return chunks

    transcripts = {
        "chunk-0.wav": "Hello world.",
        "chunk-1.wav": "Next sentence!",
    }

    class Recognizer:
        def transcribe(self, path: Path):
            events.append(f"recognize:{path.name}")
            return transcripts[path.name]

        def close(self):
            events.append("recognizer:close")

    class Aligner:
        def align(self, path: Path, _transcript: str):
            events.append(f"align:{path.name}")
            if path.name == "chunk-0.wav":
                return [
                    aligned._AlignedWord("Hello", 0.5, 1.0),
                    aligned._AlignedWord("world", 1.0, 1.5),
                ]
            return [
                aligned._AlignedWord("Next", 0.25, 0.75),
                aligned._AlignedWord("sentence", 0.75, 1.25),
            ]

        def close(self):
            events.append("aligner:close")

    def create_aligner(_dtype):
        events.append("aligner:create")
        assert "recognizer:close" in events
        return Aligner()

    source = tmp_path / "episode.mp3"
    source.write_bytes(b"source")
    engine = aligned.AlignedAsrEngine("qwen3_asr")
    monkeypatch.setattr(engine, "is_available", lambda: True)
    monkeypatch.setattr(engine, "_select_dtype", lambda: (object(), "float16"))
    monkeypatch.setattr(aligned, "_resolve_ffmpeg_executable", lambda: "ffmpeg")
    monkeypatch.setattr(aligned, "_prepare_audio_chunks", prepare)
    monkeypatch.setattr(
        aligned,
        "_create_recognizer",
        lambda _spec, _dtype: events.append("recognizer:create") or Recognizer(),
    )
    monkeypatch.setattr(aligned, "_create_aligner", create_aligner)
    monkeypatch.setattr(
        aligned,
        "_release_cuda_memory",
        lambda: events.append("cuda:release"),
    )

    result = engine.transcribe(AudioInput.from_file(source))

    assert events == [
        "recognizer:create",
        "recognize:chunk-0.wav",
        "recognize:chunk-1.wav",
        "recognizer:close",
        "cuda:release",
        "aligner:create",
        "align:chunk-0.wav",
        "align:chunk-1.wav",
        "aligner:close",
        "cuda:release",
    ]
    assert result.full_text == "Hello world. Next sentence!"
    assert result.duration == 15.0
    assert [segment.text for segment in result.segments] == [
        "Hello world.",
        "Next sentence!",
    ]
    assert result.segments[0].start_time == 0.5
    assert result.segments[0].end_time == 1.5
    assert result.segments[1].start_time == 10.25
    assert result.segments[1].end_time == 11.25
    assert result.segments[1].to_dict()["timed_spans"] == [
        {"text_start": 0, "text_end": 4, "start_ms": 10250, "end_ms": 10750},
        {"text_start": 5, "text_end": 13, "start_ms": 10750, "end_ms": 11250},
    ]
    assert all(not path.exists() for path in prepared_paths)


@pytest.mark.parametrize(
    ("transcript", "tokens", "expected"),
    [
        (
            "Hello, everyone! It’s a well-known fact. Ready?",
            ["Hello", "everyone", "Its", "a", "wellknown", "fact", "Ready"],
            ["Hello, everyone!", "It’s a well-known fact.", "Ready?"],
        ),
        (
            '“Straße!” she said. "Next?" Yes.',
            ["Straße", "she", "said", "Next", "Yes"],
            ["“Straße!”", "she said.", '"Next?"', "Yes."],
        ),
        (
            "Pay $3.50, not $350!",
            ["Pay", "350", "not", "350"],
            ["Pay $3.50, not $350!"],
        ),
    ],
)
def test_segments_preserve_original_spans_after_aligner_token_normalization(
    transcript, tokens, expected
):
    words = [
        aligned._AlignedWord(text, index * 0.1, (index + 1) * 0.1)
        for index, text in enumerate(tokens)
    ]
    decorated = aligned._decorate_words_from_transcript(words, transcript)
    segments = aligned._words_to_segments(decorated)
    assert [segment.text for segment in segments] == expected
    assert " ".join(segment.text for segment in segments) == transcript
    assert decorated[0].start_time == words[0].start_time
    assert decorated[-1].end_time == words[-1].end_time


@pytest.mark.parametrize(
    "transcript", ["Hello missing world.", "Hello world. Lost tail."]
)
def test_punctuation_restoration_rejects_missing_lexical_content(transcript):
    words = [aligned._AlignedWord("Hello", 0, 1), aligned._AlignedWord("world", 1, 2)]
    with pytest.raises(aligned._InvalidAlignedOutput):
        aligned._decorate_words_from_transcript(words, transcript)


@pytest.mark.parametrize(
    ("batch_size", "cold_calls", "warm_calls"),
    [
        (1, [[1], [2], [3]], [[1], [2], [3]]),
        (2, [[1], [2, 3]], [[1, 2], [3]]),
        (8, [[1], [2, 3]], [[1, 2, 3]]),
    ],
)
def test_cohere_processor_expanded_rows_use_configured_micro_batches(
    monkeypatch, batch_size, cold_calls, warm_calls
):
    class Tensor:
        def __init__(self, rows, dtype="float32"):
            self.rows = rows
            self.dtype = dtype
            self.shape = (len(rows), 1)

        def __getitem__(self, key):
            return Tensor(self.rows[key], self.dtype)

        def is_floating_point(self):
            return self.dtype.startswith("float")

        def to(self, device, dtype):
            assert device == "cuda"
            assert dtype == ("float16" if self.is_floating_point() else self.dtype)
            return self

        def detach(self):
            return self

        def cpu(self):
            return self

        def tolist(self):
            return self.rows

    chunk_index = [(0, 0), (0, 1), (0, 2)]
    calls = []

    class Processor:
        def __call__(self, **kwargs):
            return {
                "input_features": Tensor([[1], [2], [3]]),
                "attention_mask": Tensor([[True]] * 3, "bool"),
                "decoder_input_ids": Tensor([[7]] * 3, "int64"),
                "audio_chunk_index": chunk_index,
            }

        def decode(self, ids, **kwargs):
            assert ids == [[1, 9], [2, 9], [3, 9]]
            assert kwargs["audio_chunk_index"] is chunk_index
            return ["First. Second. Third."]

    def generate(**batch):
        assert "audio_chunk_index" not in batch
        rows = [row[0] for row in batch["input_features"].rows]
        calls.append(rows)
        return Tensor([[row, 9] for row in rows], "int64")

    recognizer = aligned._CohereRecognizer.__new__(aligned._CohereRecognizer)
    recognizer._torch = SimpleNamespace(inference_mode=nullcontext)
    recognizer._model = SimpleNamespace(
        device="cuda", dtype="float16", generate=generate
    )
    recognizer._processor = Processor()
    recognizer._batch_size = batch_size
    recognizer._generation_warmed = False
    monkeypatch.setattr(aligned, "_load_chunk_audio", lambda _path: "audio")
    assert recognizer.transcribe(Path("audio.wav")) == "First. Second. Third."
    assert calls == cold_calls
    calls.clear()
    assert recognizer.transcribe(Path("audio.wav")) == "First. Second. Third."
    assert calls == warm_calls


def test_nano_rejects_decoder_tokenizer_fallback_before_loading_weights(monkeypatch):
    _install_fake_torch(monkeypatch)
    monkeypatch.setitem(
        sys.modules,
        "huggingface_hub",
        SimpleNamespace(snapshot_download=lambda *a, **kw: "snapshot"),
    )
    processor = SimpleNamespace(
        word_start_token="▁",
        alignment_tokenizer=SimpleNamespace(convert_tokens_to_ids=lambda _word: 5),
    )
    monkeypatch.setitem(
        sys.modules,
        "transformers",
        SimpleNamespace(
            AutoProcessor=SimpleNamespace(from_pretrained=lambda *a, **kw: processor),
            AutoConfig=SimpleNamespace(
                from_pretrained=lambda *a, **kw: SimpleNamespace(
                    alignment_head_config=SimpleNamespace(vocab_size=10)
                )
            ),
            AutoModelForSpeechSeq2Seq=SimpleNamespace(
                from_pretrained=lambda *a, **kw: pytest.fail("Tried to load weights")
            ),
        ),
    )
    with pytest.raises(ValueError, match="alignment tokenizer"):
        aligned._CohereNanoRecognizer(
            aligned._RECOGNIZER_SPECS["cohere_transcribe_2_nano"], object()
        )


def test_nano_cold_fp16_keeps_all_decoder_and_alignment_rows(monkeypatch):
    class Batch(dict):
        def to(self, *_args, **_kwargs):
            return self

    chunk_index = [(0, 0), (0, 1), (0, 2)]
    inputs = Batch(
        input_features=[1, 2, 3],
        attention_mask=[10, 20, 30],
        audio_chunk_index=chunk_index,
    )
    calls = []
    blank_decode = False

    def generate(*, input_features, attention_mask, **_opts):
        calls.append(input_features)
        assert attention_mask == [10 * row for row in input_features]
        width = max(input_features)
        return SimpleNamespace(
            sequences=[[row] * row + [0] * (width - row) for row in input_features],
            alignment_logits=SimpleNamespace(
                word_timestamp_logits=input_features,
                word_boundary_logits=[-row for row in input_features],
            ),
        )

    def decode(sequences, *, skip_special_tokens, audio_chunk_index=None):
        assert skip_special_tokens and sequences == [[1, 0, 0], [2, 2, 0], [3, 3, 3]]
        if audio_chunk_index is not None:
            assert audio_chunk_index is chunk_index
            return [" " if blank_decode else "First second third."]
        return ["First", "second", "third."]

    def align_words(row_text, logits, mask, *, language, audio_chunk_index):
        assert row_text == ["First", "second", "third."]
        assert logits.word_timestamp_logits == [1, 2, 3]
        assert logits.word_boundary_logits == [-1, -2, -3]
        assert (
            mask == [10, 20, 30]
            and audio_chunk_index is chunk_index
            and language == "en"
        )
        return [
            {
                "chunks": [
                    {"text": word, "timestamp": (i, i + 1)}
                    for i, word in enumerate(row_text)
                ]
            }
        ]

    def pad_sequence(sequences, *, batch_first, padding_value):
        assert batch_first and padding_value == 0
        width = max(map(len, sequences))
        return [row + [padding_value] * (width - len(row)) for row in sequences]

    monkeypatch.setitem(
        sys.modules, "torch.nn.utils.rnn", SimpleNamespace(pad_sequence=pad_sequence)
    )
    monkeypatch.setattr(
        aligned,
        "_load_chunk_audio",
        lambda path: SimpleNamespace(any=lambda: path.stem != "silent"),
    )
    recognizer = aligned._CohereNanoRecognizer.__new__(aligned._CohereNanoRecognizer)
    recognizer._torch = SimpleNamespace(
        float16="float16", cat=lambda rows: sum(rows, []), inference_mode=nullcontext
    )
    recognizer._model = SimpleNamespace(
        device="cuda",
        dtype="float16",
        config=SimpleNamespace(pad_token_id=0),
        generate=generate,
    )
    recognizer._processor = SimpleNamespace(
        apply_transcription_request=lambda _audio, **_kwargs: inputs,
        decode=decode,
        align_word_timestamps=align_words,
    )
    recognizer._generation_warmed = False
    assert recognizer.transcribe(Path("silent.wav")) == ("", [])
    assert calls == []

    expected = (
        "First second third.",
        [
            aligned._AlignedWord("First", 0, 1),
            aligned._AlignedWord("second", 1, 2),
            aligned._AlignedWord("third.", 2, 3),
        ],
    )
    audio_path = Path("speech.wav")
    assert recognizer.transcribe(audio_path) == expected
    assert calls == [[1], [2, 3]]
    calls.clear()
    assert recognizer.transcribe(audio_path) == expected
    assert calls == [[1, 2, 3]]

    blank_decode = True
    with pytest.raises(aligned._InvalidAlignedOutput, match="blank text"):
        recognizer.transcribe(audio_path)


@pytest.mark.parametrize("overhang", [0.08, 0.64, 1.0])
def test_final_word_straddling_hard_audio_cut_is_clipped(overhang):
    chunk = aligned._PreparedChunk(Path("chunk.wav"), 240.0, 240.0)
    words = [aligned._AlignedWord("definitely", 239.76, 240.0 + overhang)]
    assert aligned._offset_and_validate_words(words, chunk) == [
        aligned._AlignedWord("definitely", 479.76, 480.0)
    ]


@pytest.mark.parametrize(
    "words",
    [
        [aligned._AlignedWord("bad", 239.76, 242.0)],
        [aligned._AlignedWord("outside", 240.4, 240.6)],
        [
            aligned._AlignedWord("not final", 239.0, 240.64),
            aligned._AlignedWord("tail", 240.64, 240.7),
        ],
    ],
)
def test_invalid_tail_alignment_still_fails_closed(words):
    with pytest.raises(aligned._InvalidAlignedOutput):
        aligned._offset_and_validate_words(
            words, aligned._PreparedChunk(Path("chunk.wav"), 0.0, 240.0)
        )


def test_silent_chunk_is_skipped_but_whole_episode_cannot_be_empty(
    monkeypatch,
    tmp_path: Path,
):
    source = tmp_path / "episode.wav"
    source.write_bytes(b"source")
    align_calls: list[str] = []

    def prepare(_audio_path: Path, output_dir: Path, _ffmpeg: str):
        chunks = []
        for index in range(2):
            path = output_dir / f"chunk-{index}.wav"
            path.write_bytes(b"audio")
            chunks.append(aligned._PreparedChunk(path, float(index), 1.0))
        return chunks

    class Recognizer:
        def __init__(self, values):
            self.values = iter(values)

        def transcribe(self, _path):
            return next(self.values)

        def close(self):
            pass

    class Aligner:
        def align(self, path, _transcript):
            align_calls.append(path.name)
            return [aligned._AlignedWord("Speech", 0.1, 0.5)]

        def close(self):
            pass

    engine = aligned.AlignedAsrEngine("qwen3_asr")
    monkeypatch.setattr(engine, "is_available", lambda: True)
    monkeypatch.setattr(engine, "_select_dtype", lambda: (object(), "float16"))
    monkeypatch.setattr(aligned, "_resolve_ffmpeg_executable", lambda: "ffmpeg")
    monkeypatch.setattr(aligned, "_prepare_audio_chunks", prepare)
    monkeypatch.setattr(aligned, "_release_cuda_memory", lambda: None)
    monkeypatch.setattr(aligned, "_create_aligner", lambda _dtype: Aligner())
    monkeypatch.setattr(
        aligned,
        "_create_recognizer",
        lambda _spec, _dtype: Recognizer(["", "Speech."]),
    )

    result = engine.transcribe(AudioInput.from_file(source))
    assert result.full_text == "Speech."
    assert align_calls == ["chunk-1.wav"]
    assert result.segments[0].start_time == 1.1

    monkeypatch.setattr(
        aligned,
        "_create_recognizer",
        lambda _spec, _dtype: Recognizer(["", ""]),
    )
    with pytest.raises(TranscriptionError) as exc_info:
        engine.transcribe(AudioInput.from_file(source))
    assert exc_info.value.code == "transcription_failed"

    align_calls.clear()
    monkeypatch.setattr(
        aligned,
        "_create_recognizer",
        lambda _spec, _dtype: Recognizer(["... ...", ""]),
    )
    with pytest.raises(TranscriptionError) as corrupt_info:
        engine.transcribe(AudioInput.from_file(source))
    assert corrupt_info.value.code == "transcription_failed"
    assert align_calls == []


def test_result_validation_rejects_punctuation_loss():
    result = aligned.TranscriptionResult(
        segments=[aligned.TranscriptionSegment(0.0, 1.0, "Hello world")],
        full_text="Hello, world!",
        duration=1.0,
        language="en",
    )
    with pytest.raises(aligned._InvalidAlignedOutput, match="preserve"):
        aligned._validate_result(result)


def test_invalid_alignment_fails_closed_and_oom_is_runtime_unavailable(
    monkeypatch,
    tmp_path: Path,
):
    source = tmp_path / "episode.wav"
    source.write_bytes(b"source")

    def prepare(_audio_path: Path, output_dir: Path, _ffmpeg: str):
        path = output_dir / "chunk.wav"
        path.write_bytes(b"audio")
        return [aligned._PreparedChunk(path, 0.0, 1.0)]

    class Recognizer:
        def transcribe(self, _path):
            return "Recognized text."

        def close(self):
            pass

    class InvalidAligner:
        def align(self, _path, _transcript):
            return []

        def close(self):
            pass

    engine = aligned.AlignedAsrEngine("qwen3_asr")
    monkeypatch.setattr(engine, "is_available", lambda: True)
    monkeypatch.setattr(engine, "_select_dtype", lambda: (object(), "float16"))
    monkeypatch.setattr(aligned, "_resolve_ffmpeg_executable", lambda: "ffmpeg")
    monkeypatch.setattr(aligned, "_prepare_audio_chunks", prepare)
    monkeypatch.setattr(aligned, "_release_cuda_memory", lambda: None)
    monkeypatch.setattr(
        aligned,
        "_create_recognizer",
        lambda _spec, _dtype: Recognizer(),
    )
    monkeypatch.setattr(aligned, "_create_aligner", lambda _dtype: InvalidAligner())

    with pytest.raises(TranscriptionError) as exc_info:
        engine.transcribe(AudioInput.from_file(source))
    assert exc_info.value.code == "transcription_failed"

    def raise_oom(_dtype):
        raise MemoryError("secret path and native details")

    monkeypatch.setattr(aligned, "_create_aligner", raise_oom)
    with pytest.raises(TranscriptionError) as oom_info:
        engine.transcribe(AudioInput.from_file(source))
    assert oom_info.value.code == "transcription_runtime_unavailable"
    assert "secret path" not in oom_info.value.message
