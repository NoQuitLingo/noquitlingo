"""Offline, reviewed legacy identity evidence; never fresh audiobook acceptance.

Only explicit retained files are hashed. No discovery, probing, subtitle parsing,
ASR, SQL or audio copying belongs here. The caller owns offline exclusion, worker
admission, later publication and the final SQL fence.
"""

from __future__ import annotations

from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import stat
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.models.content.content_publication_schemas import SHA256
from app.services.content.audiobook.audiobook_identity import (
    build_audiobook_source_id,
    build_local_audiobook_track_id,
)
from app.services.content.audiobook.audiobook_import import (
    AUDIOBOOK_MANIFEST_MAX_BYTES,
    AUDIOBOOK_MANIFEST_NAME,
    AudiobookImportError,
    AudiobookImportSummary,
    audiobook_delivery_build_fingerprint,
)
from app.services.content.audiobook.delivery_manifest import (
    RetainedAudiobookComponent,
    RetainedAudiobookManifest,
    RetainedAudiobookTrack,
)
from app.services.content.upload.bulk_import import BulkImportError, input_path
from app.services.content_providers.epub.artifact_codec import canonical_json_bytes

_CHUNK = 64 * 1024
# At most one original and one effective generated subtitle per logical track.
_MAX_COMPONENTS = 2048 + 2 * 4096 + 2


def _relative_path(value: str) -> str:
    parts = value.split("/")
    if (
        not value
        or len(value) > 1024
        or "\\" in value
        or ":" in value
        or any(ord(char) < 32 or ord(char) == 127 for char in value)
        or any(
            part in {"", ".", ".."}
            or part != part.strip()
            or part.endswith(".")
            or part.casefold() == ".env"
            or part.casefold().startswith((".env.", ".dev.vars"))
            for part in parts
        )
        or PurePosixPath(value).is_absolute()
    ):
        raise ValueError("invalid retained relative path")
    return value


class _RetainedComponentInput(RetainedAudiobookComponent):
    path: str = Field(min_length=1, max_length=1024)

    @field_validator("path")
    @classmethod
    def relative_path(cls, value):
        return _relative_path(value)


class RetainedAudiobookRelocationMap(BaseModel):
    """Private v1 reviewed map; every nullable/defaulted control is explicit."""

    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)
    version: Literal[1]
    book_id: str = Field(min_length=1, max_length=255, pattern=r"^[^/\\\x00-\x1f]+$")
    source_revision: SHA256 | None
    title: str = Field(min_length=1, max_length=200)
    author: str | None = Field(max_length=200)
    narrator: str | None = Field(max_length=200)
    description: str | None = Field(max_length=4000)
    cover_path: str | None
    components: tuple[_RetainedComponentInput, ...] = Field(
        min_length=1, max_length=_MAX_COMPONENTS
    )
    tracks: tuple[RetainedAudiobookTrack, ...] = Field(min_length=1, max_length=4096)

    @field_validator("version", mode="before")
    @classmethod
    def strict_version(cls, value):
        if type(value) is not int:
            raise ValueError("invalid retained map version")
        return value

    @model_validator(mode="after")
    def complete_map(self):
        if (
            len({entry.path.casefold() for entry in self.components})
            != len(self.components)
            or any(
                entry.model_fields_set != set(_RetainedComponentInput.model_fields)
                for entry in self.components
            )
            or any(
                track.model_fields_set != set(RetainedAudiobookTrack.model_fields)
                for track in self.tracks
            )
        ):
            raise ValueError("ambiguous or incomplete retained map")
        # Reuse only the retained directory's structural contract, never intake.
        _manifest(self)
        return self


def retained_audiobook_fingerprint(retained: RetainedAudiobookRelocationMap) -> str:
    """Pure operator-edition identity, independent of titles and derived defaults.

    Physical source locations are deliberately absent: relocation does not change
    an edition. Track order/clipping and original subtitle bindings do change it.
    Existing uploaded revisions are preserved separately by the candidate builder.
    """
    return hashlib.sha256(
        canonical_json_bytes(
            {
                "recipe": "retained-audiobook-v1",
                "book_id": retained.book_id,
                "tracks": [
                    {
                        name: getattr(track, name)
                        for name in (
                            "index",
                            "media_path",
                            "start_time",
                            "end_time",
                            "original_subtitle_path",
                        )
                    }
                    for track in retained.tracks
                ],
                "components": [
                    {
                        "key": component.key,
                        "sha256": component.sha256,
                        "size_bytes": component.size_bytes,
                    }
                    for component in sorted(retained.components, key=lambda c: c.key)
                    if component.kind != "generated_subtitle"
                ],
            }
        )
    ).hexdigest()


def _manifest(retained: RetainedAudiobookRelocationMap) -> RetainedAudiobookManifest:
    manifest = RetainedAudiobookManifest(
        book_id=retained.book_id,
        fingerprint=retained.source_revision
        or retained_audiobook_fingerprint(retained),
        build_fingerprint="0" * 64,
        title=retained.title,
        author=retained.author,
        narrator=retained.narrator,
        description=retained.description,
        accepted_size_bytes=sum(
            component.size_bytes
            for component in retained.components
            if not component.embedded and component.kind != "generated_subtitle"
        ),
        physical_audio_count=sum(c.kind == "audio" for c in retained.components),
        cover_path=retained.cover_path,
        components=tuple(
            RetainedAudiobookComponent(**component.model_dump(exclude={"path"}))
            for component in retained.components
        ),
        tracks=retained.tracks,
    )
    raw = manifest.model_dump(mode="json")
    raw["build_fingerprint"] = audiobook_delivery_build_fingerprint(manifest)
    return RetainedAudiobookManifest.model_validate_json(canonical_json_bytes(raw))


def _linked(info):
    return stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400


def _root(path: Path) -> Path:
    path = Path(path)
    if ".." in path.parts or path.anchor.startswith(("\\\\", "//")):
        raise AudiobookImportError("content.invalid_source")
    path = path.absolute()
    try:
        for directory in (path, *path.parents):
            info = directory.lstat()
            if _linked(info) or not stat.S_ISDIR(info.st_mode):
                raise AudiobookImportError("content.invalid_source")
    except OSError:
        raise AudiobookImportError("content.invalid_source") from None
    return path


def _controls(info):
    return (
        info.st_dev,
        info.st_ino,
        info.st_mode,
        info.st_nlink,
        info.st_size,
        info.st_mtime_ns,
        info.st_ctime_ns,
    )


def _source(root, relative):
    try:
        _relative_path(relative)
        path = input_path(_root(root), relative)
        info = path.lstat()
        if (
            path.relative_to(root).as_posix() != relative
            or _linked(info)
            or not stat.S_ISREG(info.st_mode)
            or info.st_nlink != 1
        ):
            raise AudiobookImportError("content.invalid_source")
        return path, info
    except (OSError, BulkImportError, ValueError):
        raise AudiobookImportError("content.invalid_source") from None


@contextmanager
def _open_source(root, relative):
    path, before = _source(root, relative)
    flags = os.O_RDONLY | getattr(os, "O_BINARY", 0)
    flags |= getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    try:
        descriptor = os.open(path, flags)
        with os.fdopen(descriptor, "rb") as stream:
            opened = os.fstat(stream.fileno())
            # Windows lstat can report creation time as ctime while fstat reports
            # change time. Cross-check identity/size/mtime, then compare *all*
            # controls (including ctime) within each stat API before and after.
            if _controls(opened)[:-1] != _controls(before)[:-1]:
                raise AudiobookImportError("content.source_changed")
            yield stream, opened
            if _controls(os.fstat(stream.fileno())) != _controls(opened) or _controls(
                _source(root, relative)[1]
            ) != _controls(before):
                raise AudiobookImportError("content.source_changed")
    except OSError:
        raise AudiobookImportError("content.source_changed") from None


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise AudiobookImportError("content.invalid_candidate")
        result[key] = value
    return result


def _read_map(map_path: Path, *, maximum=AUDIOBOOK_MANIFEST_MAX_BYTES):
    map_path = Path(map_path)
    root = _root(map_path.parent)
    with _open_source(root, map_path.name) as (stream, info):
        if not 0 < info.st_size <= min(maximum, AUDIOBOOK_MANIFEST_MAX_BYTES):
            raise AudiobookImportError("content.candidate_metadata_limit")
        encoded = stream.read(info.st_size + 1)
        if len(encoded) != info.st_size:
            raise AudiobookImportError("content.source_changed")
    # Reject ambiguous duplicate fields, then let strict JSON validation restore
    # tuples. Python validation of json.loads() would reject valid JSON arrays.
    json.loads(encoded, object_pairs_hook=_unique_object)
    retained = RetainedAudiobookRelocationMap.model_validate_json(encoded)
    receipt = {
        "size_bytes": len(encoded),
        "sha256": hashlib.sha256(encoded).hexdigest(),
    }
    return retained, receipt, _controls(info)


def read_audiobook_relocation_map(map_path: Path) -> RetainedAudiobookRelocationMap:
    """Read at most the measured map length plus one; touch no component bodies."""
    return _read_map(map_path)[0]


def _file_receipt(root, relative, size, digest):
    with _open_source(root, relative) as (stream, info):
        if info.st_size != size:
            raise AudiobookImportError("content.source_changed")
        observed = hashlib.sha256()
        measured = 0
        while chunk := stream.read(min(_CHUNK, size - measured + 1)):
            measured += len(chunk)
            if measured > size:
                raise AudiobookImportError("content.source_changed")
            observed.update(chunk)
        if measured != size or observed.hexdigest() != digest:
            raise AudiobookImportError("content.source_changed")
    return {"size_bytes": measured, "sha256": observed.hexdigest()}, _controls(info)


def _snapshot(root, map_path, *, maximum_map_bytes=AUDIOBOOK_MANIFEST_MAX_BYTES):
    root = _root(root)
    retained, receipt, map_controls = _read_map(map_path, maximum=maximum_map_bytes)
    inputs = {"map": receipt, "components": {}}
    controls = {}
    for component in retained.components:
        value, before = _file_receipt(
            root, component.path, component.size_bytes, component.sha256
        )
        inputs["components"][component.key] = {"path": component.path, **value}
        controls[component.key] = before
    if _read_map(map_path, maximum=maximum_map_bytes)[1:] != (receipt, map_controls):
        raise AudiobookImportError("content.source_changed")
    for component in retained.components:
        # Re-open metadata only, using the same descriptor stat semantics as the
        # hash pass. A previously hashed file cannot change during a later hash.
        with _open_source(root, component.path) as (_, info):
            if _controls(info) != controls[component.key]:
                raise AudiobookImportError("content.source_changed")
    return retained, inputs, (map_controls, controls)


def audiobook_relocation_inputs(
    root: Path, map_path: Path, *, maximum_map_bytes=AUDIOBOOK_MANIFEST_MAX_BYTES
) -> dict:
    """Exact receipts; caller's measured byte admission also guards map growth."""
    return _snapshot(root, map_path, maximum_map_bytes=maximum_map_bytes)[1]


def _validate_entries(retained, entries):
    if not isinstance(entries, tuple) or len(entries) != len(retained.tracks):
        raise AudiobookImportError("content.unit_identity_changed")
    seen = set()
    for entry in entries:
        if not isinstance(entry, dict):
            raise AudiobookImportError("content.unit_identity_changed")
        ordinal = entry.get("unit_index")
        detail = entry.get("detail_json")
        if (
            type(ordinal) is not int
            or not 0 <= ordinal < len(retained.tracks)
            or ordinal in seen
            or not isinstance(detail, dict)
        ):
            raise AudiobookImportError("content.unit_identity_changed")
        track = retained.tracks[ordinal]
        expected = {
            "book_id": retained.book_id,
            "track_id": build_local_audiobook_track_id(retained.book_id, ordinal),
            "track_index": ordinal,
            "display_order": ordinal,
            "title": track.title,
            "start_time": track.start_time,
            "end_time": track.end_time,
            "has_subtitles": track.subtitle_path is not None,
        }
        if (
            entry.get("source_id")
            != build_audiobook_source_id(retained.book_id, ordinal)
            or entry.get("source_type") != "audiobook"
            or entry.get("status") not in {"active", "inactive"}
            or entry.get("title") != track.title
            or any(
                key not in detail or detail[key] != value
                for key, value in expected.items()
            )
            or type(detail["track_index"]) is not int
            or type(detail["display_order"]) is not int
            or type(detail["has_subtitles"]) is not bool
            or type(detail["start_time"]) not in (int, float)
            or (
                detail["end_time"] is not None
                and type(detail["end_time"]) not in (int, float)
            )
        ):
            raise AudiobookImportError("content.unit_identity_changed")
        seen.add(ordinal)


def build_audiobook_relocation_candidate(
    root: Path,
    map_path: Path,
    output: Path,
    *,
    book_id: str,
    source_revision: str | None,
    title: str,
    entries: tuple[dict, ...],
) -> AudiobookImportSummary:
    """Emit only a new resources.json, preserving exact reviewed indexed controls."""
    root = _root(root)
    retained, inputs, controls = _snapshot(root, map_path)
    if (retained.book_id, retained.source_revision, retained.title) != (
        book_id,
        source_revision,
        title,
    ):
        raise AudiobookImportError("content.revision_changed")
    _validate_entries(retained, entries)
    manifest = _manifest(retained)
    encoded = canonical_json_bytes(manifest.model_dump(mode="json"))
    if len(encoded) > AUDIOBOOK_MANIFEST_MAX_BYTES:
        raise AudiobookImportError("content.candidate_metadata_limit")
    output = Path(output)
    _relative_path(output.name)
    output = _root(output.parent) / output.name
    # Create-only is outside cleanup: an existing path is never ours to remove.
    output.mkdir(exist_ok=False)
    owned = output.stat()
    try:
        with (output / AUDIOBOOK_MANIFEST_NAME).open("xb") as stream:
            stream.write(encoded)
        if _snapshot(root, map_path)[1:] != (inputs, controls):
            raise AudiobookImportError("content.source_changed")
        receipt, _ = _file_receipt(
            output,
            AUDIOBOOK_MANIFEST_NAME,
            len(encoded),
            hashlib.sha256(encoded).hexdigest(),
        )
        return AudiobookImportSummary(
            book_id=manifest.book_id,
            fingerprint=manifest.fingerprint,
            track_count=len(manifest.tracks),
            manifest_sha256=receipt["sha256"],
            manifest_size=receipt["size_bytes"],
        )
    except BaseException:
        # Do not follow a replaced output link or remove a replacement directory.
        try:
            current = output.lstat()
        except FileNotFoundError:
            pass
        else:
            if not _linked(current) and (current.st_dev, current.st_ino) == (
                owned.st_dev,
                owned.st_ino,
            ):
                shutil.rmtree(output)
        raise
