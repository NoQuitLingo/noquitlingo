from __future__ import annotations

from collections.abc import Mapping
import logging
from pathlib import Path
from typing import Any

from pydantic import ValidationError
from pypdf import PdfReader
from pypdf.generic import ArrayObject, DictionaryObject, IndirectObject, NameObject

from app.models.content.pdf_load_policy import (
    PDF_TREE_MAX_DEPTH,
    PDF_TREE_MAX_NODES,
    PdfLoadPolicy,
    PdfVerifiedFlatLoadPolicy as VerifiedFlatPdfLoadPolicy,
    PdfVerifiedTreeLoadPolicy,
)


logger = logging.getLogger(__name__)

PDF_LOAD_POLICY_VERSION = 1
PDF_LOAD_MODE_VERIFIED_FLAT_DIRECT = "verified_flat_direct"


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


def inspect_verified_pdf_page_tree(
    pdf_path: str | Path,
    *,
    expected_page_count: int,
) -> PdfLoadPolicy | None:
    """Keep the compact v1 proof for flat PDFs; attest bounded nested trees as v2."""
    flat = inspect_verified_flat_page_tree(
        pdf_path, expected_page_count=expected_page_count
    )
    if flat is not None:
        return flat
    if (
        isinstance(expected_page_count, bool)
        or not isinstance(expected_page_count, int)
        or not 1 <= expected_page_count <= PDF_TREE_MAX_NODES
    ):
        return None
    try:
        reader = PdfReader(str(pdf_path), strict=True)
        if reader.is_encrypted:
            return None
        catalog_ref = reader.trailer.raw_get("/Root")
        if not isinstance(catalog_ref, IndirectObject):
            return None
        catalog = catalog_ref.get_object()
        if not isinstance(catalog, DictionaryObject):
            return None
        root_ref = catalog.raw_get("/Pages")
        seen: set[tuple[int, int]] = set()

        def inspect_node(
            ref: object, parent: IndirectObject | None, depth: int
        ) -> dict[str, Any]:
            if (
                not isinstance(ref, IndirectObject)
                or depth > PDF_TREE_MAX_DEPTH
                or len(seen) >= PDF_TREE_MAX_NODES
            ):
                raise ValueError("Unsupported PDF tree reference or budget")
            identity = (ref.idnum, ref.generation)
            if identity in seen:
                raise ValueError("Duplicate PDF tree reference")
            seen.add(identity)
            node = ref.get_object()
            if not isinstance(node, DictionaryObject):
                raise ValueError("PDF tree node is not a dictionary")
            if parent is None:
                if "/Parent" in node:
                    raise ValueError("PDF root has a parent")
            else:
                actual_parent = node.raw_get("/Parent")
                if not isinstance(
                    actual_parent, IndirectObject
                ) or not _same_indirect_object(actual_parent, parent):
                    raise ValueError("PDF tree parent mismatch")
            node_type = node.raw_get("/Type")
            if not isinstance(node_type, NameObject):
                raise ValueError("PDF tree type is not a name")
            if node_type == "/Page" and parent is not None and "/Kids" not in node:
                return {"ref": identity, "count": 1}
            if node_type != "/Pages":
                raise ValueError("Unsupported PDF tree type")
            kids = node.raw_get("/Kids")
            count = node.raw_get("/Count")
            if (
                not isinstance(kids, ArrayObject)
                or not 1 <= len(kids) <= PDF_TREE_MAX_NODES
                or isinstance(count, bool)
                or not isinstance(count, int)
                or not 1 <= count <= expected_page_count
            ):
                raise ValueError("PDF tree children or count invalid")
            children = [inspect_node(kid, ref, depth + 1) for kid in kids]
            if sum(kid["count"] for kid in children) != count:
                raise ValueError("PDF subtree count mismatch")
            return {"ref": identity, "count": count, "kids": children}

        return PdfVerifiedTreeLoadPolicy.model_validate(
            {
                "page_count": expected_page_count,
                "root": inspect_node(root_ref, None, 0),
            }
        )
    except Exception as exc:
        logger.debug(
            "PDF page-tree attestation unavailable: error_type=%s",
            type(exc).__name__,
        )
        return None


def normalize_verified_pdf_load_policy(
    value: object,
    *,
    expected_page_count: int,
) -> dict[str, Any] | None:
    """Project only matching, bounded, structurally valid persisted evidence."""
    if (
        not isinstance(value, Mapping)
        or isinstance(expected_page_count, bool)
        or not isinstance(expected_page_count, int)
        or expected_page_count <= 0
    ):
        return None
    flat = normalize_verified_flat_pdf_load_policy(
        value, expected_page_count=expected_page_count
    )
    if flat is not None:
        return flat
    if (
        type(value.get("version")) is not int
        or value.get("version") != 2
        or value.get("mode") != "verified_tree_direct"
        or value.get("page_count") != expected_page_count
    ):
        return None
    try:
        return PdfVerifiedTreeLoadPolicy.model_validate(value).as_dict()
    except (ValidationError, ValueError, RecursionError):
        return None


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
