from __future__ import annotations

import hashlib
import json
from functools import lru_cache
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, fields
from enum import Enum
from pathlib import Path
from typing import Any

from pydantic import BaseModel

from app.content_contracts.content_schemas import ContentBlock
from app.services.content.core.canonical_json_stream import (
    canonical_json_bytes as canonical_json_bytes,
)
from app.services.content_providers.epub.scratch import DiskSequence, DiskText
from app.services.content_providers.epub.rich_content import (
    CssPropertyDisposition,
    ParsedEpubArtifact,
    RichBlock,
    RichDocument,
    RichEvent,
    RichInlineSpan,
    RichSentenceSpan,
    SourceDisposition,
    SourceTextRange,
)
from app.services.content_providers.epub.types import (
    EpubManifestResource,
    EpubPackage,
    EpubSpineItem,
    EpubTocItem,
)


class EpubArtifactCodecError(ValueError):
    """Raised when a persisted artifact envelope is malformed or inconsistent."""


@dataclass(frozen=True)
class EpubArtifactJsonFragmentLayout:
    """One standalone JSON fragment inside the canonical envelope."""

    kind: str
    ordinal: int | None
    offset: int
    length: int
    sha256: str


@dataclass(frozen=True)
class EpubArtifactEnvelopeLayout:
    """Byte ranges observed while streaming one canonical artifact envelope."""

    envelope_size: int
    fragments: tuple[EpubArtifactJsonFragmentLayout, ...]

    def fragment(
        self,
        kind: str,
        *,
        ordinal: int | None = None,
    ) -> EpubArtifactJsonFragmentLayout:
        matches = [
            fragment
            for fragment in self.fragments
            if fragment.kind == kind and fragment.ordinal == ordinal
        ]
        if len(matches) != 1:
            raise EpubArtifactCodecError(
                f"artifact layout expected one {kind!r} fragment at {ordinal!r}"
            )
        return matches[0]


@dataclass(frozen=True)
class EpubArtifactFragmentBoundary:
    """Upcoming boundary in the decoded stream, before its bytes reach the caller."""

    kind: str
    ordinal: int | None
    offset: int
    starts: bool


class _CanonicalStreamState:
    def __init__(self, boundary_callback=None) -> None:
        self.boundary_callback = boundary_callback
        self.position = 0
        self.fragments: list[EpubArtifactJsonFragmentLayout] = []

    def observe(
        self,
        encoded: bytes,
        *,
        fragment_kind: str | None = None,
        fragment_ordinal: int | None = None,
    ) -> bytes:
        offset = self.position
        self.position += len(encoded)
        if fragment_kind is not None:
            self.fragments.append(
                EpubArtifactJsonFragmentLayout(
                    kind=fragment_kind,
                    ordinal=fragment_ordinal,
                    offset=offset,
                    length=len(encoded),
                    sha256=hashlib.sha256(encoded).hexdigest(),
                )
            )
        return encoded

    def finish(self) -> EpubArtifactEnvelopeLayout:
        return EpubArtifactEnvelopeLayout(
            envelope_size=self.position,
            fragments=tuple(self.fragments),
        )


def build_artifact_fingerprint(
    source_sha256: str,
    *,
    artifact_format_version: int,
    parser_schema_version: int,
    document_schema_version: int,
    unit_model_version: int,
    index_schema_version: int,
) -> str:
    payload = {
        "artifact_format_version": artifact_format_version,
        "document_schema_version": document_schema_version,
        "index_schema_version": index_schema_version,
        "parser_schema_version": parser_schema_version,
        "source_sha256": source_sha256,
        "unit_model_version": unit_model_version,
    }
    return hashlib.sha256(canonical_json_bytes(payload)).hexdigest()


def artifact_semantic_payload(artifact: ParsedEpubArtifact) -> dict[str, Any]:
    """Return the deterministic payload addressed by ``artifact_key``.

    The key is deliberately removed from article metadata and the parse report
    so it cannot recursively participate in its own digest. Source filesystem
    paths are likewise omitted; they are rebound after a verified load.
    """

    articles = [_article_payload(article) for article in artifact.articles]
    parse_report = _parse_report_payload(artifact.parse_report)
    return {
        "artifact_format_version": artifact.artifact_format_version,
        "build_fingerprint": artifact.build_fingerprint,
        "source_sha256": artifact.source_sha256,
        "source_item_id": artifact.source_item_id,
        "parser_schema_version": artifact.parser_schema_version,
        "unit_model_version": artifact.unit_model_version,
        "index_schema_version": artifact.index_schema_version,
        "package": _package_payload(artifact.package),
        "documents": [_document_payload(document) for document in artifact.documents],
        "articles": articles,
        "parse_report": parse_report,
    }


def compute_artifact_key(artifact: ParsedEpubArtifact) -> str:
    digest = hashlib.sha256()
    for chunk in iter_artifact_semantic_payload_bytes(artifact):
        digest.update(chunk)
    return digest.hexdigest()


def artifact_envelope(artifact: ParsedEpubArtifact) -> dict[str, Any]:
    computed_key = compute_artifact_key(artifact)
    if computed_key != artifact.artifact_key:
        raise EpubArtifactCodecError(
            "artifact key does not match deterministic semantic payload"
        )
    return {
        "artifact_format_version": artifact.artifact_format_version,
        "artifact_key": artifact.artifact_key,
        "build_fingerprint": artifact.build_fingerprint,
        "source_sha256": artifact.source_sha256,
        "payload": artifact_semantic_payload(artifact),
    }


def artifact_from_envelope(
    envelope: Mapping[str, Any],
    *,
    source_path: str | Path | None = None,
) -> ParsedEpubArtifact:
    if not isinstance(envelope, Mapping):
        raise EpubArtifactCodecError("artifact envelope must be an object")
    payload = envelope.get("payload")
    if not isinstance(payload, Mapping):
        raise EpubArtifactCodecError("artifact envelope is missing its payload")

    artifact_key = _required_string(envelope, "artifact_key")
    computed_key = hashlib.sha256(canonical_json_bytes(payload)).hexdigest()
    if computed_key != artifact_key:
        raise EpubArtifactCodecError("artifact payload digest mismatch")

    artifact_format_version = _required_int(payload, "artifact_format_version")
    if artifact_format_version != _required_int(envelope, "artifact_format_version"):
        raise EpubArtifactCodecError("artifact format version header mismatch")
    build_fingerprint = _required_string(payload, "build_fingerprint")
    if build_fingerprint != _required_string(envelope, "build_fingerprint"):
        raise EpubArtifactCodecError("artifact build fingerprint header mismatch")
    source_sha256 = _required_string(payload, "source_sha256")
    if source_sha256 != _required_string(envelope, "source_sha256"):
        raise EpubArtifactCodecError("artifact source checksum header mismatch")

    raw_documents = payload.get("documents")
    raw_articles = payload.get("articles")
    raw_report = payload.get("parse_report")
    raw_package = payload.get("package")
    if not isinstance(raw_documents, list):
        raise EpubArtifactCodecError("artifact documents must be a list")
    if not isinstance(raw_articles, list):
        raise EpubArtifactCodecError("artifact articles must be a list")
    if not isinstance(raw_report, Mapping):
        raise EpubArtifactCodecError("artifact parse report must be an object")
    if not isinstance(raw_package, Mapping):
        raise EpubArtifactCodecError("artifact package must be an object")

    parse_report = dict(raw_report)
    parse_report["artifact_key"] = artifact_key
    articles = [
        artifact_article_from_payload(
            raw_article,
            artifact_key=artifact_key,
            parse_report=parse_report,
        )
        for raw_article in raw_articles
    ]

    artifact = ParsedEpubArtifact(
        artifact_format_version=artifact_format_version,
        artifact_key=artifact_key,
        build_fingerprint=build_fingerprint,
        source_sha256=source_sha256,
        source_item_id=_required_string(payload, "source_item_id"),
        parser_schema_version=_required_int(payload, "parser_schema_version"),
        unit_model_version=_required_int(payload, "unit_model_version"),
        index_schema_version=_required_int(payload, "index_schema_version"),
        package=epub_package_from_payload(raw_package, source_path=source_path),
        documents=tuple(_document_from_payload(document) for document in raw_documents),
        articles=tuple(articles),
        parse_report=parse_report,
    )
    if compute_artifact_key(artifact) != artifact_key:
        raise EpubArtifactCodecError("decoded artifact payload is not canonical")
    return artifact


def _model_payload(value: BaseModel) -> dict[str, Any]:
    # Absent new layout instructions must not change historical canonical bytes.
    excluded = {
        name
        for name in ("first_line_indent_em", "text_align")
        if isinstance(value, ContentBlock) and getattr(value, name) is None
    }
    return value.model_dump(mode="json", exclude=excluded)


def _json_value(value: Any) -> Any:
    if isinstance(value, DiskText):
        return str(value)
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, Enum):
        return value.value
    if isinstance(value, BaseModel):
        return _model_payload(value)
    if isinstance(value, Mapping):
        return {str(key): _json_value(item) for key, item in value.items()}
    if isinstance(value, Sequence) and not isinstance(value, (str, bytes, bytearray)):
        return [_json_value(item) for item in value]
    raise TypeError(f"unsupported artifact JSON value: {type(value).__name__}")


@dataclass(frozen=True)
class _CanonicalJsonSegment:
    value_factory: Callable[[], Any]
    fragment_kind: str | None = None
    fragment_ordinal: int | None = None


@dataclass(frozen=True)
class _LazyJsonObject:
    items_factory: Callable[[], Iterable[tuple[str, Any]]]


@dataclass(frozen=True)
class _LazyJsonArray:
    values_factory: Callable[[], Iterable[Any]]


class _AnchorEncodingCache:
    """Bounded, pass-local reuse of shared append-only physical anchor arrays."""

    fields = frozenset(
        {"previous_sentence_anchor_map", "previous_sentence_anchor_pairs"}
    )

    def __init__(self) -> None:
        self.values: dict[tuple[Any, int, int], bytes] = {}
        self.size = 0

    def encoded(self, value: Any) -> bytes | None:
        disk_source = isinstance(value, DiskSequence)
        if not disk_source and type(value) is not list and type(value) is not tuple:
            return None
        if (disk_source and value.sorted) or len(value) > 65536:
            return None
        # RAM arrays get bounded bulk encoding, never identity-based reuse:
        # lists and even tuples containing mutable pairs can change between uses.
        key = (value.store, value.collection, len(value)) if disk_source else None
        if key is not None and key in self.values:
            return self.values[key]
        materialized = []
        for item in value:
            if item is None or (type(item) is int and -(2**63) <= item < 2**63):
                materialized.append(item)
            elif (
                (
                    isinstance(item, (list, tuple))
                    if disk_source
                    else type(item) is list or type(item) is tuple
                )
                and len(item) == 2
                and all(type(part) is int and -(2**63) <= part < 2**63 for part in item)
            ):
                materialized.append(list(item))
            else:
                return None
        encoded = canonical_json_bytes(materialized)
        if (
            key is not None
            and len(encoded) <= 1024**2
            and self.size + len(encoded) <= 4 * 1024**2
        ):
            self.values[key] = encoded
            self.size += len(encoded)
        return encoded


def _observed_token(
    encoded: bytes,
    state: _CanonicalStreamState | None,
    *,
    fragment_kind: str | None = None,
    fragment_ordinal: int | None = None,
) -> bytes:
    if state is None:
        return encoded
    return state.observe(
        encoded,
        fragment_kind=fragment_kind,
        fragment_ordinal=fragment_ordinal,
    )


def _scalar_json_token(value):
    if value is None:
        return b"null"
    if type(value) is bool:
        return b"true" if value else b"false"
    if type(value) is int:
        return str(value).encode("utf-8")
    if type(value) is str:
        return json.encoder.encode_basestring(value).encode("utf-8")
    return json.dumps(
        value, ensure_ascii=False, separators=(",", ":"), allow_nan=False
    ).encode("utf-8")


@lru_cache(maxsize=256)
def _short_key_json_token(value: str) -> bytes:
    return _scalar_json_token(value)


def _key_json_token(value) -> bytes:
    text = str(value)
    return (
        _short_key_json_token(text)
        if type(text) is str and len(text) <= 128
        else _scalar_json_token(text)
    )


def _iter_canonical_json_tokens(
    value: Any,
    *,
    state: _CanonicalStreamState | None = None,
    _anchor_cache: _AnchorEncodingCache | None = None,
) -> Iterator[bytes]:
    if isinstance(value, _CanonicalJsonSegment):
        offset = state.position if state else 0
        if state is not None and state.boundary_callback and value.fragment_kind:
            state.boundary_callback(
                EpubArtifactFragmentBoundary(
                    value.fragment_kind,
                    value.fragment_ordinal,
                    offset,
                    True,
                )
            )
        digest = hashlib.sha256()
        for token in _iter_canonical_json_tokens(
            value.value_factory(), state=state, _anchor_cache=_anchor_cache
        ):
            if state is not None and value.fragment_kind is not None:
                digest.update(token)
            yield token
        if state is not None and value.fragment_kind is not None:
            state.fragments.append(
                EpubArtifactJsonFragmentLayout(
                    kind=value.fragment_kind,
                    ordinal=value.fragment_ordinal,
                    offset=offset,
                    length=state.position - offset,
                    sha256=digest.hexdigest(),
                )
            )
            if state.boundary_callback:
                state.boundary_callback(
                    EpubArtifactFragmentBoundary(
                        value.fragment_kind,
                        value.fragment_ordinal,
                        state.position,
                        False,
                    )
                )
        return
    if isinstance(value, DiskText):
        yield _observed_token(b'"', state)
        for part in value.parts():
            yield _observed_token(canonical_json_bytes(part)[1:-1], state)
        yield _observed_token(b'"', state)
        return
    if isinstance(value, RichBlock):
        yield _observed_token(canonical_json_bytes(_rich_block_payload(value)), state)
        return
    if isinstance(
        value,
        (
            RichEvent,
            RichSentenceSpan,
            SourceDisposition,
            SourceTextRange,
            CssPropertyDisposition,
        ),
    ):
        yield _observed_token(
            canonical_json_bytes(
                {field.name: getattr(value, field.name) for field in fields(value)}
            ),
            state,
        )
        return
    if isinstance(value, (RichDocument, RichInlineSpan)):
        yield from _iter_canonical_json_tokens(
            _LazyJsonObject(
                lambda: (
                    (field.name, getattr(value, field.name)) for field in fields(value)
                )
            ),
            state=state,
            _anchor_cache=_anchor_cache,
        )
        return
    if isinstance(value, Enum):
        yield from _iter_canonical_json_tokens(
            value.value, state=state, _anchor_cache=_anchor_cache
        )
        return
    if value is None or isinstance(value, (bool, int, float, str)):
        yield _observed_token(
            _scalar_json_token(value),
            state,
        )
        return
    if isinstance(value, BaseModel):
        yield _observed_token(canonical_json_bytes(_model_payload(value)), state)
        return
    if isinstance(value, _LazyJsonObject):
        items = sorted(value.items_factory(), key=lambda item: item[0])
        yield _observed_token(b"{", state)
        for index, (key, item) in enumerate(items):
            if index:
                yield _observed_token(b",", state)
            yield _observed_token(
                _key_json_token(key),
                state,
            )
            yield _observed_token(b":", state)
            encoded = (
                _anchor_cache.encoded(item)
                if _anchor_cache is not None and key in _anchor_cache.fields
                else None
            )
            if encoded is not None:
                yield _observed_token(encoded, state)
            else:
                yield from _iter_canonical_json_tokens(
                    item, state=state, _anchor_cache=_anchor_cache
                )
        yield _observed_token(b"}", state)
        return
    if isinstance(value, Mapping):
        yield from _iter_canonical_json_tokens(
            _LazyJsonObject(lambda: ((str(key), item) for key, item in value.items())),
            state=state,
            _anchor_cache=_anchor_cache,
        )
        return
    if isinstance(value, _LazyJsonArray):
        values = value.values_factory()
    elif isinstance(value, Sequence) and not isinstance(value, (str, bytes, bytearray)):
        values = iter(value)
    else:
        raise TypeError(f"unsupported artifact JSON value: {type(value).__name__}")

    yield _observed_token(b"[", state)
    for index, item in enumerate(values):
        if index:
            yield _observed_token(b",", state)
        yield from _iter_canonical_json_tokens(
            item, state=state, _anchor_cache=_anchor_cache
        )
    yield _observed_token(b"]", state)


def _coalesce_byte_chunks(
    chunks: Iterable[bytes],
    *,
    chunk_size: int = 64 * 1024,
) -> Iterator[bytes]:
    if chunk_size <= 0:
        raise ValueError("chunk_size must be positive")
    pending = bytearray()
    for chunk in chunks:
        if len(chunk) >= chunk_size:
            if pending:
                yield bytes(pending)
                pending.clear()
            yield chunk
            continue
        if len(pending) + len(chunk) > chunk_size:
            yield bytes(pending)
            pending.clear()
        pending.extend(chunk)
    if pending:
        yield bytes(pending)


def iter_canonical_json_bytes(
    value: Any,
    *,
    chunk_size: int = 64 * 1024,
) -> Iterator[bytes]:
    """Encode canonical JSON without constructing one whole payload byte string."""

    return _coalesce_byte_chunks(
        _iter_canonical_json_tokens(value, _anchor_cache=_AnchorEncodingCache()),
        chunk_size=chunk_size,
    )


def _artifact_semantic_stream_value(artifact: ParsedEpubArtifact) -> _LazyJsonObject:
    return _LazyJsonObject(
        lambda: (
            ("artifact_format_version", artifact.artifact_format_version),
            ("build_fingerprint", artifact.build_fingerprint),
            ("source_sha256", artifact.source_sha256),
            ("source_item_id", artifact.source_item_id),
            ("parser_schema_version", artifact.parser_schema_version),
            ("unit_model_version", artifact.unit_model_version),
            ("index_schema_version", artifact.index_schema_version),
            (
                "package",
                _CanonicalJsonSegment(
                    lambda: _package_payload(artifact.package),
                    fragment_kind="package",
                ),
            ),
            (
                "documents",
                _LazyJsonArray(lambda: (document for document in artifact.documents)),
            ),
            (
                "articles",
                _LazyJsonArray(
                    lambda: (
                        _CanonicalJsonSegment(
                            lambda article=article: _LazyJsonObject(
                                lambda: (
                                    (str(key), value)
                                    for key, value in article.items()
                                    if key not in {"artifact_key", "parse_report"}
                                )
                            ),
                            fragment_kind="article",
                            fragment_ordinal=ordinal,
                        )
                        for ordinal, article in enumerate(artifact.articles)
                    )
                ),
            ),
            (
                "parse_report",
                _CanonicalJsonSegment(
                    lambda: _parse_report_payload(artifact.parse_report),
                    fragment_kind="parse_report",
                ),
            ),
        )
    )


def iter_artifact_semantic_payload_bytes(
    artifact: ParsedEpubArtifact,
    *,
    _state: _CanonicalStreamState | None = None,
) -> Iterator[bytes]:
    """Stream the exact canonical payload addressed by ``artifact_key``."""

    return _coalesce_byte_chunks(
        _iter_canonical_json_tokens(
            _artifact_semantic_stream_value(artifact),
            state=_state,
            _anchor_cache=_AnchorEncodingCache(),
        )
    )


def iter_artifact_envelope_bytes(
    artifact: ParsedEpubArtifact,
    *,
    layout_callback: Callable[[EpubArtifactEnvelopeLayout], None] | None = None,
    fragment_boundary_callback: Callable[[EpubArtifactFragmentBoundary], None]
    | None = None,
) -> Iterator[bytes]:
    """Stream and validate one canonical envelope in the same bounded pass.

    A boundary is announced before any output chunk containing bytes beyond it.
    Buffered chunks may cross several boundaries: consumers split by byte offset,
    never by generator chunk shape. This permits independent gzip members without
    buffering a chapter or writing a second canonical representation first.
    """

    def envelope_chunks() -> Iterator[bytes]:
        state = (
            _CanonicalStreamState(fragment_boundary_callback)
            if layout_callback is not None or fragment_boundary_callback is not None
            else None
        )

        def token(encoded: bytes) -> bytes:
            return _observed_token(encoded, state)

        yield token(b'{"artifact_format_version":')
        yield token(canonical_json_bytes(artifact.artifact_format_version))
        yield token(b',"artifact_key":')
        yield token(canonical_json_bytes(artifact.artifact_key))
        yield token(b',"build_fingerprint":')
        yield token(canonical_json_bytes(artifact.build_fingerprint))
        yield token(b',"payload":')

        semantic_digest = hashlib.sha256()
        for chunk in iter_artifact_semantic_payload_bytes(artifact, _state=state):
            semantic_digest.update(chunk)
            yield chunk
        if semantic_digest.hexdigest() != artifact.artifact_key:
            raise EpubArtifactCodecError(
                "artifact key does not match deterministic semantic payload"
            )

        yield token(b',"source_sha256":')
        yield token(canonical_json_bytes(artifact.source_sha256))
        yield token(b"}")
        if state is not None and layout_callback is not None:
            layout_callback(state.finish())

    return _coalesce_byte_chunks(envelope_chunks())


def artifact_article_from_payload(
    payload: Any,
    *,
    artifact_key: str,
    parse_report: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Decode one standalone canonical article fragment."""

    if not isinstance(payload, Mapping):
        raise EpubArtifactCodecError("artifact article must be an object")
    article = dict(payload)
    blocks = article.get("blocks") or []
    if not isinstance(blocks, list):
        raise EpubArtifactCodecError("artifact article blocks must be a list")
    article["blocks"] = tuple(ContentBlock.model_validate(block) for block in blocks)
    article["artifact_key"] = artifact_key
    if parse_report is not None:
        article["parse_report"] = parse_report
    return article


def epub_package_from_payload(
    payload: Mapping[str, Any],
    *,
    source_path: str | Path | None = None,
) -> EpubPackage:
    """Decode one standalone canonical package fragment."""

    return _package_from_payload(payload, source_path=source_path)


def _article_payload(article: Mapping[str, Any]) -> dict[str, Any]:
    # Filter whole-book diagnostics BEFORE recursively converting values. A
    # report copied for every unit otherwise makes serialization quadratic.
    return {
        str(key): _json_value(value)
        for key, value in article.items()
        if key not in {"artifact_key", "parse_report"}
    }


def _parse_report_payload(report: Mapping[str, Any]) -> dict[str, Any]:
    return {
        str(key): _json_value(value)
        for key, value in report.items()
        if key != "artifact_key"
    }


def _package_payload(package: EpubPackage) -> dict[str, Any]:
    return {
        "opf_path": package.opf_path,
        "opf_dir": package.opf_dir,
        "title": package.title,
        "layout": package.layout,
        "cover_resource_id": package.cover_resource_id,
        "manifest": [
            {
                "item_id": resource.item_id,
                "href": resource.href,
                "normalized_path": resource.normalized_path,
                "media_type": resource.media_type,
                "properties": list(resource.properties),
            }
            for _item_id, resource in sorted(package.manifest.items())
        ],
        "spine": [
            {
                "item_id": item.item_id,
                "href": item.href,
                "normalized_path": item.normalized_path,
                "media_type": item.media_type,
                "linear": item.linear,
            }
            for item in package.spine
        ],
        "toc": [_toc_payload(item) for item in package.toc],
    }


def _package_from_payload(
    payload: Mapping[str, Any],
    *,
    source_path: str | Path | None,
) -> EpubPackage:
    raw_manifest = payload.get("manifest")
    raw_spine = payload.get("spine")
    raw_toc = payload.get("toc")
    if not isinstance(raw_manifest, list):
        raise EpubArtifactCodecError("artifact package manifest must be a list")
    if not isinstance(raw_spine, list):
        raise EpubArtifactCodecError("artifact package spine must be a list")
    if not isinstance(raw_toc, list):
        raise EpubArtifactCodecError("artifact package toc must be a list")

    resources = [
        EpubManifestResource(
            item_id=_required_string(item, "item_id"),
            href=_required_string(item, "href"),
            normalized_path=_required_string(item, "normalized_path"),
            media_type=_optional_string(item.get("media_type")),
            properties=tuple(_string_list(item.get("properties"))),
        )
        for item in raw_manifest
        if isinstance(item, Mapping)
    ]
    if len(resources) != len(raw_manifest):
        raise EpubArtifactCodecError(
            "artifact package manifest entry must be an object"
        )
    manifest = {resource.item_id: resource for resource in resources}
    resources_by_path = {resource.normalized_path: resource for resource in resources}
    spine = [
        EpubSpineItem(
            item_id=_required_string(item, "item_id"),
            href=_required_string(item, "href"),
            normalized_path=_required_string(item, "normalized_path"),
            media_type=_optional_string(item.get("media_type")),
            linear=bool(item.get("linear", True)),
        )
        for item in raw_spine
        if isinstance(item, Mapping)
    ]
    if len(spine) != len(raw_spine):
        raise EpubArtifactCodecError("artifact package spine entry must be an object")
    toc = [_toc_from_payload(item) for item in raw_toc if isinstance(item, Mapping)]
    if len(toc) != len(raw_toc):
        raise EpubArtifactCodecError("artifact package toc entry must be an object")
    return EpubPackage(
        epub_path=str(source_path or ""),
        opf_path=_required_string(payload, "opf_path"),
        opf_dir=_required_string(payload, "opf_dir", allow_empty=True),
        title=_optional_string(payload.get("title")),
        layout=_optional_string(payload.get("layout")),
        manifest=manifest,
        resources_by_path=resources_by_path,
        spine=spine,
        cover_resource_id=_optional_string(payload.get("cover_resource_id")),
        toc=toc,
    )


def _toc_payload(item: EpubTocItem) -> dict[str, Any]:
    return {
        "id": item.id,
        "title": item.title,
        "href": item.href,
        "children": [_toc_payload(child) for child in item.children],
    }


def _toc_from_payload(payload: Mapping[str, Any]) -> EpubTocItem:
    children = payload.get("children")
    if not isinstance(children, list):
        raise EpubArtifactCodecError("artifact toc children must be a list")
    parsed_children = [
        _toc_from_payload(child) for child in children if isinstance(child, Mapping)
    ]
    if len(parsed_children) != len(children):
        raise EpubArtifactCodecError("artifact toc child must be an object")
    return EpubTocItem(
        id=_required_string(payload, "id"),
        title=_required_string(payload, "title"),
        href=_optional_string(payload.get("href")),
        children=tuple(parsed_children),
    )


def _document_payload(document: RichDocument) -> dict[str, Any]:
    return {
        "document_path": document.document_path,
        "spine_index": document.spine_index,
        "linear": document.linear,
        "parser_mode": document.parser_mode,
        "status": document.status,
        "title": document.title,
        "text": str(document.text),
        "blocks": [_rich_block_payload(block) for block in document.blocks],
        "events": [
            {
                "order": event.order,
                "kind": event.kind,
                "source_path": event.source_path,
                "semantic": event.semantic,
                "text_start": event.text_start,
                "text_end": event.text_end,
                "resource": event.resource,
            }
            for event in document.events
        ],
        "dispositions": [
            {
                "source_path": disposition.source_path,
                "tag": disposition.tag,
                "disposition": disposition.disposition,
                "reason": disposition.reason,
                "text_length": disposition.text_length,
            }
            for disposition in document.dispositions
        ],
        "semantic_counts": dict(document.semantic_counts),
        "resources": list(document.resources),
        "css_property_dispositions": [
            {
                "category": disposition.category,
                "property_name": disposition.property_name,
                "declaration_count": disposition.declaration_count,
                "matched_element_count": disposition.matched_element_count,
            }
            for disposition in document.css_property_dispositions
        ],
        "warnings": list(document.warnings),
        "error": document.error,
        "previous_unit_model_version": document.previous_unit_model_version,
        "previous_sentence_count": document.previous_sentence_count,
        "previous_sentence_anchor_pairs": [
            [old_index, new_index]
            for old_index, new_index in document.previous_sentence_anchor_pairs
        ],
    }


def _document_from_payload(payload: Any) -> RichDocument:
    if not isinstance(payload, Mapping):
        raise EpubArtifactCodecError("artifact document must be an object")
    raw_blocks = payload.get("blocks")
    raw_events = payload.get("events")
    raw_dispositions = payload.get("dispositions")
    raw_css_dispositions = payload.get("css_property_dispositions")
    semantic_counts = payload.get("semantic_counts")
    if not isinstance(raw_blocks, list):
        raise EpubArtifactCodecError("artifact document blocks must be a list")
    if not isinstance(raw_events, list):
        raise EpubArtifactCodecError("artifact document events must be a list")
    if not isinstance(raw_dispositions, list):
        raise EpubArtifactCodecError("artifact document dispositions must be a list")
    if not isinstance(raw_css_dispositions, list):
        raise EpubArtifactCodecError(
            "artifact document CSS dispositions must be a list"
        )
    if not isinstance(semantic_counts, Mapping):
        raise EpubArtifactCodecError("artifact semantic counts must be an object")

    pairs = payload.get("previous_sentence_anchor_pairs") or []
    if not isinstance(pairs, list):
        raise EpubArtifactCodecError("artifact sentence anchor pairs must be a list")
    return RichDocument(
        document_path=_required_string(payload, "document_path"),
        spine_index=_required_int(payload, "spine_index"),
        linear=bool(payload.get("linear")),
        parser_mode=_required_string(payload, "parser_mode"),
        status=_required_string(payload, "status"),
        title=_optional_string(payload.get("title")),
        text=_required_string(payload, "text", allow_empty=True),
        blocks=tuple(_rich_block_from_payload(block) for block in raw_blocks),
        events=tuple(_event_from_payload(event) for event in raw_events),
        dispositions=tuple(
            _disposition_from_payload(disposition) for disposition in raw_dispositions
        ),
        semantic_counts={
            str(key): int(value) for key, value in semantic_counts.items()
        },
        resources=tuple(_string_list(payload.get("resources"))),
        css_property_dispositions=tuple(
            _css_property_disposition_from_payload(item)
            for item in raw_css_dispositions
        ),
        warnings=tuple(_string_list(payload.get("warnings"))),
        error=_optional_string(payload.get("error")),
        previous_unit_model_version=_optional_int(
            payload.get("previous_unit_model_version")
        ),
        previous_sentence_count=int(payload.get("previous_sentence_count") or 0),
        previous_sentence_anchor_pairs=tuple(_integer_pair(pair) for pair in pairs),
    )


def _rich_block_payload(block: RichBlock) -> dict[str, Any]:
    payload = {
        "kind": block.kind,
        "text": block.text,
        "source_path": block.source_path,
        "source_range": {
            "document": block.source_range.document,
            "start": block.source_range.start,
            "end": block.source_range.end,
        },
        "inline_spans": [
            {
                "kind": span.kind,
                "start": span.start,
                "end": span.end,
                "attributes": dict(span.attributes),
            }
            for span in block.inline_spans
        ],
        "sentence_spans": [
            {"start": span.start, "end": span.end} for span in block.sentence_spans
        ],
        "heading_level": block.heading_level,
        "source_fragment": block.source_fragment,
        "resource": block.resource,
        "alt": block.alt,
        "caption": block.caption,
        "list_kind": block.list_kind,
        "list_level": block.list_level,
        "list_index": block.list_index,
        "semantic_role": block.semantic_role,
        "white_space": block.white_space,
    }
    if block.first_line_indent_em is not None:
        payload["first_line_indent_em"] = block.first_line_indent_em
    if block.text_align is not None:
        payload["text_align"] = block.text_align
    return payload


def _rich_block_from_payload(payload: Any) -> RichBlock:
    if not isinstance(payload, Mapping):
        raise EpubArtifactCodecError("artifact rich block must be an object")
    source_range = payload.get("source_range")
    inline_spans = payload.get("inline_spans")
    sentence_spans = payload.get("sentence_spans")
    if not isinstance(source_range, Mapping):
        raise EpubArtifactCodecError(
            "artifact rich block source range must be an object"
        )
    if not isinstance(inline_spans, list) or not isinstance(sentence_spans, list):
        raise EpubArtifactCodecError("artifact rich block spans must be lists")
    return RichBlock(
        kind=_required_string(payload, "kind"),
        text=_required_string(payload, "text", allow_empty=True),
        source_path=_required_string(payload, "source_path"),
        source_range=SourceTextRange(
            document=_required_string(source_range, "document"),
            start=_required_int(source_range, "start"),
            end=_required_int(source_range, "end"),
        ),
        inline_spans=tuple(_inline_span_from_payload(span) for span in inline_spans),
        sentence_spans=tuple(
            _sentence_span_from_payload(span) for span in sentence_spans
        ),
        heading_level=_optional_int(payload.get("heading_level")),
        source_fragment=_optional_string(payload.get("source_fragment")),
        resource=_optional_string(payload.get("resource")),
        alt=_optional_string(payload.get("alt")),
        caption=_optional_string(payload.get("caption")),
        list_kind=_optional_string(payload.get("list_kind")),
        list_level=_optional_int(payload.get("list_level")),
        list_index=_optional_int(payload.get("list_index")),
        semantic_role=_optional_string(payload.get("semantic_role")),
        white_space=_required_string(payload, "white_space"),
        first_line_indent_em=_optional_layout_number(
            payload.get("first_line_indent_em")
        ),
        text_align=_optional_string(payload.get("text_align")),
    )


def _inline_span_from_payload(payload: Any) -> RichInlineSpan:
    if not isinstance(payload, Mapping):
        raise EpubArtifactCodecError("artifact inline span must be an object")
    attributes = payload.get("attributes")
    if not isinstance(attributes, Mapping):
        raise EpubArtifactCodecError(
            "artifact inline span attributes must be an object"
        )
    return RichInlineSpan(
        kind=_required_string(payload, "kind"),
        start=_required_int(payload, "start"),
        end=_required_int(payload, "end"),
        attributes={str(key): str(value) for key, value in attributes.items()},
    )


def _sentence_span_from_payload(payload: Any) -> RichSentenceSpan:
    if not isinstance(payload, Mapping):
        raise EpubArtifactCodecError("artifact sentence span must be an object")
    return RichSentenceSpan(
        start=_required_int(payload, "start"),
        end=_required_int(payload, "end"),
    )


def _event_from_payload(payload: Any) -> RichEvent:
    if not isinstance(payload, Mapping):
        raise EpubArtifactCodecError("artifact event must be an object")
    return RichEvent(
        order=_required_int(payload, "order"),
        kind=_required_string(payload, "kind"),
        source_path=_required_string(payload, "source_path"),
        semantic=_optional_string(payload.get("semantic")),
        text_start=_optional_int(payload.get("text_start")),
        text_end=_optional_int(payload.get("text_end")),
        resource=_optional_string(payload.get("resource")),
    )


def _disposition_from_payload(payload: Any) -> SourceDisposition:
    if not isinstance(payload, Mapping):
        raise EpubArtifactCodecError("artifact disposition must be an object")
    return SourceDisposition(
        source_path=_required_string(payload, "source_path"),
        tag=_required_string(payload, "tag"),
        disposition=_required_string(payload, "disposition"),
        reason=_optional_string(payload.get("reason")),
        text_length=int(payload.get("text_length") or 0),
    )


def _css_property_disposition_from_payload(
    payload: Any,
) -> CssPropertyDisposition:
    if not isinstance(payload, Mapping):
        raise EpubArtifactCodecError(
            "artifact CSS property disposition must be an object"
        )
    return CssPropertyDisposition(
        category=_required_string(payload, "category"),
        property_name=_required_string(payload, "property_name"),
        declaration_count=_required_int(payload, "declaration_count"),
        matched_element_count=_required_int(payload, "matched_element_count"),
    )


def _required_string(
    payload: Mapping[str, Any], key: str, *, allow_empty: bool = False
) -> str:
    value = payload.get(key)
    if not isinstance(value, str) or (not allow_empty and not value):
        raise EpubArtifactCodecError(f"artifact field {key!r} must be a string")
    return value


def _optional_string(value: Any) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise EpubArtifactCodecError("artifact optional string has invalid type")
    return value


def _required_int(payload: Mapping[str, Any], key: str) -> int:
    value = payload.get(key)
    if isinstance(value, bool) or not isinstance(value, int):
        raise EpubArtifactCodecError(f"artifact field {key!r} must be an integer")
    return value


def _optional_int(value: Any) -> int | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int):
        raise EpubArtifactCodecError("artifact optional integer has invalid type")
    return value


def _optional_layout_number(value: Any) -> float | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise EpubArtifactCodecError("artifact layout number has invalid type")
    return value


def _string_list(value: Any) -> list[str]:
    if not isinstance(value, list):
        raise EpubArtifactCodecError("artifact field must be a string list")
    if not all(isinstance(item, str) for item in value):
        raise EpubArtifactCodecError("artifact field must be a string list")
    return list(value)


def _integer_pair(value: Any) -> tuple[int, int]:
    if (
        not isinstance(value, list)
        or len(value) != 2
        or any(isinstance(item, bool) or not isinstance(item, int) for item in value)
    ):
        raise EpubArtifactCodecError("artifact anchor pair must contain two integers")
    return int(value[0]), int(value[1])
