from __future__ import annotations

import gzip
import hashlib
import json
import re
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


_STRING_MARKER = re.compile(r'["\\\x00-\x1f]')


class _CanonicalReader:
    """Read the canonical codec's envelope without retaining whole-book JSON."""

    def __init__(self, stream: TextIO) -> None:
        self.stream = stream
        self.buffer = ""
        self.cursor = 0
        self.position = 0
        self.envelope_digest = hashlib.sha256()
        self.payload_digest = hashlib.sha256()
        self.in_payload = False
        self.decoder = json.JSONDecoder()
        self.fragment_digest = None

    def fill(self) -> bool:
        chunk = self.stream.read(64 * 1024)
        self.buffer = self.buffer[self.cursor :] + chunk
        self.cursor = 0
        return bool(chunk)

    def consume(self, length: int) -> bytes:
        encoded = self.buffer[self.cursor : self.cursor + length].encode("utf-8")
        self.cursor += length
        self.position += len(encoded)
        self.envelope_digest.update(encoded)
        if self.fragment_digest is not None:
            self.fragment_digest.update(encoded)
        if self.in_payload:
            self.payload_digest.update(encoded)
        return encoded

    def expect(self, token: str) -> None:
        while len(self.buffer) - self.cursor < len(token) and self.fill():
            pass
        if not self.buffer.startswith(token, self.cursor):
            raise EpubArtifactCodecError("unexpected canonical envelope token")
        self.consume(len(token))

    def peek(self) -> str:
        if self.cursor == len(self.buffer):
            self.fill()
        return self.buffer[self.cursor : self.cursor + 1]

    def value(self) -> tuple[Any, bytes]:
        while True:
            try:
                value, end = self.decoder.raw_decode(self.buffer, self.cursor)
            except json.JSONDecodeError:
                if self.fill():
                    continue
                raise EpubArtifactCodecError("truncated canonical envelope") from None
            # A number at a chunk boundary may not yet be complete.
            length = end - self.cursor
            if end == len(self.buffer) and self.fill():
                continue
            encoded = self.consume(length)
            if canonical_json_bytes(value) != encoded:
                raise EpubArtifactCodecError("non-canonical artifact fragment")
            return value, encoded

    def discard_string(self):
        # full_text can span many physical documents. Validate/hash its original
        # canonical bytes without assembling that entire logical-unit string.
        self.expect('"')
        while self.peek():
            marker = _STRING_MARKER.search(self.buffer, self.cursor)
            if marker is None:
                self.consume(len(self.buffer) - self.cursor)
                continue
            self.consume(marker.start() - self.cursor)
            char = marker.group()
            if char == '"':
                self.expect('"')
                return
            if char != "\\":
                raise EpubArtifactCodecError("unescaped control in artifact string")
            while len(self.buffer) - self.cursor < 2 and self.fill():
                pass
            if len(self.buffer) - self.cursor < 2:
                break
            length = 6 if self.buffer[self.cursor + 1] == "u" else 2
            while len(self.buffer) - self.cursor < length and self.fill():
                pass
            escaped = self.buffer[self.cursor : self.cursor + length]
            try:
                decoded = json.loads('"' + escaped + '"')
                if canonical_json_bytes(decoded)[1:-1] != escaped.encode("utf-8"):
                    raise EpubArtifactCodecError("non-canonical artifact string escape")
            except (json.JSONDecodeError, UnicodeError) as exc:
                raise EpubArtifactCodecError("invalid artifact string escape") from exc
            self.consume(length)
        raise EpubArtifactCodecError("truncated canonical artifact string")

    def projected_value(self, *, retain=True, fields=None):
        """Validate canonical containers one scalar at a time, retaining a projection."""
        token = self.peek()
        if token == '"' and not retain:
            self.discard_string()
            return None
        if token == "{":
            result = {} if retain else None
            self.expect("{")
            previous = None
            while self.peek() != "}":
                if previous is not None:
                    self.expect(",")
                key, _ = self.value()
                if not isinstance(key, str) or (
                    previous is not None and key <= previous
                ):
                    raise EpubArtifactCodecError("non-canonical artifact object keys")
                previous = key
                self.expect(":")
                selected = retain and (fields is None or key in fields)
                value = self.projected_value(retain=selected)
                if selected:
                    result[key] = value
            self.expect("}")
            return result
        if token == "[":
            result = [] if retain else None
            self.expect("[")
            first = True
            while self.peek() != "]":
                if not first:
                    self.expect(",")
                first = False
                value = self.projected_value(retain=retain)
                if retain:
                    result.append(value)
            self.expect("]")
            return result
        value, _ = self.value()
        return value if retain else None


def scan_access_metadata(
    path: Path, artifact_key: str
) -> tuple[EpubAccessMetadata, EpubArtifactEnvelopeLayout, bytes]:
    """Verify every canonical byte, retaining descriptors rather than chapters.

    Offsets and hashes are observed from the original gzip, not inferred from a
    re-encoded full artifact. CRC, content address, envelope headers and canonical
    JSON are checked before any optional access data can be published.
    """
    from app.services.content_providers.epub.artifact_access import (
        _article_descriptor,
        _ARTICLE_DESCRIPTOR_FIELDS,
    )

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
                    if reader.peek() != "{":
                        raise EpubArtifactCodecError("artifact entry must be an object")
                    reader.fragment_digest = hashlib.sha256()
                    value = reader.projected_value(
                        retain=field == "articles", fields=_ARTICLE_DESCRIPTOR_FIELDS
                    )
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
                                reader.position - offset,
                                reader.fragment_digest.hexdigest(),
                            )
                        )
                    reader.fragment_digest = None
                    del value
                    ordinal += 1
                reader.expect("]")
            else:
                offset = reader.position
                reader.fragment_digest = hashlib.sha256()
                value = reader.projected_value(
                    retain=field not in {"package", "parse_report"}
                )
                if field in {"package", "parse_report"}:
                    fragments.append(
                        EpubArtifactJsonFragmentLayout(
                            field,
                            None,
                            offset,
                            reader.position - offset,
                            reader.fragment_digest.hexdigest(),
                        )
                    )
                else:
                    metadata[field] = value
                reader.fragment_digest = None
                del value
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
