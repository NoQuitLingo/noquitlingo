from pathlib import Path

from pypdf import PdfWriter
from pypdf.generic import ArrayObject, DictionaryObject, NameObject, NumberObject

from app.services.content_providers.pdf.page_tree_policy import (
    PDF_LOAD_MODE_VERIFIED_FLAT_DIRECT,
    PDF_LOAD_POLICY_VERSION,
    inspect_verified_flat_page_tree,
    normalize_verified_flat_pdf_load_policy,
)


def _flat_pdf_writer(page_count: int = 3) -> PdfWriter:
    writer = PdfWriter()
    for _ in range(page_count):
        writer.add_blank_page(width=240, height=320)
    return writer


def _write(writer: PdfWriter, path: Path) -> None:
    with path.open("wb") as output:
        writer.write(output)


def test_attests_flat_direct_page_tree(tmp_path):
    pdf_path = tmp_path / "flat.pdf"
    _write(_flat_pdf_writer(), pdf_path)

    policy = inspect_verified_flat_page_tree(
        pdf_path,
        expected_page_count=3,
    )

    assert policy is not None
    assert policy.as_dict() == {
        "version": PDF_LOAD_POLICY_VERSION,
        "mode": PDF_LOAD_MODE_VERIFIED_FLAT_DIRECT,
        "page_count": 3,
    }


def test_rejects_hierarchical_page_tree(tmp_path):
    pdf_path = tmp_path / "nested.pdf"
    writer = _flat_pdf_writer(page_count=2)
    root_pages = writer._pages.get_object()
    direct_kids = root_pages.raw_get("/Kids")
    nested_pages = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Pages"),
            NameObject("/Count"): NumberObject(2),
            NameObject("/Kids"): ArrayObject(list(direct_kids)),
            NameObject("/Parent"): writer._pages,
        }
    )
    nested_ref = writer._add_object(nested_pages)
    for kid_ref in direct_kids:
        kid_ref.get_object()[NameObject("/Parent")] = nested_ref
    root_pages[NameObject("/Kids")] = ArrayObject([nested_ref])
    _write(writer, pdf_path)

    assert inspect_verified_flat_page_tree(pdf_path, expected_page_count=2) is None


def test_rejects_duplicate_or_wrong_count_page_tree(tmp_path):
    duplicate_path = tmp_path / "duplicate.pdf"
    duplicate_writer = _flat_pdf_writer(page_count=2)
    duplicate_pages = duplicate_writer._pages.get_object()
    first_kid = duplicate_pages.raw_get("/Kids")[0]
    duplicate_pages[NameObject("/Kids")] = ArrayObject([first_kid, first_kid])
    _write(duplicate_writer, duplicate_path)

    assert (
        inspect_verified_flat_page_tree(
            duplicate_path,
            expected_page_count=2,
        )
        is None
    )

    valid_path = tmp_path / "valid.pdf"
    _write(_flat_pdf_writer(page_count=2), valid_path)
    assert inspect_verified_flat_page_tree(valid_path, expected_page_count=3) is None


def test_normalizes_only_current_matching_policy():
    policy = {
        "version": PDF_LOAD_POLICY_VERSION,
        "mode": PDF_LOAD_MODE_VERIFIED_FLAT_DIRECT,
        "page_count": 12,
        "ignored_future_field": True,
    }

    assert normalize_verified_flat_pdf_load_policy(
        policy,
        expected_page_count=12,
    ) == {
        "version": PDF_LOAD_POLICY_VERSION,
        "mode": PDF_LOAD_MODE_VERIFIED_FLAT_DIRECT,
        "page_count": 12,
    }
    assert (
        normalize_verified_flat_pdf_load_policy(
            policy,
            expected_page_count=11,
        )
        is None
    )
    assert (
        normalize_verified_flat_pdf_load_policy(
            {**policy, "version": PDF_LOAD_POLICY_VERSION + 1},
            expected_page_count=12,
        )
        is None
    )
