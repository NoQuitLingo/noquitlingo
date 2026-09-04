from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
import logging
from pathlib import Path
from typing import Any, Literal

from pypdf import PdfReader
from pypdf.generic import ArrayObject, DictionaryObject, IndirectObject, NameObject


logger = logging.getLogger(__name__)

PDF_LOAD_POLICY_VERSION = 1
PDF_LOAD_MODE_VERIFIED_FLAT_DIRECT = "verified_flat_direct"


@dataclass(frozen=True)
class VerifiedFlatPdfLoadPolicy:
    version: Literal[1]
    mode: Literal["verified_flat_direct"]
    page_count: int

    def as_dict(self) -> dict[str, Any]:
        return {
            "version": self.version,
            "mode": self.mode,
            "page_count": self.page_count,
        }


def _same_indirect_object(left: IndirectObject, right: IndirectObject) -> bool:
    return (
        left.pdf is right.pdf
        and left.idnum == right.idnum
        and left.generation == right.generation
    )


def inspect_verified_flat_page_tree(
    pdf_path: str | Path,
    *,
    expected_page_count: int,
) -> VerifiedFlatPdfLoadPolicy | None:
    """Attest the narrow page-tree shape supported by the PDF.js fast path.

    This is an optional indexing optimization. Any unsupported, ambiguous, or
    malformed structure fails closed to stock PDF.js behavior.
    """

    if (
        isinstance(expected_page_count, bool)
        or not isinstance(expected_page_count, int)
        or expected_page_count <= 0
    ):
        return None

    try:
        reader = PdfReader(str(pdf_path), strict=True)
        if reader.is_encrypted:
            return None

        root_ref = reader.trailer.raw_get("/Root")
        if not isinstance(root_ref, IndirectObject):
            return None
        root = root_ref.get_object()
        if not isinstance(root, DictionaryObject):
            return None

        pages_ref = root.raw_get("/Pages")
        if not isinstance(pages_ref, IndirectObject):
            return None
        pages = pages_ref.get_object()
        if not isinstance(pages, DictionaryObject):
            return None

        pages_type = pages.raw_get("/Type")
        if not isinstance(pages_type, NameObject) or pages_type != "/Pages":
            return None

        page_count = pages.raw_get("/Count")
        if (
            isinstance(page_count, bool)
            or not isinstance(page_count, int)
            or page_count != expected_page_count
        ):
            return None

        kids = pages.raw_get("/Kids")
        if not isinstance(kids, ArrayObject) or len(kids) != page_count:
            return None

        seen_refs: set[tuple[int, int]] = set()
        for kid_ref in kids:
            if not isinstance(kid_ref, IndirectObject):
                return None
            ref_key = (kid_ref.idnum, kid_ref.generation)
            if ref_key in seen_refs:
                return None
            seen_refs.add(ref_key)

            kid = kid_ref.get_object()
            if not isinstance(kid, DictionaryObject):
                return None
            kid_type = kid.raw_get("/Type")
            if not isinstance(kid_type, NameObject) or kid_type != "/Page":
                return None
            if "/Kids" in kid:
                return None

            parent_ref = kid.raw_get("/Parent")
            if not isinstance(parent_ref, IndirectObject):
                return None
            if not _same_indirect_object(parent_ref, pages_ref):
                return None
    except Exception as exc:
        logger.debug(
            "PDF flat page-tree attestation unavailable: error_type=%s",
            type(exc).__name__,
        )
        return None

    return VerifiedFlatPdfLoadPolicy(
        version=PDF_LOAD_POLICY_VERSION,
        mode=PDF_LOAD_MODE_VERIFIED_FLAT_DIRECT,
        page_count=expected_page_count,
    )


def normalize_verified_flat_pdf_load_policy(
    value: object,
    *,
    expected_page_count: int,
) -> dict[str, Any] | None:
    """Return the canonical client policy only when persisted evidence matches."""

    if not isinstance(value, Mapping):
        return None
    version = value.get("version")
    mode = value.get("mode")
    page_count = value.get("page_count")
    if (
        isinstance(version, bool)
        or version != PDF_LOAD_POLICY_VERSION
        or mode != PDF_LOAD_MODE_VERIFIED_FLAT_DIRECT
        or isinstance(page_count, bool)
        or not isinstance(page_count, int)
        or page_count != expected_page_count
        or page_count <= 0
    ):
        return None
    return {
        "version": PDF_LOAD_POLICY_VERSION,
        "mode": PDF_LOAD_MODE_VERIFIED_FLAT_DIRECT,
        "page_count": page_count,
    }
