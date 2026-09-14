from __future__ import annotations

import gzip
import hashlib
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, TextIO

from app.services.content_providers.epub.artifact_codec import (
    EpubArtifactCodecError,
    EpubArtifactEnvelopeLayout,
    EpubArtifactJsonFragmentLayout,
    canonical_json_bytes,
)


@dataclass(frozen=True)
class EpubAccessMetadata:
    """Only the identity and chapter descriptors needed to publish a sidecar."""

    artifact_key: str
    artifact_format_version: int
    build_fingerprint: str
    source_sha256: str
    source_item_id: str
    parser_schema_version: int
    unit_model_version: int
    index_schema_version: int
    articles: tuple[dict[str, Any], ...]


class _CanonicalReader:
    """Read the canonical codec's envelope without retaining whole-book JSON."""

    def __init__(self, stream: TextIO) -> None:
        self.stream = stream
        self.buffer = ""
        self.position = 0
        self.envelope_digest = hashlib.sha256()
        self.payload_digest = hashlib.sha256()
        self.in_payload = False
        self.decoder = json.JSONDecoder()

    def fill(self) -> bool:
        chunk = self.stream.read(64 * 1024)
        self.buffer += chunk
        return bool(chunk)

    def consume(self, length: int) -> bytes:
        encoded = self.buffer[:length].encode("utf-8")
        self.buffer = self.buffer[length:]
        self.position += len(encoded)
        self.envelope_digest.update(encoded)
        if self.in_payload:
            self.payload_digest.update(encoded)
        return encoded

    def expect(self, token: str) -> None:
        while len(self.buffer) < len(token) and self.fill():
            pass
        if not self.buffer.startswith(token):
            raise EpubArtifactCodecError("unexpected canonical envelope token")
        self.consume(len(token))

    def peek(self) -> str:
        if not self.buffer:
            self.fill()
        return self.buffer[:1]

    def value(self) -> tuple[Any, bytes]:
        while True:
            try:
                value, end = self.decoder.raw_decode(self.buffer)
            except json.JSONDecodeError:
                if self.fill():
                    continue
                raise EpubArtifactCodecError("truncated canonical envelope") from None
            # A number at a chunk boundary may not yet be complete.
            if end == len(self.buffer) and self.fill():
                continue
            encoded = self.consume(end)
            if canonical_json_bytes(value) != encoded:
                raise EpubArtifactCodecError("non-canonical artifact fragment")
            return value, encoded


def scan_access_metadata(
    path: Path, artifact_key: str
) -> tuple[EpubAccessMetadata, EpubArtifactEnvelopeLayout, bytes]:
    """Verify every canonical byte, retaining at most one document/article.

    Offsets and hashes are observed from the original gzip, not inferred from a
    re-encoded full artifact. CRC, content address, envelope headers and canonical
    JSON are checked before any optional access data can be published.
    """
    from app.services.content_providers.epub.artifact_access import _article_descriptor

    fragments: list[EpubArtifactJsonFragmentLayout] = []
    articles: list[dict[str, Any]] = []
    with gzip.open(path, "rt", encoding="utf-8", newline="") as stream:
        reader = _CanonicalReader(stream)
        reader.expect('{"artifact_format_version":')
        version, _ = reader.value()
        reader.expect(',"artifact_key":')
        key, _ = reader.value()
        reader.expect(',"build_fingerprint":')
        fingerprint, _ = reader.value()
        reader.expect(',"payload":')
        reader.in_payload = True
        reader.expect("{")
        metadata: dict[str, Any] = {}
        fields = sorted(
            (
                "artifact_format_version",
                "articles",
                "build_fingerprint",
                "documents",
                "index_schema_version",
                "package",
                "parse_report",
                "parser_schema_version",
                "source_item_id",
                "source_sha256",
                "unit_model_version",
            )
        )
        for field_index, field in enumerate(fields):
            reader.expect(("," if field_index else "") + json.dumps(field) + ":")
            if field in {"articles", "documents"}:
                reader.expect("[")
                ordinal = 0
                while reader.peek() != "]":
                    if ordinal:
                        reader.expect(",")
                    offset = reader.position
                    value, encoded = reader.value()
                    if not isinstance(value, dict):
                        raise EpubArtifactCodecError("artifact entry must be an object")
                    if field == "articles":
                        # The canonical article carries its own unit-model version.
                        articles.append(
                            _article_descriptor(value, unit_model_version=0)
                        )
                        fragments.append(
                            EpubArtifactJsonFragmentLayout(
                                "article",
                                ordinal,
                                offset,
                                len(encoded),
                                hashlib.sha256(encoded).hexdigest(),
                            )
                        )
                    del value, encoded
                    ordinal += 1
                reader.expect("]")
            else:
                offset = reader.position
                value, encoded = reader.value()
                if field in {"package", "parse_report"}:
                    fragments.append(
                        EpubArtifactJsonFragmentLayout(
                            field,
                            None,
                            offset,
                            len(encoded),
                            hashlib.sha256(encoded).hexdigest(),
                        )
                    )
                else:
                    metadata[field] = value
                del value, encoded
        reader.expect("}")
        reader.in_payload = False
        reader.expect(',"source_sha256":')
        checksum, _ = reader.value()
        reader.expect("}")
        if reader.peek():
            raise EpubArtifactCodecError("trailing canonical artifact data")
        if (
            key != artifact_key
            or reader.payload_digest.hexdigest() != artifact_key
            or version != metadata["artifact_format_version"]
            or fingerprint != metadata["build_fingerprint"]
            or checksum != metadata["source_sha256"]
        ):
            raise EpubArtifactCodecError("canonical artifact identity mismatch")
        for article in articles:
            if article["unit_model_version"] == 0:
                article["unit_model_version"] = metadata["unit_model_version"]
        return (
            EpubAccessMetadata(artifact_key=key, articles=tuple(articles), **metadata),
            EpubArtifactEnvelopeLayout(reader.position, tuple(fragments)),
            reader.envelope_digest.digest(),
        )
