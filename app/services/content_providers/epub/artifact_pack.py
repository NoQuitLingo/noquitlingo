"""Complete canonical EPUB envelopes as independently compressed gzip members.

This is a physical representation, not another parser/unit model. Decoding the
whole concatenation reproduces the original envelope byte for byte. Chapter,
package and report members are exact standalone canonical fragments; intervening
syntax and rich document data are retained in other members, not discarded or
kept in a second permanent artifact. Import/repair work only; no provider or DB.
"""

from collections import deque
from collections.abc import Iterable
import gzip
import hashlib
import os
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.services.content_providers.epub.artifact_codec import (
    EpubArtifactCodecError,
    EpubArtifactEnvelopeLayout,
    EpubArtifactFragmentBoundary,
    canonical_json_bytes,
    iter_artifact_envelope_bytes,
)


Digest = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
# Same decoded ceiling as the existing canonical access contract. A member is
# never buffered by the writer, including oversized rich-data/chapter members.
_MAX_BYTES = 16 * 1024 * 1024 * 1024


class EpubPackedMember(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)

    kind: Literal["envelope", "package", "parse_report", "article"]
    ordinal: int | None = Field(default=None, ge=0)
    offset: int = Field(ge=0, le=_MAX_BYTES)
    length: int = Field(gt=0, le=_MAX_BYTES)
    decoded_offset: int = Field(ge=0, le=_MAX_BYTES)
    decoded_length: int = Field(gt=0, le=_MAX_BYTES)
    sha256: Digest

    @model_validator(mode="after")
    def ordinal_scope(self):
        if (self.kind == "article") != (self.ordinal is not None):
            raise ValueError("only article members have an ordinal")
        return self


class EpubPackedArtifactMap(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)

    format: Literal["epub-gzip-members"] = "epub-gzip-members"
    format_version: Literal[1] = 1
    artifact_key: Digest
    artifact_format_version: int = Field(ge=1)
    build_fingerprint: Digest
    source_sha256: Digest
    source_item_id: str = Field(min_length=1, max_length=512)
    parser_schema_version: int = Field(ge=1)
    unit_model_version: int = Field(ge=1)
    index_schema_version: int = Field(ge=1)
    gzip_sha256: Digest
    gzip_size: int = Field(gt=0, le=_MAX_BYTES)
    envelope_sha256: Digest
    envelope_size: int = Field(gt=0, le=_MAX_BYTES)
    members: tuple[EpubPackedMember, ...]

    @model_validator(mode="after")
    def complete_envelope(self):
        compressed = decoded = 0
        fragments = set()
        ordinals = []
        for member in self.members:
            if member.offset != compressed or member.decoded_offset != decoded:
                raise ValueError(
                    "packed members must cover both streams without gaps or overlap"
                )
            compressed += member.length
            decoded += member.decoded_length
            if member.kind != "envelope":
                identity = (member.kind, member.ordinal)
                if identity in fragments:
                    raise ValueError("duplicate canonical fragment")
                fragments.add(identity)
                if member.kind == "article":
                    ordinals.append(member.ordinal)
        if (compressed, decoded) != (self.gzip_size, self.envelope_size):
            raise ValueError("packed member totals do not match the complete artifact")
        if not {("package", None), ("parse_report", None)}.issubset(fragments):
            raise ValueError("packed artifact is missing canonical context")
        if ordinals != list(range(len(ordinals))):
            raise ValueError("packed article ordinals must preserve canonical order")
        return self


class _DigestWriter:
    def __init__(self, stream):
        self.stream = stream
        self.digest = hashlib.sha256()
        self.size = 0

    def write(self, data):
        size = self.stream.write(data)
        if size != len(data):
            raise OSError("short packed artifact write")
        self.digest.update(data)
        self.size += size
        if self.size > _MAX_BYTES:
            raise EpubArtifactCodecError("packed artifact exceeds its byte limit")
        return size

    def flush(self):
        self.stream.flush()


class _PackedWriter:
    def __init__(self, stream):
        self.output = _DigestWriter(stream)
        self.position = 0
        self.envelope_digest = hashlib.sha256()
        self.members = []
        self.current = None
        self.kind, self.ordinal = "envelope", None
        self.active_fragment = None

    def write(self, data):
        if not data:
            return
        if self.current is None:
            self.start = self.output.size
            self.decoded_start = self.position
            self.fragment_digest = hashlib.sha256()
            self.current = gzip.GzipFile(
                filename="", mode="wb", compresslevel=6, fileobj=self.output, mtime=0
            )
        self.current.write(data)
        self.fragment_digest.update(data)
        self.envelope_digest.update(data)
        self.position += len(data)
        if self.position > _MAX_BYTES:
            raise EpubArtifactCodecError("canonical envelope exceeds its byte limit")

    def close_member(self):
        if self.current is None:
            return
        self.current.close()
        self.current = None
        self.members.append(
            EpubPackedMember(
                kind=self.kind,
                ordinal=self.ordinal,
                offset=self.start,
                length=self.output.size - self.start,
                decoded_offset=self.decoded_start,
                decoded_length=self.position - self.decoded_start,
                sha256=self.fragment_digest.hexdigest(),
            )
        )

    def boundary(self, event: EpubArtifactFragmentBoundary):
        if event.offset != self.position:
            raise EpubArtifactCodecError("canonical fragment boundary moved")
        identity = (event.kind, event.ordinal)
        if event.starts:
            if self.active_fragment is not None:
                raise EpubArtifactCodecError("nested canonical fragment")
            self.active_fragment = identity
        else:
            if self.active_fragment != identity:
                raise EpubArtifactCodecError("canonical fragment boundary mismatch")
            self.active_fragment = None
        self.close_member()
        self.kind, self.ordinal = identity if event.starts else ("envelope", None)

    def consume(self, chunks: Iterable[bytes], boundaries: deque):
        for chunk in chunks:
            data = memoryview(chunk)
            while boundaries and boundaries[0].offset <= self.position + len(data):
                event = boundaries.popleft()
                count = event.offset - self.position
                if count < 0:
                    raise EpubArtifactCodecError(
                        "canonical boundary announced after delivery"
                    )
                self.write(data[:count])
                data = data[count:]
                self.boundary(event)
            self.write(data)
        while boundaries:
            self.boundary(boundaries.popleft())
        if self.active_fragment is not None:
            raise EpubArtifactCodecError("incomplete canonical fragment")
        self.close_member()


def _write_pack(
    chunks, boundaries, layouts, identity, packed_path: Path, map_path: Path
):
    owned = []
    try:
        with packed_path.open("xb") as output:
            owned.append(packed_path)
            writer = _PackedWriter(output)
            try:
                writer.consume(chunks, boundaries)
            finally:
                if writer.current is not None:
                    writer.current.close()
            if len(layouts) != 1 or layouts[0].envelope_size != writer.position:
                raise EpubArtifactCodecError("packed canonical layout is incomplete")
            expected = {
                (f.kind, f.ordinal): (f.offset, f.length, f.sha256)
                for f in layouts[0].fragments
            }
            observed = {
                (m.kind, m.ordinal): (m.decoded_offset, m.decoded_length, m.sha256)
                for m in writer.members
                if m.kind != "envelope"
            }
            if observed != expected:
                raise EpubArtifactCodecError(
                    "packed fragments differ from the canonical codec"
                )
            result = EpubPackedArtifactMap(
                **{
                    field: getattr(identity, field)
                    for field in (
                        "artifact_key",
                        "artifact_format_version",
                        "build_fingerprint",
                        "source_sha256",
                        "source_item_id",
                        "parser_schema_version",
                        "unit_model_version",
                        "index_schema_version",
                    )
                },
                gzip_sha256=writer.output.digest.hexdigest(),
                gzip_size=writer.output.size,
                envelope_sha256=writer.envelope_digest.hexdigest(),
                envelope_size=writer.position,
                members=tuple(writer.members),
            )
            output.flush()
            os.fsync(output.fileno())
        with map_path.open("xb") as output:
            owned.append(map_path)
            output.write(canonical_json_bytes(result.model_dump(mode="json")))
            output.flush()
            os.fsync(output.fileno())
        return result
    except BaseException:
        for path in owned:
            path.unlink(missing_ok=True)
        raise


def write_packed_artifact(
    artifact, *, packed_path: Path, map_path: Path
) -> EpubPackedArtifactMap:
    """Stream a parsed candidate once into worker-owned new files (no overwrite).

    Caller owns scratch capacity and managed-object publication after this returns.
    The map is required durable publication data, not a disposable seek index.
    """
    boundaries = deque()
    layouts: list[EpubArtifactEnvelopeLayout] = []
    chunks = iter_artifact_envelope_bytes(
        artifact,
        layout_callback=layouts.append,
        fragment_boundary_callback=boundaries.append,
    )
    return _write_pack(chunks, boundaries, layouts, artifact, packed_path, map_path)


def repack_canonical_artifact(
    source: Path, *, artifact_key: str, packed_path: Path, map_path: Path
) -> EpubPackedArtifactMap:
    """Offline import/restore: verify and repack exact existing bytes, never reparse EPUB.

    Two bounded decoded passes preserve richer canonical data and semantic identity.
    Source mutation between passes fails closed by the already verified full digest.
    """
    from app.services.content_providers.epub.access_scan import scan_access_metadata

    identity, layout, digest = scan_access_metadata(source, artifact_key)
    boundaries = deque()
    for fragment in sorted(layout.fragments, key=lambda f: f.offset):
        boundaries.append(
            EpubArtifactFragmentBoundary(
                fragment.kind, fragment.ordinal, fragment.offset, True
            )
        )
        boundaries.append(
            EpubArtifactFragmentBoundary(
                fragment.kind,
                fragment.ordinal,
                fragment.offset + fragment.length,
                False,
            )
        )

    # Verification is part of consuming the generator, before any map is written.
    def chunks():
        observed = hashlib.sha256()
        with gzip.open(source, "rb") as stream:
            while chunk := stream.read(64 * 1024):
                observed.update(chunk)
                yield chunk
        if observed.digest() != digest:
            raise EpubArtifactCodecError("canonical artifact changed during repacking")

    return _write_pack(chunks(), boundaries, [layout], identity, packed_path, map_path)
