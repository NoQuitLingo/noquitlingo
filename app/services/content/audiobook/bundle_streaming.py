"""File-backed managed audiobook projection, including giant strings/dense cues.

The synchronous caller owns admitted directory metadata, immutable input and a
reserved output workspace. This preserves the pure bundle projector's wire shape
without constructing transcript models, all blocks, full_text, or a token index.
It is not admission, an HTTP response, or a new transcript size policy.
"""

from contextlib import closing
import json
from dataclasses import dataclass
from pathlib import Path

from app.models.content.audiobook_transcript_schemas import (
    AudiobookTranscriptDocumentV1,
)
from app.models.content.content_schemas import BlockType, ContentBlock
from app.services.content.audiobook.bundle_projection import project_audiobook_bundle
from app.services.content.audiobook.delivery_manifest import AudiobookDeliveryManifest
from app.services.content.audiobook.transcript_preparation import PreparedTranscriptFile
from app.services.content.audiobook.transcript_spans import iter_transcript_cue_spans
from app.services.content.core.canonical_json_stream import BoundedJsonWriter
from app.services.core.managed_storage import StorageError
from app.services.content.media_language import (
    subtitle_language,
    subtitle_sample_indices,
)
from app.language_core.material import restrict_learning


@dataclass(frozen=True)
class AudiobookBundleFile:
    path: Path
    size_bytes: int
    sha256: str


def _copy(source, start, end, writer):
    source.seek(start)
    while start < end:
        chunk = source.read(min(64 * 1024, end - start))
        if not chunk:
            raise StorageError("storage.local_io_failed")
        writer.write(chunk)
        start += len(chunk)


def _blocks(writer, prepared):
    samples = []
    writer.write(b"[")
    if prepared is not None:
        defaults = ContentBlock(
            type=BlockType.AUDIO_SEGMENT,
            text="",
            sentences=[""],
            start_time=0.0,
            end_time=0.0,
        ).model_dump(mode="json")
        # The fixed block defaults use the actual schema, not a copied wire model.
        with (
            prepared.path.open("rb") as source,
            closing(iter_transcript_cue_spans(prepared)) as cues,
        ):
            sample = set(subtitle_sample_indices(prepared.segment_count))
            for ordinal, cue in enumerate(cues):
                size = cue.text_end - cue.text_start
                if ordinal in sample and size <= 8192:
                    source.seek(cue.text_start)
                    samples.append(json.loads(source.read(size))[:512])
                if ordinal:
                    writer.write(b",")
                writer.write(b"{")
                for field_index, (name, default) in enumerate(sorted(defaults.items())):
                    if field_index:
                        writer.write(b",")
                    writer.value(name)
                    writer.write(b":")
                    if name in {"text", "sentences"}:
                        if name == "sentences":
                            writer.write(b"[")
                        _copy(source, cue.text_start, cue.text_end, writer)
                        if name == "sentences":
                            writer.write(b"]")
                    else:
                        writer.value(
                            cue.start_time
                            if name == "start_time"
                            else cue.end_time
                            if name == "end_time"
                            else default
                        )
                writer.write(b"}")
    writer.write(b"]")
    return samples


def _full_text(writer, prepared):
    writer.write(b'"')
    if prepared is not None:
        first = True
        with (
            prepared.path.open("rb") as source,
            closing(iter_transcript_cue_spans(prepared)) as cues,
        ):
            for cue in cues:
                if not cue.has_text:
                    continue
                if not first:
                    writer.write(b" ")
                first = False
                # Canonical string interiors can be concatenated without decoding,
                # trimming, double escaping or splitting a UTF-8/escape sequence.
                _copy(source, cue.text_start + 1, cue.text_end - 1, writer)
    writer.write(b'"')


def write_audiobook_bundle(
    manifest: AudiobookDeliveryManifest,
    destination: Path,
    *,
    track_index: int,
    transcript: PreparedTranscriptFile | None,
    transcript_revision: str,
    maximum: int,
    selected_language: str | None = None,
    personal_state: dict | None = None,
    retained_core_revision: str | None = None,
) -> AudiobookBundleFile:
    """Validate and write a complete response before any bytes become observable.

    Full metadata/defaults/track semantics come from the ordinary projection.
    Transcript blocks and full text use two bounded validated passes over the
    same immutable file; cue times remain recording-absolute for M4B chapters.
    Directory metadata is separately admitted by the caller, not bounded here.
    Output is exclusive and partial failures remove only this operation's file.
    """
    controls = project_audiobook_bundle(
        manifest,
        track_index=track_index,
        transcript=AudiobookTranscriptDocumentV1(segments=())
        if transcript is not None
        else None,
        transcript_revision=transcript_revision,
        selected_language=selected_language,
    ).model_dump(mode="json")
    if retained_core_revision is not None:
        from app.services.content.core.retained_json import audio_core

        controls = audio_core(controls)
        controls["metadata"]["local_content_revision"] = retained_core_revision
    if personal_state and retained_core_revision is None:
        # The domain owner supplies a small account-only cursor snapshot. Never
        # put this output in the immutable cross-account byte cache.
        controls["metadata"].update(personal_state)
    created = False
    try:
        with destination.open("xb") as output:
            created = True
            writer = BoundedJsonWriter(output, maximum=maximum)
            writer.write(b"{")
            for ordinal, (name, value) in enumerate(sorted(controls.items())):
                if ordinal:
                    writer.write(b",")
                writer.value(name)
                writer.write(b":")
                if name == "blocks":
                    # Canonical order writes blocks before metadata. Reuse that
                    # bounded pass; never hydrate an entire subtitle document.
                    samples = _blocks(writer, transcript)
                    metadata = controls["metadata"]
                    controls["metadata"] = restrict_learning(
                        {
                            **metadata,
                            **subtitle_language(
                                transcript_revision,
                                language=metadata.get("raw_language_tag"),
                                audio_language=metadata.get("audio_language"),
                                samples=samples,
                            ),
                        }
                    )
                    if (
                        retained_core_revision is not None
                        and controls["metadata"].get("raw_language_tag") is None
                    ):
                        controls["metadata"].pop("raw_language_tag", None)
                elif name == "full_text":
                    _full_text(writer, transcript)
                else:
                    writer.value(value)
            writer.write(b"}")
        return AudiobookBundleFile(destination, writer.size, writer.digest.hexdigest())
    except BaseException:
        if created:
            try:
                destination.unlink(missing_ok=True)
            except OSError:
                pass  # Workspace retains cleanup ownership; do not hide the cause.
        raise
