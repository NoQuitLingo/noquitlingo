from copy import deepcopy
from pathlib import Path

import pytest

from pypdf import PdfWriter
from pypdf.generic import ArrayObject, DictionaryObject, NameObject, NumberObject

from app.services.content_providers.pdf.page_tree_policy import (
    PDF_LOAD_MODE_VERIFIED_FLAT_DIRECT,
    PDF_LOAD_POLICY_VERSION,
    inspect_verified_flat_page_tree,
    inspect_verified_pdf_page_tree,
    normalize_verified_flat_pdf_load_policy,
    normalize_verified_pdf_load_policy,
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


def _nested_pdf_writer():
    writer = _flat_pdf_writer(page_count=4)
    root = writer._pages.get_object()
    leaves = list(root.raw_get("/Kids"))
    branches = []
    for children in (leaves[:2], leaves[2:]):
        branch = DictionaryObject(
            {
                NameObject("/Type"): NameObject("/Pages"),
                NameObject("/Parent"): writer._pages,
                NameObject("/Count"): NumberObject(len(children)),
                NameObject("/Kids"): ArrayObject(children),
            }
        )
        ref = writer._add_object(branch)
        for leaf in children:
            leaf.get_object()[NameObject("/Parent")] = ref
        branches.append(ref)
    root[NameObject("/Kids")] = ArrayObject(branches)
    return writer, root, branches, leaves


def test_attests_hierarchical_tree_without_relabeling_it_flat(tmp_path):
    writer, root, branches, leaves = _nested_pdf_writer()
    path = tmp_path / "nested.pdf"
    _write(writer, path)
    policy = inspect_verified_pdf_page_tree(path, expected_page_count=4)
    assert policy is not None
    data = policy.as_dict()
    assert data["version"] == 2
    assert data["mode"] == "verified_tree_direct"
    assert data["page_count"] == data["root"]["count"] == 4
    assert data["root"]["ref"] == [writer._pages.idnum, 0]
    assert [kid["count"] for kid in data["root"]["kids"]] == [2, 2]
    assert data["root"]["kids"][1]["kids"][1] == {
        "ref": [leaves[-1].idnum, 0],
        "count": 1,
    }
    assert inspect_verified_flat_page_tree(path, expected_page_count=4) is None
    assert normalize_verified_pdf_load_policy(data, expected_page_count=4) == data
    assert normalize_verified_pdf_load_policy(data, expected_page_count=5) is None


@pytest.mark.parametrize(
    "fault",
    [
        "count",
        "leaf-parent",
        "branch-parent",
        "duplicate",
        "cycle",
        "type",
        "root-parent",
        "encrypted",
    ],
)
def test_nested_tree_fails_closed_for_unsupported_or_malformed_structure(
    tmp_path, fault
):
    writer, root, branches, leaves = _nested_pdf_writer()
    branch = branches[0].get_object()
    if fault == "count":
        branch[NameObject("/Count")] = NumberObject(1)
    elif fault == "leaf-parent":
        leaves[0].get_object()[NameObject("/Parent")] = branches[1]
    elif fault == "branch-parent":
        branch[NameObject("/Parent")] = branches[1]
    elif fault == "duplicate":
        branch[NameObject("/Kids")] = ArrayObject([leaves[0], leaves[0]])
    elif fault == "cycle":
        branch[NameObject("/Kids")] = ArrayObject([branches[0], leaves[0]])
    elif fault == "type":
        leaves[0].get_object()[NameObject("/Type")] = NameObject("/Pages")
    elif fault == "root-parent":
        root[NameObject("/Parent")] = branches[0]
    elif fault == "encrypted":
        writer.encrypt("test-only-password")
    path = tmp_path / "bad.pdf"
    _write(writer, path)
    assert inspect_verified_pdf_page_tree(path, expected_page_count=4) is None


@pytest.mark.parametrize("bound", ["depth", "nodes", "bytes"])
def test_nested_attestation_respects_work_and_output_budgets(
    tmp_path, monkeypatch, bound
):
    from app.models.content import pdf_load_policy as models
    from app.services.content_providers.pdf import page_tree_policy as policy_module

    writer, *_ = _nested_pdf_writer()
    path = tmp_path / "nested.pdf"
    _write(writer, path)
    if bound == "depth":
        monkeypatch.setattr(policy_module, "PDF_TREE_MAX_DEPTH", 1)
    elif bound == "nodes":
        monkeypatch.setattr(policy_module, "PDF_TREE_MAX_NODES", 4)
    else:
        monkeypatch.setattr(models, "PDF_TREE_MAX_POLICY_BYTES", 64)
    assert inspect_verified_pdf_page_tree(path, expected_page_count=4) is None


def test_nested_proof_projection_rejects_invalid_graphs_and_strips_unknown_fields():
    good = {
        "version": 2,
        "mode": "verified_tree_direct",
        "page_count": 2,
        "root": {
            "ref": [2, 0],
            "count": 2,
            "kids": [{"ref": [3, 0], "count": 1}, {"ref": [4, 0], "count": 1}],
        },
    }
    decorated = deepcopy(good)
    decorated["unknown"] = "not persisted"
    decorated["root"]["kids"][0]["unknown"] = "not persisted"
    assert normalize_verified_pdf_load_policy(decorated, expected_page_count=2) == good
    bad = []
    for field, value in [
        ("version", True),
        ("version", 2.0),
        ("page_count", True),
        ("mode", "future"),
    ]:
        bad.append({**good, field: value})
    for ref in ([True, 0], [0, 0], [3, -1], [3, 65536], [2**31, 0], [3, 0, 1]):
        value = deepcopy(good)
        value["root"]["kids"][0]["ref"] = ref
        bad.append(value)
    duplicate = deepcopy(good)
    duplicate["root"]["kids"][1]["ref"] = [3, 0]
    bad.append(duplicate)
    wrong_count = deepcopy(good)
    wrong_count["root"]["kids"][0]["count"] = 2
    bad.append(wrong_count)
    cycle = deepcopy(good)
    cycle["root"]["kids"][0] = cycle["root"]
    bad.append(cycle)
    for value in bad:
        assert normalize_verified_pdf_load_policy(value, expected_page_count=2) is None


def test_new_inspector_preserves_compact_flat_policy(tmp_path):
    path = tmp_path / "flat.pdf"
    _write(_flat_pdf_writer(), path)
    policy = inspect_verified_pdf_page_tree(path, expected_page_count=3)
    assert policy is not None
    assert policy.as_dict() == {
        "version": 1,
        "mode": "verified_flat_direct",
        "page_count": 3,
    }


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
