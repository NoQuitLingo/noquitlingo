"""Internal immutable accepted-package directory; not a public path/URL DTO."""

import re
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, model_validator

from app.models.content.content_publication_schemas import SHA256


class _Frozen(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)


class AudiobookDeliveryComponent(_Frozen):
    key: str
    kind: Literal["audio", "subtitle", "cover", "metadata"]
    sha256: SHA256
    size_bytes: int = Field(ge=0, le=2 * 1024 * 1024 * 1024)
    media_type: str
    duration: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    codec: str | None = None
    embedded: bool = False

    @model_validator(mode="after")
    def bounded_component(self):
        # A retained empty subtitle is present, not missing. Other originals must
        # remain nonempty, and fresh intake keeps its own stricter validation.
        if self.size_bytes == 0 and self.kind != "subtitle":
            raise ValueError("only a retained subtitle may be empty")
        if self.embedded and self.kind != "cover":
            raise ValueError("only an extracted cover may be embedded")
        if self.kind == "audio":
            match = re.fullmatch(r"media/[0-9]{6}\.(mp3|m4a|m4b|wav)", self.key)
            if match is None or self.duration is None:
                raise ValueError("invalid audio resource")
            expected = {
                "mp3": "audio/mpeg",
                "m4a": "audio/mp4",
                "m4b": "audio/mp4",
                "wav": "audio/wav",
            }[match[1]]
            if self.media_type != expected or not (
                self.codec == "mp3"
                if match[1] == "mp3"
                else self.codec == "aac_lc"
                if match[1] in {"m4a", "m4b"}
                else self.codec in {"pcm_s8le", "pcm_s16le", "pcm_s24le", "pcm_s32le"}
            ):
                raise ValueError("invalid audio encoding")
        else:
            if self.duration is not None or self.codec is not None:
                raise ValueError("non-audio resource has audio metadata")
            if self.kind == "subtitle":
                match = re.fullmatch(
                    r"source-subtitles/[0-9]{6}\.(srt|vtt|lrc)", self.key
                )
                if match is None or self.size_bytes > 8 * 1024 * 1024:
                    raise ValueError("invalid original subtitle")
                expected = {
                    "srt": "application/x-subrip",
                    "vtt": "text/vtt",
                    "lrc": "text/plain",
                }[match[1]]
            elif self.kind == "cover":
                match = re.fullmatch(r"cover/cover\.(jpg|png|webp)", self.key)
                if match is None or self.size_bytes > 20 * 1024 * 1024:
                    raise ValueError("invalid cover")
                expected = {
                    "jpg": "image/jpeg",
                    "png": "image/png",
                    "webp": "image/webp",
                }[match[1]]
            else:
                if (
                    self.key != "source-metadata/metadata.json"
                    or self.size_bytes > 64 * 1024
                ):
                    raise ValueError("invalid retained metadata")
                expected = "application/json"
            if self.media_type != expected:
                raise ValueError("invalid resource type")
        return self


class RetainedAudiobookComponent(AudiobookDeliveryComponent):
    """Reviewed legacy bytes, not a way to bypass fresh upload validation."""

    kind: Literal["audio", "subtitle", "generated_subtitle", "cover", "metadata"]

    @model_validator(mode="after")
    def bounded_component(self):
        if self.kind == "audio":
            match = re.fullmatch(r"media/[0-9]{6}\.(mp3|m4a|m4b|wav|ogg)", self.key)
            if (
                match is None
                or self.duration is None
                or self.size_bytes == 0
                or self.embedded
                or not isinstance(self.codec, str)
                or re.fullmatch(r"[A-Za-z0-9_.+-]{1,80}", self.codec) is None
                or self.media_type
                != {
                    "mp3": "audio/mpeg",
                    "m4a": "audio/mp4",
                    "m4b": "audio/mp4",
                    "wav": "audio/wav",
                    "ogg": "audio/ogg",
                }[match[1]]
            ):
                raise ValueError("invalid retained audio")
            return self
        if self.kind == "generated_subtitle":
            match = re.fullmatch(
                r"generated-subtitles/[0-9]{6}\.(srt|vtt|lrc)", self.key
            )
            if (
                match is None
                or self.size_bytes > 8 * 1024 * 1024
                or self.embedded
                or self.duration is not None
                or self.codec is not None
                or self.media_type
                != {
                    "srt": "application/x-subrip",
                    "vtt": "text/vtt",
                    "lrc": "text/plain",
                }[match[1]]
            ):
                raise ValueError("invalid retained generated subtitle")
            return self
        return super().bounded_component()


class AudiobookDeliveryTrack(_Frozen):
    index: int = Field(ge=0, lt=4096)
    title: str = Field(min_length=1, max_length=200)
    media_path: str
    subtitle_path: str | None
    start_time: float = Field(ge=0, allow_inf_nan=False)
    end_time: float | None = Field(default=None, gt=0, allow_inf_nan=False)


class AudiobookDeliveryManifest(_Frozen):
    format_version: Literal[1] = 1
    fingerprint_version: Literal[1] = 1
    book_id: str = Field(min_length=1, max_length=255, pattern=r"^[^/\\\x00-\x1f]+$")
    fingerprint: SHA256
    build_fingerprint: SHA256
    title: str = Field(min_length=1, max_length=200)
    author: str | None = Field(default=None, max_length=200)
    narrator: str | None = Field(default=None, max_length=200)
    description: str | None = Field(default=None, max_length=4000)
    accepted_size_bytes: int = Field(gt=0, le=2 * 1024 * 1024 * 1024)
    physical_audio_count: int = Field(gt=0, le=2048)
    cover_path: str | None
    components: tuple[AudiobookDeliveryComponent, ...]
    tracks: tuple[AudiobookDeliveryTrack, ...]

    @model_validator(mode="after")
    def complete_package(self):
        components = {item.key: item for item in self.components}
        if len(components) != len(self.components) or not 1 <= len(self.tracks) <= 4096:
            raise ValueError("invalid package directory")
        audio = {item.key for item in self.components if item.kind == "audio"}
        subtitles = {item.key for item in self.components if item.kind == "subtitle"}
        covers = {item.key for item in self.components if item.kind == "cover"}
        if len(audio) != self.physical_audio_count or covers != (
            {self.cover_path} if self.cover_path else set()
        ):
            raise ValueError("incomplete audio or cover map")
        if len([item for item in self.components if item.kind == "metadata"]) > 1:
            raise ValueError("ambiguous original metadata")
        if (
            sum(item.size_bytes for item in self.components if not item.embedded)
            != self.accepted_size_bytes
        ):
            raise ValueError(
                "accepted package size differs from its component evidence"
            )
        referenced_audio, referenced_subtitles = set(), set()
        for index, track in enumerate(self.tracks):
            component = components.get(track.media_path)
            if track.index != index or component is None or component.kind != "audio":
                raise ValueError("invalid logical track identity")
            end = track.end_time if track.end_time is not None else component.duration
            if not track.start_time < end <= component.duration:
                raise ValueError("track time range is outside its original audio")
            referenced_audio.add(track.media_path)
            if track.subtitle_path is not None:
                if track.subtitle_path not in subtitles:
                    raise ValueError("original subtitle is missing")
                referenced_subtitles.add(track.subtitle_path)
        if referenced_audio != audio or referenced_subtitles != subtitles:
            raise ValueError("unreferenced accepted media")
        return self


class RetainedAudiobookTrack(AudiobookDeliveryTrack):
    # Legacy chapter parsers can expose zero-duration or out-of-recording clips.
    # Preserve their exact nonnegative controls; never clamp/rederive them.
    end_time: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    original_subtitle_path: str | None
    audio_file: str = Field(min_length=1, max_length=255, pattern=r"^[^/\\\x00-\x1f]+$")
    subtitle_file: str | None = Field(
        default=None, min_length=1, max_length=255, pattern=r"^[^/\\\x00-\x1f]+$"
    )
    subtitle_revision: SHA256 | None
    subtitle_language: str = Field(default="und", min_length=1, max_length=35)
    subtitle_status: Literal["has_original", "completed"] | None


class RetainedAudiobookManifest(AudiobookDeliveryManifest):
    """V2 keeps approved legacy originals distinct from the effective default.

    Only the offline relocation builder creates this profile. V1 fresh intake
    remains byte-compatible and retains its stricter codec/clipping validation.
    """

    format_version: Literal[2] = 2
    components: tuple[RetainedAudiobookComponent, ...]
    tracks: tuple[RetainedAudiobookTrack, ...]

    @model_validator(mode="after")
    def complete_package(self):
        components = {item.key: item for item in self.components}
        if len(components) != len(self.components) or not 1 <= len(self.tracks) <= 4096:
            raise ValueError("invalid retained package directory")
        audio = {item.key for item in self.components if item.kind == "audio"}
        originals = {item.key for item in self.components if item.kind == "subtitle"}
        generated = {
            item.key for item in self.components if item.kind == "generated_subtitle"
        }
        covers = {item.key for item in self.components if item.kind == "cover"}
        if len(audio) != self.physical_audio_count or covers != (
            {self.cover_path} if self.cover_path else set()
        ):
            raise ValueError("incomplete retained audio or cover map")
        if len([item for item in self.components if item.kind == "metadata"]) > 1:
            raise ValueError("ambiguous retained metadata")
        if (
            sum(
                item.size_bytes
                for item in self.components
                if not item.embedded and item.kind != "generated_subtitle"
            )
            != self.accepted_size_bytes
        ):
            raise ValueError("retained original size differs from evidence")
        used_audio, used_originals, used_generated = set(), set(), set()
        for index, track in enumerate(self.tracks):
            if (
                track.index != index
                or track.media_path not in audio
                or (track.end_time is not None and track.end_time < track.start_time)
            ):
                raise ValueError("invalid retained track identity")
            used_audio.add(track.media_path)
            if track.original_subtitle_path is not None:
                if track.original_subtitle_path not in originals:
                    raise ValueError("retained original subtitle is missing")
                used_originals.add(track.original_subtitle_path)
            if track.subtitle_path is None:
                if (
                    any(
                        value is not None
                        for value in (
                            track.subtitle_file,
                            track.subtitle_revision,
                            track.subtitle_status,
                        )
                    )
                    or track.original_subtitle_path is not None
                ):
                    raise ValueError("contradictory absent retained transcript")
            else:
                if track.subtitle_path not in originals | generated or any(
                    value is None
                    for value in (
                        track.subtitle_file,
                        track.subtitle_revision,
                        track.subtitle_status,
                    )
                ):
                    raise ValueError("incomplete retained default")
                if (
                    track.subtitle_path in originals
                    and track.subtitle_path != track.original_subtitle_path
                ):
                    raise ValueError("unbound retained original default")
                if track.subtitle_path in generated:
                    used_generated.add(track.subtitle_path)
        if (used_audio, used_originals, used_generated) != (
            audio,
            originals,
            generated,
        ):
            raise ValueError("unreferenced retained media")
        return self


_DELIVERY_MANIFEST = TypeAdapter(
    Annotated[
        AudiobookDeliveryManifest | RetainedAudiobookManifest,
        Field(discriminator="format_version"),
    ]
)


def decode_delivery_manifest(encoded: bytes) -> AudiobookDeliveryManifest:
    return _DELIVERY_MANIFEST.validate_json(encoded)
