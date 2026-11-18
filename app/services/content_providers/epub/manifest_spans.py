"""Validate immutable EPUB delivery context without loading all descriptors.

Canonical syntax belongs to the caller-owned fragment index. Titles/paths in
navigation descriptors remain spans; bounded per-image/control records still
use the authoritative Pydantic models. This is preparation, not HTTP admission.
"""

from contextlib import closing
from dataclasses import dataclass
import json

from pydantic import ValidationError

from app.services.content_providers.epub.artifact_codec import EpubArtifactCodecError
from app.services.content_providers.epub.delivery_manifest import (
    ARTICLE_DESCRIPTOR_FIELDS,
    EpubDeliveryManifest,
    EpubImageResource,
)
from app.services.content_providers.epub.fragment_index import (
    CanonicalFragmentIndex,
    JsonSpan,
)


def _invalid():
    return EpubArtifactCodecError("invalid managed EPUB projection context")


def _bounded_json(index, span, maximum):
    if span.size > maximum:
        raise _invalid()
    try:
        return json.loads(b"".join(index.raw_chunks(span)))
    except (ValueError, RecursionError):
        raise _invalid() from None


def _known_fields(index, span, names):
    if span.kind != "object":
        raise _invalid()
    fields = {
        name: value for name in names if (value := index.field(span, name)) is not None
    }
    if len(fields) != index.child_count(span):
        raise _invalid()
    return fields


@dataclass(frozen=True)
class ManifestSpans:
    artifact_key: str
    source_item_id: str
    opf_dir: str
    articles: JsonSpan
    article_count: int
    images: JsonSpan


def validate_manifest(index: CanonicalFragmentIndex) -> ManifestSpans:
    """Preserve EpubDeliveryManifest's strict schema and whole-context checks.

    The existing 10,000-image limit bounds the duplicate-key set. A valid image
    record fits within 1 MiB: its path has at most 65,535 characters, its key is
    the fixed path hash, and remaining fields are constrained scalars. This is
    not a new limit on unconstrained descriptor titles or canonical chapter data.
    """
    try:
        fields = _known_fields(index, index.root, EpubDeliveryManifest.model_fields)
        arrays = {}
        for name in ("articles", "images"):
            value = fields.pop(name, None)
            if (
                value is None
                or value.kind != "array"
                or index.child_count(value) > 10000
            ):
                raise _invalid()
            arrays[name] = value
        headers = {
            name: _bounded_json(index, value, 512 * 1024)
            for name, value in fields.items()
        }
        cover_key = headers.pop("cover_key", None)
        if cover_key is not None and not isinstance(cover_key, str):
            raise _invalid()
        # Whole-image cross-reference validation is performed below against the
        # streamed image set; all other defaults/strict scalar checks stay here.
        header = EpubDeliveryManifest.model_validate(
            {**headers, "articles": (), "images": (), "cover_key": None}
        )
        keys = set()
        for image in index.children(arrays["images"]):
            value = EpubImageResource.model_validate(
                _bounded_json(index, image, 1024 * 1024)
            )
            if value.key in keys:
                raise _invalid()
            keys.add(value.key)
        if cover_key is not None and cover_key not in keys:
            raise _invalid()
        for article in index.children(arrays["articles"]):
            descriptor = _known_fields(index, article, ARTICLE_DESCRIPTOR_FIELDS)
            for name, value in descriptor.items():
                if name == "unit_model_version":
                    version = _bounded_json(index, value, 16 * 1024)
                    if type(version) is not int or version < 1:
                        raise _invalid()
                elif value.kind != "string":
                    raise _invalid()
        return ManifestSpans(
            header.artifact_key,
            header.source_item_id,
            header.opf_dir,
            arrays["articles"],
            index.child_count(arrays["articles"]),
            arrays["images"],
        )
    except ValidationError:
        raise _invalid() from None


def _equal_tokens(left_index, left, right_index, right):
    if left.kind != right.kind or left.size != right.size:
        return False
    # Short reads may split the same byte stream differently. Retain at most
    # one bounded chunk per side, comparing aligned windows rather than chunks.
    with (
        closing(left_index.raw_chunks(left)) as left_chunks,
        closing(right_index.raw_chunks(right)) as right_chunks,
    ):
        a = b = memoryview(b"")
        remaining = left.size
        while remaining:
            if not a:
                a = memoryview(next(left_chunks))
            if not b:
                b = memoryview(next(right_chunks))
            size = min(len(a), len(b))
            if a[:size] != b[:size]:
                return False
            a, b = a[size:], b[size:]
            remaining -= size
    return True


def bind_article_descriptor(
    directory: CanonicalFragmentIndex,
    manifest: ManifestSpans,
    article: CanonicalFragmentIndex,
    *,
    chapter_index: int,
    artifact_key: str,
) -> JsonSpan:
    """Check the selected chapter against its complete navigation descriptor.

    Match article_descriptor's omitted-null/default-version policy and Python
    numeric equality, without assembling a giant title/path. The complete
    manifest must have passed validate_manifest in this same owned context.
    """
    if manifest.artifact_key != artifact_key or article.root.kind != "object":
        raise _invalid()
    expected = directory.child_at(manifest.articles, chapter_index)
    if expected is None:
        raise _invalid()
    version = directory.field(expected, "unit_model_version")
    if version is None:
        # The ordinary managed projector also requires expected[unit_model_version].
        raise _invalid()
    expected_version = _bounded_json(directory, version, 16 * 1024)
    for name in ARTICLE_DESCRIPTOR_FIELDS:
        actual = article.field(article.root, name)
        wanted = directory.field(expected, name)
        if name == "unit_model_version":
            if actual is not None and actual.kind != "null":
                if _bounded_json(article, actual, 16 * 1024) != expected_version:
                    raise _invalid()
        elif name == "title":
            # A valid final ContentBundle always requires an actual string title.
            if actual is None or wanted is None or actual.kind != "string":
                raise _invalid()
            if not _equal_tokens(article, actual, directory, wanted):
                raise _invalid()
        elif actual is None or actual.kind == "null":
            if wanted is not None:
                raise _invalid()
        elif wanted is None or not _equal_tokens(article, actual, directory, wanted):
            raise _invalid()
    return expected
