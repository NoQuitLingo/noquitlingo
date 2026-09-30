"""Bounded, pure chapter/context projection for the optional delivery lane.

This is not admission, a content cache, a byte reader or an HTTP response owner.
Callers must verify the exact immutable resources and reserve working memory
before entering a blocking worker. Refusal selects the existing authorized server
reader; it never changes supported book limits or makes corruption repairable.
"""

from dataclasses import dataclass
import hashlib
from io import StringIO
import json
import math

from pydantic import ValidationError

from app.models.content.content_schemas import ContentBlock
from app.models.content.epub_core_context_schemas import EpubCoreContextV1
from app.services.content.core.bundle_projection import build_core_bundle_payload
from app.services.content.core.canonical_json_stream import (
    CanonicalJsonReader,
    canonical_json_bytes,
)
from app.services.content.core.reading_cache_projection import project_reading_core
from app.services.content_providers.epub.artifact_codec import (
    EpubArtifactCodecError,
    artifact_article_from_payload,
    epub_package_from_payload,
)
from app.services.content_providers.epub.delivery_manifest import (
    EpubDeliveryManifest,
    article_descriptor,
)
from app.services.content_providers.epub.image_projection import (
    project_image_alias_urls,
)
from app.services.content_providers.epub.toc_metadata import project_epub_toc

MAX_INPUT_BYTES = 1024 * 1024
MAX_CONTEXT_BYTES = 256 * 1024
MAX_CORE_BYTES = 4 * 1024 * 1024
MAX_DEPTH = 32
MAX_TOKENS = 32768
_MAX_SAFE_NUMBER = 2**53 - 1


class EpubCoreProjectionError(ValueError):
    """Finite internal distinction; never echo book text or raw model failures."""

    def __init__(self, *, profile: bool = False):
        self.profile = profile
        self.code = (
            "content.delivery.profile_unqualified"
            if profile
            else "content.resource.integrity.failed"
        )
        super().__init__(self.code)


@dataclass(frozen=True)
class EpubCoreContextBytes:
    body: bytes
    sha256: str


def _invalid():
    return EpubCoreProjectionError()


def _profile():
    return EpubCoreProjectionError(profile=True)


def bounded_canonical_json(encoded: bytes, *, maximum: int = MAX_INPUT_BYTES):
    """Preflight canonical grammar, depth and tokens BEFORE Python hydration.

    A token is each value/container plus each object key; closing punctuation
    does not count. Root containers have depth one. A profile refusal on size or
    structure makes no claim to have validated the unread suffix. The full server
    reader still validates it. Canonical spelling, order, escaping and number
    syntax remain owned by the existing canonical reader, not a second JSON codec.
    """
    if type(encoded) is not bytes or type(maximum) is not int:
        raise _invalid()
    if not 0 < maximum <= MAX_INPUT_BYTES:
        raise _invalid()
    if len(encoded) > maximum:
        raise _profile()
    try:
        text = encoded.decode("utf-8")
    except UnicodeError:
        raise _invalid() from None
    tokens = 0

    def token():
        nonlocal tokens
        tokens += 1
        if tokens > MAX_TOKENS:
            raise _profile()

    with StringIO(text) as stream:
        reader = CanonicalJsonReader(stream, invalid=_invalid)

        def value(depth):
            token()
            char = reader.peek()
            if char == '"':
                for _ in reader.string_chunks():
                    pass
            elif char in ("{", "["):
                depth += 1
                if depth > MAX_DEPTH:
                    raise _profile()
                reader.expect(char)
                end = "}" if char == "{" else "]"
                previous = None
                if reader.peek() != end:
                    while True:
                        if char == "{":
                            token()
                            key = "".join(reader.string_chunks())
                            if previous is not None and key <= previous:
                                raise _invalid()
                            previous = key
                            reader.expect(":")
                        value(depth)
                        if reader.peek() == end:
                            break
                        reader.expect(",")
                reader.expect(end)
            elif char in ("t", "f", "n"):
                reader.expect({"t": "true", "f": "false", "n": "null"}[char])
            elif char and char in "-0123456789":
                raw = reader.number()
                if raw is None:
                    raise _profile()
                number = json.loads(raw)
                if not math.isfinite(number) or abs(number) > _MAX_SAFE_NUMBER:
                    raise _profile()
            else:
                raise _invalid()

        try:
            value(0)
            if reader.peek():
                raise _invalid()
            return json.loads(text)
        except (UnicodeError, RecursionError, OverflowError):
            raise _invalid() from None
        finally:
            # Break the recursive closure and its final scanner chunk even when
            # cyclic GC is paused. Work/response owners retire failure frames.
            value = None
            reader.buffer = ""


def _context(encoded: bytes) -> EpubCoreContextV1:
    bounded_canonical_json(encoded, maximum=MAX_CONTEXT_BYTES)
    try:
        return EpubCoreContextV1.model_validate_json(encoded)
    except ValidationError:
        raise _invalid() from None


def prepare_core_context(
    directory_bytes: bytes,
    package_bytes: bytes,
    *,
    artifact_key: str,
    item_id: int,
) -> EpubCoreContextBytes:
    """Prepare reusable navigation/image context without reading any chapter.

    Its cache owner must additionally bind deployment, publication and exact
    directory/package descriptors. This digest describes actual completed bytes,
    not authorization or a descriptor fingerprint. Filename/account/alias are
    deliberately not part of this immutable, chapter-independent context.
    """
    if len(directory_bytes) + len(package_bytes) > MAX_INPUT_BYTES:
        raise _profile()
    bounded_canonical_json(directory_bytes)
    package_payload = bounded_canonical_json(package_bytes)
    if not isinstance(package_payload, dict):
        raise _invalid()
    try:
        directory = EpubDeliveryManifest.model_validate_json(directory_bytes)
        if directory.artifact_key != artifact_key or not directory.articles:
            raise _invalid()
        package = epub_package_from_payload(package_payload)
        toc = project_epub_toc(
            package, directory.articles, source_item_id=directory.source_item_id
        )
        context = EpubCoreContextV1(
            artifact_key=artifact_key,
            item_id=item_id,
            source_item_id=directory.source_item_id,
            articles=directory.articles,
            toc=tuple(toc),
            image_aliases=project_image_alias_urls(directory, item_id=item_id),
        )
        body = canonical_json_bytes(context.model_dump(mode="json"))
        # Projection can expand paths/anchors; separately bound completed context.
        bounded_canonical_json(body, maximum=MAX_CONTEXT_BYTES)
        return EpubCoreContextBytes(body, hashlib.sha256(body).hexdigest())
    except (ValidationError, EpubArtifactCodecError, KeyError, TypeError, IndexError):
        raise _invalid() from None


def project_context_core(
    context_bytes: bytes,
    article_bytes: bytes,
    *,
    artifact_key: str,
    item_id: int,
    filename: str,
    chapter_index: int,
    source_id: str,
    requested_source_id: str,
    classification_sentence_count: int,
    include_sentences: bool,
) -> bytes:
    """Reference projection for the strict portable edge profile only.

    Existing ordinary/large readers remain the authority for unqualified values.
    Uses the very same Python bundle/model owner; the Worker must prove parsed
    JSON parity, not identical serialization or interchangeable body validators.
    """
    from app.services.content_providers.epub.core_projection import project_epub_bundle

    context = _context(context_bytes)
    payload = bounded_canonical_json(article_bytes)
    if (
        context.artifact_key != artifact_key
        or context.item_id != item_id
        or type(chapter_index) is not int
        or not 0 <= chapter_index < len(context.articles)
        or type(classification_sentence_count) is not int
        or not 0 <= classification_sentence_count <= _MAX_SAFE_NUMBER
        or type(include_sentences) is not bool
        or not isinstance(payload, dict)
    ):
        raise _invalid()
    for control in (filename, source_id, requested_source_id):
        if not isinstance(control, str):
            raise _invalid()
        try:
            if len(control) > 4096 or len(control.encode("utf-8")) > 4096:
                raise _profile()
        except UnicodeError:
            raise _profile() from None
    if (
        not isinstance(payload.get("title"), str)
        or not isinstance(payload.get("full_text"), str)
        or not isinstance(payload.get("blocks"), (list, type(None)))
        or payload.get("content_profile")
        not in (None, "", "prose", "mixed", "image_pages", "fixed_layout")
        or payload.get("progress_unit") not in (None, "", "sentence", "page", "region")
    ):
        raise _profile()
    try:
        # A malformed block is corruption, not a successful profile refusal.
        article = artifact_article_from_payload(payload, artifact_key=artifact_key)
    except (ValidationError, EpubArtifactCodecError, TypeError, ValueError):
        raise _invalid() from None
    try:
        # Only ordinary JSON field types, not Pydantic's Python/legacy coercions,
        # enter the portable profile. Enum strings remain valid in strict JSON.
        for block in payload.get("blocks") or []:
            ContentBlock.model_validate_json(canonical_json_bytes(block), strict=True)
    except (ValidationError, TypeError, ValueError):
        raise _profile() from None
    for field in ("unit_model_version", "block_sentence_count"):
        scalar = payload.get(field)
        if scalar is not None and (type(scalar) is not int or scalar < 0):
            raise _profile()
    if "raw_images" in payload and not isinstance(payload["raw_images"], list):
        raise _profile()
    # Conservative output admission before allocating copied blocks/anchors and
    # flattened sentences. A valid overestimate keeps the server lane; it is not
    # a new supported-content ceiling. Counts alone never admit text-sized output.
    blocks = article["blocks"]
    sentences = sum(
        len(block.sentences) for block in blocks if block.type.value == "paragraph"
    )
    identity_bytes = len(canonical_json_bytes(source_id))
    output_bound = (
        2 * len(article_bytes)
        + len(context_bytes)
        + len(blocks) * (identity_bytes + 512)
        + sentences * (identity_bytes + 192)
        + len(canonical_json_bytes(filename))
        + len(canonical_json_bytes(requested_source_id))
        + 4096
    )
    if output_bound > MAX_CORE_BYTES:
        raise _profile()
    try:
        expected = context.articles[chapter_index]
        if (
            article_descriptor(
                article, unit_model_version=expected["unit_model_version"]
            )
            != expected
        ):
            raise _invalid()
        bundle = project_epub_bundle(
            article,
            filename=filename,
            source_item_id=context.source_item_id,
            chapter_index=chapter_index,
            total_chapters=len(context.articles),
            toc=list(context.toc),
            classification_sentence_count=classification_sentence_count,
        )
        if bundle.id != source_id:
            raise _invalid()
        image_urls = {
            block.image_path: context.image_aliases[block.image_path]
            for block in bundle.blocks
            if block.type.value == "image" and block.image_path in context.image_aliases
        }
        if image_urls:
            bundle.metadata["image_delivery_urls"] = dict(sorted(image_urls.items()))
        core = project_reading_core(
            build_core_bundle_payload(bundle, include_sentences), requested_source_id
        )
        body = core.model_dump_json(exclude_none=True).encode("utf-8")
        if len(body) > MAX_CORE_BYTES:
            raise _profile()
        return body
    except (ValidationError, EpubArtifactCodecError, KeyError, TypeError, IndexError):
        raise _invalid() from None
