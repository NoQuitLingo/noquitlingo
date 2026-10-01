from pathlib import Path

from pydantic import ValidationError
import pytest

from app.services.content.upload.bulk_import import (
    BulkImportError,
    BulkManifest,
    VerifiedInput,
    input_path,
    inventory,
)
from app.services.core.managed_storage import fingerprint
from scripts.import_managed_content import parse_args


def manifest():
    return {
        "version": 1,
        "owner_id": 1,
        "items": [
            {
                "kind": "reading",
                "name": "book",
                "files": [{"path": "book.epub", "relative_path": "book.epub"}],
            }
        ],
    }


def test_inventory_is_stable_and_binds_owner_kind_names_and_bytes(tmp_path):
    (tmp_path / "book.epub").write_bytes(b"synthetic")
    value = BulkManifest.model_validate(manifest())
    original, rows = inventory(tmp_path, value)
    assert rows[0][0].size_bytes == 9
    assert inventory(tmp_path, value)[0] == original
    value.owner_id = 2
    assert inventory(tmp_path, value)[0] != original
    value.owner_id = 1
    value.items[0].kind = "comic"
    assert inventory(tmp_path, value)[0] != original
    value.items[0].kind = "reading"
    (tmp_path / "book.epub").write_bytes(b"different")
    assert inventory(tmp_path, value)[0] != original


@pytest.mark.parametrize(
    "relative",
    [
        "../escape.epub",
        "/absolute.epub",
        "C:\\secret.epub",
        ".env",
        ".env.s3",
        "missing.epub",
    ],
)
def test_unselected_unsafe_paths_are_not_read(tmp_path, relative):
    with pytest.raises(BulkImportError, match="invalid_source"):
        input_path(tmp_path, relative)


def test_source_link_is_not_followed(tmp_path):
    source = tmp_path / "book.epub"
    source.write_bytes(b"bytes")
    link = tmp_path / "linked.epub"
    try:
        link.symlink_to(source)
    except OSError:
        pytest.skip("symlink creation is not available")
    with pytest.raises(BulkImportError, match="invalid_source"):
        input_path(tmp_path, link.name)


def test_changed_received_bytes_cannot_finish_intake(tmp_path):
    path = tmp_path / "book.epub"
    path.write_bytes(b"first")
    original = fingerprint(path)
    path.write_bytes(b"other")
    reader = VerifiedInput(path, original)
    try:
        assert reader.read(1024) == b"other"
        with pytest.raises(BulkImportError, match="source_changed"):
            reader.read(1024)
        assert not reader.verified
    finally:
        reader.close()


@pytest.mark.parametrize("owner", [None, 0, True, "1"])
def test_owner_is_explicit_and_strict(owner):
    value = manifest()
    value["owner_id"] = owner
    with pytest.raises(ValidationError):
        BulkManifest.model_validate(value)


def test_apply_requires_review_and_offline_assertion():
    base = ["--manifest", "inventory.json", "--source-root", "acquisition"]
    assert not parse_args(base).apply
    with pytest.raises(SystemExit):
        parse_args(base + ["--apply"])
    approved = parse_args(
        base + ["--apply", "--expected-fingerprint", "a" * 64, "--acknowledge-offline"]
    )
    assert approved.source_root == Path("acquisition") and approved.apply
